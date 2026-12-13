import { encodeLensTranslateRequest, decodeLensTranslateResponse } from "./lens-proto.js";

const LENS_ENDPOINT = "https://lensfrontend-pa.googleapis.com/v1/crupload";
const LENS_API_KEY = "AIzaSyDr2UxVnv_U85AbhhY8XSHSIavUW0DC-sY";
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_DIM = 1600;
const MAX_AREA = 1500000;

export function computeDownscaleDimensions(width, height) {
  if (width * height > MAX_AREA && (width > MAX_DIM || height > MAX_DIM)) {
    const scale = Math.min(MAX_DIM / width, MAX_DIM / height, Math.sqrt(MAX_AREA / (width * height)));
    return {
      width: Math.max(1, Math.floor(width * scale)),
      height: Math.max(1, Math.floor(height * scale)),
      scaled: true,
    };
  }
  return { width, height, scaled: false };
}

function uint8ArrayToDataUrl(bytes, mime = "image/jpeg") {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

async function fetchWithTimeout(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    return { ok: true, response };
  } catch (err) {
    return { ok: false, reason: err?.name === "AbortError" ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}

async function translateImage(message, deps) {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const createBitmap = deps.createImageBitmap ?? globalThis.createImageBitmap;
  const CanvasCtor = deps.OffscreenCanvas ?? globalThis.OffscreenCanvas;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const imgFetch = await fetchWithTimeout(fetchImpl, message.imageUrl, {}, timeoutMs);
  if (!imgFetch.ok) return { ok: false, reason: imgFetch.reason };
  if (!imgFetch.response.ok) return { ok: false, reason: "http" };

  let imageBytes;
  let width;
  let height;
  try {
    const imgBlob = await imgFetch.response.blob();
    const bitmap = await createBitmap(imgBlob);
    try {
      const dims = computeDownscaleDimensions(bitmap.width, bitmap.height);
      width = dims.width;
      height = dims.height;
      const canvas = new CanvasCtor(width, height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0, width, height);
      const jpegBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
      imageBytes = new Uint8Array(await jpegBlob.arrayBuffer());
    } finally {
      if (typeof bitmap.close === "function") bitmap.close();
    }
  } catch {
    return { ok: false, reason: "decode" };
  }

  const reqBody = encodeLensTranslateRequest({
    imageBytes,
    width,
    height,
    targetLanguage: message.targetLang || "en",
  });

  const lensFetch = await fetchWithTimeout(
    fetchImpl,
    LENS_ENDPOINT,
    {
      method: "POST",
      headers: {
        "X-Goog-Api-Key": LENS_API_KEY,
        "Content-Type": "application/x-protobuf",
      },
      body: reqBody,
    },
    timeoutMs,
  );
  if (!lensFetch.ok) return { ok: false, reason: lensFetch.reason };
  if (!lensFetch.response.ok) return { ok: false, reason: "http" };

  try {
    const resBytes = new Uint8Array(await lensFetch.response.arrayBuffer());
    const decoded = decodeLensTranslateResponse(resBytes);
    return {
      ok: true,
      paragraphs: decoded.paragraphs,
      gleams: decoded.gleams,
      imageDataUrl: uint8ArrayToDataUrl(imageBytes),
    };
  } catch {
    return { ok: false, reason: "decode" };
  }
}

export async function handleMessage(message, deps = {}) {
  const storage = deps.storage ?? globalThis.chrome?.storage?.session;

  if (message?.type === "TRANSLATE_IMAGE") {
    return await translateImage(message, deps);
  }

  if (message?.type === "GET_COMIC_TL_STATE") {
    const key = `tl:${message.comicId}`;
    const stored = await storage.get(key);
    const entry = stored?.[key];
    return {
      consecutiveEmpty: entry?.consecutiveEmpty ?? 0,
      disabled: Boolean(entry?.disabled),
      hasTranslated: Boolean(entry?.hasTranslated),
    };
  }

  if (message?.type === "SET_COMIC_TL_STATE") {
    const key = `tl:${message.comicId}`;
    await storage.set({
      [key]: {
        consecutiveEmpty: message.state?.consecutiveEmpty ?? 0,
        disabled: Boolean(message.state?.disabled),
        hasTranslated: Boolean(message.state?.hasTranslated),
      },
    });
    return { ok: true };
  }

  return { ok: false, reason: "unknown" };
}

if (typeof chrome !== "undefined" && chrome?.runtime?.onMessage?.addListener) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    (async () => {
      try {
        sendResponse(await handleMessage(message));
      } catch {
        sendResponse({ ok: false, reason: "network" });
      }
    })();
    return true;
  });
}
