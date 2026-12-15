import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  extractComicId,
  resolveImageUrl,
  nextComicState,
  clusterParagraphs,
  convexHull,
  renderTranslationOverlay,
} = require("../translation-renderer.js");

test("extractComicId extracts numeric id from /view/<id>/... and returns null otherwise", () => {
  assert.equal(extractComicId("/view/123456/9/"), "123456");
  assert.equal(extractComicId("/view/42/1"), "42");
  assert.equal(extractComicId("/gallery/123456/"), null);
  assert.equal(extractComicId(""), null);
});

test("resolveImageUrl resolves protocol-relative and relative URLs against baseHref", () => {
  assert.equal(
    resolveImageUrl(
      "//m10.hentaiera.com/029/l0uzo2yred/9.webp",
      "https://hentaiera.com/view/1/9/",
    ),
    "https://m10.hentaiera.com/029/l0uzo2yred/9.webp",
  );
  assert.equal(
    resolveImageUrl("/img/9.webp", "https://hentaiera.com/view/1/9/"),
    "https://hentaiera.com/img/9.webp",
  );
  assert.equal(resolveImageUrl("", "https://hentaiera.com/view/1/9/"), null);
});

test("nextComicState tracks consecutive empty pages on first pages and ignores later empty pages after translation", () => {
  const s0 = { consecutiveEmpty: 0, disabled: false, hasTranslated: false };
  const s1 = nextComicState(s0, "empty");
  assert.deepEqual(s1, { consecutiveEmpty: 1, disabled: false, hasTranslated: false });

  const s2 = nextComicState(s1, "empty");
  assert.deepEqual(s2, { consecutiveEmpty: 2, disabled: true, hasTranslated: false });

  const sReset = nextComicState(s1, "translated");
  assert.deepEqual(sReset, { consecutiveEmpty: 0, disabled: false, hasTranslated: true });

  const sAfter1 = nextComicState(sReset, "empty");
  const sAfter2 = nextComicState(sAfter1, "empty");
  assert.deepEqual(sAfter2, { consecutiveEmpty: 0, disabled: false, hasTranslated: true });

  const sErr = nextComicState(s1, "error");
  assert.deepEqual(sErr, { consecutiveEmpty: 1, disabled: false, hasTranslated: false });
});

function makeVerticalParagraph(cx, cy, w, h, text, bgColor = 0xffffffff, textColor = 0xff000000) {
  return {
    paragraph: {
      lines: [
        {
          words: [],
          geometry: {
            boundingBox: {
              centerX: cx,
              centerY: cy,
              width: w,
              height: h,
              rotationZ: 0,
              coordinateType: 0,
            },
          },
        },
      ],
      geometry: {
        boundingBox: {
          centerX: cx,
          centerY: cy,
          width: w,
          height: h,
          rotationZ: 0,
          coordinateType: 0,
        },
      },
      writingDirection: 2,
    },
    gleam: {
      translation: {
        statusCode: 1,
        targetLanguage: "en",
        translation: text,
        writingDirection: 2,
        alignment: 2,
        lines: [
          {
            start: 0,
            end: text.length,
            textColor,
            backgroundPrimaryColor: bgColor,
            words: [{ start: 0, end: text.length }],
          },
        ],
      },
    },
  };
}

test("clusterParagraphs merges adjacent vertical columns right-to-left and keeps distant ones separate", () => {
  const rightCol = makeVerticalParagraph(0.6, 0.5, 0.04, 0.2, "Hello");
  const leftCol = makeVerticalParagraph(0.54, 0.5, 0.04, 0.2, "world");
  const farCol = makeVerticalParagraph(0.2, 0.5, 0.04, 0.2, "Far");
  const nonOverlapCol = makeVerticalParagraph(0.6, 0.1, 0.04, 0.1, "Top");

  const items = clusterParagraphs(
    [leftCol.paragraph, rightCol.paragraph, farCol.paragraph, nonOverlapCol.paragraph],
    [leftCol.gleam, rightCol.gleam, farCol.gleam, nonOverlapCol.gleam],
    1000,
    1000,
  );

  assert.equal(items.length, 3);
  const merged = items.find((it) => it.lines.length === 2);
  assert.ok(merged);
  assert.equal(merged.translation, "Hello world");
  assert.equal(merged.writingDirection, 2);
  assert.ok(Math.abs(merged.bbox.centerX - 0.57) < 1e-6);
  assert.ok(Math.abs(merged.bbox.width - 0.1) < 1e-6);
});

test("convexHull returns ordered outer hull points excluding interior points", () => {
  const pts = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [5, 5],
    [3, 7],
  ];
  const hull = convexHull(pts);
  assert.equal(hull.length, 4);
  for (const p of hull) {
    assert.ok(
      (p[0] === 0 || p[0] === 10) && (p[1] === 0 || p[1] === 10),
    );
  }
});

