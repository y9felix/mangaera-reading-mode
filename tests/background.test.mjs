import test from "node:test";
import assert from "node:assert/strict";
import { computeDownscaleDimensions, handleMessage } from "../background.js";

test("computeDownscaleDimensions leaves 1600x900 unchanged", () => {
  assert.deepEqual(computeDownscaleDimensions(1600, 900), {
    width: 1600,
    height: 900,
    scaled: false,
  });
});

test("computeDownscaleDimensions downscales 2000x3000 proportionally within bounds", () => {
  const result = computeDownscaleDimensions(2000, 3000);
  assert.equal(result.scaled, true);
  assert.ok(result.width <= 1600);
  assert.ok(result.height <= 1600);
  assert.ok(result.width * result.height <= 1500000);
  assert.equal(result.width, 1000);
  assert.equal(result.height, 1500);
});

function makeMockDeps({ fetchImpl, width = 800, height = 1200, storageMap = new Map() } = {}) {
  class MockOffscreenCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
    }
    getContext() {
      return {
        drawImage() {},
      };
    }
    async convertToBlob() {
      return new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" });
    }
  }

  return {
    fetch: fetchImpl,
    createImageBitmap: async () => ({
      width,
      height,
      close() {},
    }),
    OffscreenCanvas: MockOffscreenCanvas,
    storage: {
      async get(key) {
        return storageMap.has(key) ? { [key]: storageMap.get(key) } : {};
      },
      async set(obj) {
        for (const [k, v] of Object.entries(obj)) {
          storageMap.set(k, v);
        }
      },
    },
  };
}

test("handleMessage TRANSLATE_IMAGE sends required Lens headers and decodes response", async () => {
  const calls = [];
  const deps = makeMockDeps({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url === "https://hentaiera.com/img/1.jpg") {
        return {
          ok: true,
          async blob() {
            return new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" });
          },
        };
      }
      return {
        ok: true,
        async arrayBuffer() {
          return new Uint8Array([0x12, 0x00]).buffer;
        },
      };
    },
  });

  const res = await handleMessage(
    { type: "TRANSLATE_IMAGE", imageUrl: "https://hentaiera.com/img/1.jpg", targetLang: "en" },
    deps,
  );

  assert.equal(res.ok, true);
  assert.deepEqual(res.paragraphs, []);
  assert.deepEqual(res.gleams, []);
  assert.ok(res.imageDataUrl.startsWith("data:image/jpeg;base64,"));

  const lensCall = calls.find((c) => c.url === "https://lensfrontend-pa.googleapis.com/v1/crupload");
  assert.ok(lensCall);
  assert.equal(lensCall.init.method, "POST");
  assert.equal(lensCall.init.headers["X-Goog-Api-Key"], "AIzaSyDr2UxVnv_U85AbhhY8XSHSIavUW0DC-sY");
  assert.equal(lensCall.init.headers["Content-Type"], "application/x-protobuf");
  assert.ok(lensCall.init.signal instanceof AbortSignal);
});

test("handleMessage TRANSLATE_IMAGE returns timeout on 5000ms AbortController abort", async () => {
  const deps = makeMockDeps({
    timeoutMs: 10,
    fetchImpl: async (url, init) => {
      if (url === "https://hentaiera.com/img/1.jpg") {
        return {
          ok: true,
          async blob() {
            return new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" });
          },
        };
      }
      return await new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    },
  });
  deps.timeoutMs = 10;

  const res = await handleMessage(
    { type: "TRANSLATE_IMAGE", imageUrl: "https://hentaiera.com/img/1.jpg", targetLang: "en" },
    deps,
  );

  assert.deepEqual(res, { ok: false, reason: "timeout" });
});

test("handleMessage TRANSLATE_IMAGE returns network on fetch rejection", async () => {
  const deps = makeMockDeps({
    fetchImpl: async () => {
      throw new TypeError("Failed to fetch");
    },
  });

  const res = await handleMessage(
    { type: "TRANSLATE_IMAGE", imageUrl: "https://hentaiera.com/img/1.jpg", targetLang: "en" },
    deps,
  );

  assert.deepEqual(res, { ok: false, reason: "network" });
});

test("handleMessage GET_COMIC_TL_STATE and SET_COMIC_TL_STATE use chrome.storage.session key tl:comicId", async () => {
  const storageMap = new Map();
  const deps = makeMockDeps({ storageMap });

  const initial = await handleMessage({ type: "GET_COMIC_TL_STATE", comicId: "12345" }, deps);
  assert.deepEqual(initial, { consecutiveEmpty: 0, disabled: false, hasTranslated: false });

  const setRes = await handleMessage(
    { type: "SET_COMIC_TL_STATE", comicId: "12345", state: { consecutiveEmpty: 3, disabled: true, hasTranslated: false } },
    deps,
  );
  assert.deepEqual(setRes, { ok: true });
  assert.deepEqual(storageMap.get("tl:12345"), { consecutiveEmpty: 3, disabled: true, hasTranslated: false });

  const updated = await handleMessage({ type: "GET_COMIC_TL_STATE", comicId: "12345" }, deps);
  assert.deepEqual(updated, { consecutiveEmpty: 3, disabled: true, hasTranslated: false });
});