test("renderTranslationOverlay blurs hull and draws wrapped horizontal text", () => {
  const ops = [];
  const ctx = {
    font: "",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    lineJoin: "",
    lineCap: "",
    textAlign: "",
    textBaseline: "",
    filter: "none",
    save() {
      ops.push({ op: "save" });
    },
    restore() {
      ops.push({ op: "restore" });
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    clip() {
      ops.push({ op: "clip" });
    },
    translate() {},
    rotate() {},
    drawImage() {
      ops.push({ op: "drawImage", filter: this.filter });
    },
    measureText(str) {
      const m = /(\d+(?:\.\d+)?)px/.exec(this.font);
      const px = m ? parseFloat(m[1]) : 16;
      return { width: str.length * px * 0.55 };
    },
    strokeText(text, x, y) {
      ops.push({ op: "strokeText", text, x, y });
    },
    fillText(text, x, y) {
      ops.push({ op: "fillText", text, x, y });
    },
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext() {
      return ctx;
    },
  };
  const bitmap = { width: 800, height: 1200 };
  const col = makeVerticalParagraph(0.5, 0.5, 0.08, 0.25, "Hello world test");
  const items = clusterParagraphs([col.paragraph], [col.gleam], 800, 1200);

  const drawn = renderTranslationOverlay(canvas, bitmap, 800, 1200, items);
  assert.equal(canvas.width, 800);
  assert.equal(canvas.height, 1200);
  assert.ok(drawn > 0);
  assert.ok(ops.some((o) => o.op === "drawImage" && o.filter.startsWith("blur(")));
  assert.ok(ops.some((o) => o.op === "fillText"));
  assert.ok(ops.some((o) => o.op === "strokeText"));
});

test("renderTranslationOverlay skips blur and resets canvas when items have empty text", () => {
  const ops = [];
  const ctx = {
    drawImage() {
      ops.push("drawImage");
    },
    strokeText() {
      ops.push("strokeText");
    },
    fillText() {
      ops.push("fillText");
    },
  };
  const canvas = {
    width: 800,
    height: 1200,
    getContext() {
      return ctx;
    },
  };
  const bitmap = { width: 800, height: 1200 };
  const col = makeVerticalParagraph(0.5, 0.5, 0.08, 0.25, "   ");
  const items = clusterParagraphs([col.paragraph], [col.gleam], 800, 1200);

  const drawn = renderTranslationOverlay(canvas, bitmap, 800, 1200, items);
  assert.equal(drawn, 0);
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
  assert.deepEqual(ops, []);
});

test("clusterParagraphs treats source vertical paragraph as vertical even when translation writingDirection is 0 and wraps into multiple balanced lines", () => {
  const p = makeVerticalParagraph(0.5, 0.5, 0.04, 0.3, "What are you doing here today?");
  p.gleam.translation.writingDirection = 0;
  const items = clusterParagraphs([p.paragraph], [p.gleam], 1000, 1400);
  assert.equal(items.length, 1);
  assert.equal(items[0].writingDirection, 2);

  const drawnLines = [];
  const ctx = {
    font: "",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    lineJoin: "",
    lineCap: "",
    textAlign: "",
    textBaseline: "",
    filter: "none",
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    clip() {},
    translate() {},
    rotate() {},
    drawImage() {},
    clearRect() {},
    measureText(str) {
      const m = /(\d+(?:\.\d+)?)px/.exec(this.font);
      const px = m ? parseFloat(m[1]) : 16;
      return { width: str.length * px * 0.55 };
    },
    strokeText() {},
    fillText(text) {
      drawnLines.push(text);
    },
  };
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  const drawn = renderTranslationOverlay(canvas, { width: 1000, height: 1400 }, 1000, 1400, items);
  assert.ok(drawn > 1, `expected multi-line wrap, got ${drawn} lines: ${JSON.stringify(drawnLines)}`);
});

test("clusterParagraphs skips paragraphs already in English", () => {
  const eng = makeVerticalParagraph(0.5, 0.5, 0.2, 0.1, "Hello world!");
  eng.paragraph.writingDirection = 0;
  eng.gleam.translation.writingDirection = 0;
  eng.paragraph.lines[0].words = [
    { plainText: "Hello", textSeparator: " ", geometry: { boundingBox: null } },
    { plainText: "world!", textSeparator: "", geometry: { boundingBox: null } },
  ];

  const items = clusterParagraphs([eng.paragraph], [eng.gleam], 800, 1200);
  assert.equal(items.length, 0);
});

test("clusterParagraphs keeps Latin-script translations like Spanish when source differs from translation", () => {
  const es = makeVerticalParagraph(0.5, 0.5, 0.2, 0.1, "What are you doing?");
  es.paragraph.writingDirection = 0;
  es.gleam.translation.writingDirection = 0;
  es.paragraph.lines[0].words = [
    { plainText: "¿Qué", textSeparator: " ", geometry: { boundingBox: null } },
    { plainText: "estás", textSeparator: " ", geometry: { boundingBox: null } },
    { plainText: "haciendo?", textSeparator: "", geometry: { boundingBox: null } },
  ];

  const items = clusterParagraphs([es.paragraph], [es.gleam], 800, 1200);
  assert.equal(items.length, 1);
  assert.equal(items[0].translation, "What are you doing?");
});

test("clusterParagraphs and renderTranslationOverlay reflow multi-line vertical paragraph with writingDirection 0", () => {
  const p = makeVerticalParagraph(0.5, 0.5, 0.12, 0.3, "What are you doing right now?");
  p.paragraph.writingDirection = 0;
  p.gleam.translation.writingDirection = 0;
  p.paragraph.lines = [
    { words: [], geometry: { boundingBox: { centerX: 0.54, centerY: 0.5, width: 0.04, height: 0.28, rotationZ: 0 } } },
    { words: [], geometry: { boundingBox: { centerX: 0.46, centerY: 0.5, width: 0.04, height: 0.28, rotationZ: 0 } } },
  ];
  p.gleam.translation.lines = [
    { start: 0, end: 13, textColor: 0xff000000, backgroundPrimaryColor: 0xffffffff, words: [{ start: 0, end: 13 }] },
    { start: 14, end: 29, textColor: 0xff000000, backgroundPrimaryColor: 0xffffffff, words: [{ start: 14, end: 29 }] },
  ];

  const items = clusterParagraphs([p.paragraph], [p.gleam], 1000, 1400);
  assert.equal(items.length, 1);
  assert.equal(items[0].writingDirection, 2);

  const drawnLines = [];
  const ctx = {
    font: "", fillStyle: "", strokeStyle: "", lineWidth: 0, lineJoin: "", lineCap: "",
    textAlign: "", textBaseline: "", filter: "none",
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    arc() {}, clip() {}, translate() {}, rotate() {}, drawImage() {}, clearRect() {},
    measureText(str) {
      const m = /(\d+(?:\.\d+)?)px/.exec(this.font);
      const px = m ? parseFloat(m[1]) : 16;
      return { width: str.length * px * 0.55 };
    },
    strokeText() {},
    fillText(text) { drawnLines.push(text); },
  };
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  const drawn = renderTranslationOverlay(canvas, { width: 1000, height: 1400 }, 1000, 1400, items);
  assert.ok(drawn > 1, `expected multi-line wrap, got ${drawn}: ${JSON.stringify(drawnLines)}`);
});

test("clusterParagraphs and renderTranslationOverlay reflow rotated vertical box without rotating text 90 degrees", () => {
  const p = makeVerticalParagraph(0.5, 0.5, 0.3, 0.04, "What are you doing here today?");
  p.paragraph.writingDirection = 0;
  p.gleam.translation.writingDirection = 0;
  p.paragraph.geometry.boundingBox.rotationZ = Math.PI / 2;
  p.paragraph.lines[0].geometry.boundingBox = { centerX: 0.5, centerY: 0.5, width: 0.3, height: 0.04, rotationZ: Math.PI / 2 };

  const items = clusterParagraphs([p.paragraph], [p.gleam], 1000, 1400);
  assert.equal(items.length, 1);
  assert.equal(items[0].writingDirection, 2);

  const rotations = [];
  const drawnLines = [];
  const ctx = {
    font: "", fillStyle: "", strokeStyle: "", lineWidth: 0, lineJoin: "", lineCap: "",
    textAlign: "", textBaseline: "", filter: "none",
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    arc() {}, clip() {}, translate() {},
    rotate(angle) { rotations.push(angle); },
    drawImage() {}, clearRect() {},
    measureText(str) {
      const m = /(\d+(?:\.\d+)?)px/.exec(this.font);
      const px = m ? parseFloat(m[1]) : 16;
      return { width: str.length * px * 0.55 };
    },
    strokeText() {},
    fillText(text) { drawnLines.push(text); },
  };
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  const drawn = renderTranslationOverlay(canvas, { width: 1000, height: 1400 }, 1000, 1400, items);
  assert.ok(drawn > 1, `expected multi-line wrap, got ${drawn}: ${JSON.stringify(drawnLines)}`);
  assert.deepEqual(rotations, []);
});

test("renderTranslationOverlay wraps multi-line vertical text even when measureText returns 0", () => {
  const p = makeVerticalParagraph(0.5, 0.5, 0.05, 0.12, "Guest role I'm Sasaki");
  const items = clusterParagraphs([p.paragraph], [p.gleam], 1280, 1808);
  const drawnLines = [];
  const ctx = {
    font: "", fillStyle: "", strokeStyle: "", lineWidth: 0, lineJoin: "", lineCap: "",
    textAlign: "", textBaseline: "", filter: "none",
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    arc() {}, clip() {}, translate() {}, rotate() {}, drawImage() {}, clearRect() {},
    measureText() { return { width: 0 }; },
    strokeText() {},
    fillText(text) { drawnLines.push(text); },
  };
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  const drawn = renderTranslationOverlay(canvas, { width: 1280, height: 1808 }, 1280, 1808, items);
  assert.ok(drawn > 1, `expected multi-line wrap when measureText returns 0, got ${drawn}: ${JSON.stringify(drawnLines)}`);
});
