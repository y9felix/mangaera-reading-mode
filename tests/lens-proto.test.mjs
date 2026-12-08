import test from "node:test";
import assert from "node:assert/strict";
import { encodeLensTranslateRequest, decodeLensTranslateResponse } from "../lens-proto.js";

const enc = new TextEncoder();

function varint(value) {
  let v = typeof value === "bigint" ? BigInt.asUintN(64, value) : BigInt.asUintN(64, BigInt(value));
  const out = [];
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
  return out;
}

function tag(field, wireType) {
  return varint((BigInt(field) << 3n) | BigInt(wireType));
}

function fVarint(field, value) {
  return [...tag(field, 0), ...varint(value)];
}

function fBytes(field, bytes) {
  return [...tag(field, 2), ...varint(bytes.length), ...bytes];
}

function fString(field, str) {
  return fBytes(field, enc.encode(str));
}

function fMsg(field, parts) {
  const body = parts.flat();
  return [...tag(field, 2), ...varint(body.length), ...body];
}

function fFloat(field, value) {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setFloat32(0, value, true);
  return [...tag(field, 5), ...new Uint8Array(buf)];
}

function fFixed32(field, value) {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setUint32(0, value >>> 0, true);
  return [...tag(field, 5), ...new Uint8Array(buf)];
}

function fFixed64(field, value) {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setBigUint64(0, BigInt.asUintN(64, BigInt(value)), true);
  return [...tag(field, 1), ...new Uint8Array(buf)];
}

function parseWireTree(bytes) {
  const fields = new Map();
  let pos = 0;
  function readVarint() {
    let val = 0n;
    let shift = 0n;
    while (pos < bytes.length) {
      const b = bytes[pos++];
      val |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return val;
      shift += 7n;
    }
    throw new Error("Truncated varint");
  }
  while (pos < bytes.length) {
    const t = readVarint();
    const fieldNo = Number(t >> 3n);
    const wireType = Number(t & 7n);
    let val;
    if (wireType === 0) {
      val = readVarint();
    } else if (wireType === 1) {
      val = bytes.subarray(pos, pos + 8);
      pos += 8;
    } else if (wireType === 2) {
      const len = Number(readVarint());
      val = bytes.subarray(pos, pos + len);
      pos += len;
    } else if (wireType === 5) {
      val = bytes.subarray(pos, pos + 4);
      pos += 4;
    } else {
      throw new Error(`Unsupported wireType ${wireType}`);
    }
    if (!fields.has(fieldNo)) fields.set(fieldNo, []);
    fields.get(fieldNo).push({ wireType, val });
  }
  return fields;
}

const dec = new TextDecoder();

test("encodeLensTranslateRequest encodes required fields and defaults", () => {
  const imageBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02]);
  const bytes = encodeLensTranslateRequest({
    imageBytes,
    width: 800,
    height: 1200,
    sessionUuid: 0x123456789abcdef0n,
    timeUsec: 1700000000123456n,
  });

  assert.ok(bytes instanceof Uint8Array);

  const root = parseWireTree(bytes);
  const objectsReq = parseWireTree(root.get(1)[0].val);
  const reqCtx = parseWireTree(objectsReq.get(1)[0].val);
  const reqId = parseWireTree(reqCtx.get(3)[0].val);
  assert.equal(reqId.get(1)[0].val, 0x123456789abcdef0n);
  assert.equal(reqId.get(2)[0].val, 1n);
  assert.equal(reqId.get(3)[0].val, 1n);
  assert.equal(reqId.get(7)[0].val, 1700000000123456n);

  const clientCtx = parseWireTree(reqCtx.get(4)[0].val);
  assert.equal(clientCtx.get(1)[0].val, 3n);
  assert.equal(clientCtx.get(2)[0].val, 4n);

  const localeCtx = parseWireTree(clientCtx.get(4)[0].val);
  assert.equal(dec.decode(localeCtx.get(2)[0].val), "US");
  assert.equal(dec.decode(localeCtx.get(3)[0].val), "America/New_York");

  const appliedFilters = parseWireTree(clientCtx.get(17)[0].val);
  const filter = parseWireTree(appliedFilters.get(1)[0].val);
  assert.equal(filter.get(1)[0].val, 2n);
  const translate = parseWireTree(filter.get(3)[0].val);
  assert.equal(dec.decode(translate.get(1)[0].val), "en");
  assert.equal(translate.has(2), false);

  const renderingCtx = parseWireTree(clientCtx.get(20)[0].val);
  assert.equal(renderingCtx.get(2)[0].val, 14n);

  const imageData = parseWireTree(objectsReq.get(3)[0].val);
  const payload = parseWireTree(imageData.get(1)[0].val);
  assert.deepEqual(payload.get(1)[0].val, imageBytes);

  const metadata = parseWireTree(imageData.get(3)[0].val);
  assert.equal(metadata.get(1)[0].val, 800n);
  assert.equal(metadata.get(2)[0].val, 1200n);
});

test("encodeLensTranslateRequest encodes optional languages, locale, and generated ids", () => {
  const imageBytes = new Uint8Array([1, 2, 3]);
  const bytes = encodeLensTranslateRequest({
    imageBytes,
    width: 640,
    height: 480,
    targetLanguage: "es",
    sourceLanguage: "ja",
    clientRegion: "JP",
    clientTimeZone: "Asia/Tokyo",
    sequenceId: 5,
    imageSequenceId: 3,
  });

  const root = parseWireTree(bytes);
  const objectsReq = parseWireTree(root.get(1)[0].val);
  const reqCtx = parseWireTree(objectsReq.get(1)[0].val);
  const reqId = parseWireTree(reqCtx.get(3)[0].val);
  assert.ok(reqId.get(1)[0].val >= 0n);
  assert.equal(reqId.get(2)[0].val, 5n);
  assert.equal(reqId.get(3)[0].val, 3n);
  assert.ok(reqId.get(7)[0].val > 0n);

  const clientCtx = parseWireTree(reqCtx.get(4)[0].val);
  const localeCtx = parseWireTree(clientCtx.get(4)[0].val);
  assert.equal(dec.decode(localeCtx.get(2)[0].val), "JP");
  assert.equal(dec.decode(localeCtx.get(3)[0].val), "Asia/Tokyo");

  const appliedFilters = parseWireTree(clientCtx.get(17)[0].val);
  const filter = parseWireTree(appliedFilters.get(1)[0].val);
  const translate = parseWireTree(filter.get(3)[0].val);
  assert.equal(dec.decode(translate.get(1)[0].val), "es");
  assert.equal(dec.decode(translate.get(2)[0].val), "ja");
});

test("decodeLensTranslateResponse parses paragraphs, float boxes, ARGB colors, and UTF-16 word indices", () => {
  const boxBytes = (cx, cy, w, h, rot, ct) => [
    ...fFloat(1, cx),
    ...fFloat(2, cy),
    ...fFloat(3, w),
    ...fFloat(4, h),
    ...fFloat(5, rot),
    ...fVarint(6, ct),
  ];

  const responseBytes = new Uint8Array(
    fMsg(2, [
      fMsg(3, [
        fMsg(1, [
          fMsg(1, [
            fMsg(2, [
              fMsg(1, [
                fString(2, "こんにちは"),
                fString(3, ""),
                fMsg(4, [fMsg(1, boxBytes(0.25, 0.5, 0.4, 0.1, 0.0, 1))]),
              ]),
              fMsg(2, [fMsg(1, boxBytes(0.25, 0.5, 0.4, 0.1, 0.0, 1))]),
            ]),
            fMsg(3, [fMsg(1, boxBytes(0.25, 0.5, 0.4, 0.2, 0.125, 1))]),
            fVarint(4, 2),
          ]),
        ]),
      ]),
      fMsg(4, [
        fMsg(10, [
          fMsg(1, [fVarint(1, 1)]),
          fString(2, "en"),
          fString(4, "Hello 🌍"),
          fMsg(5, [
            fVarint(1, 0),
            fVarint(2, 8),
            fMsg(3, [
              fFixed32(1, 0xff112233),
              fFixed32(2, 0x80aabbcc),
            ]),
            fMsg(5, [fVarint(1, 0), fVarint(2, 5)]),
            fMsg(5, [fVarint(1, 6), fVarint(2, 8)]),
          ]),
          fVarint(7, 0),
          fVarint(8, 2),
        ]),
      ]),
      fMsg(4, [
        fMsg(10, [
          fMsg(1, [fVarint(1, 1)]),
          fString(2, "en"),
          fString(4, "World"),
          fMsg(5, [
            fVarint(1, 0),
            fVarint(2, 5),
            fMsg(3, [
              fVarint(1, 0xff010203),
              fVarint(2, 0xffffffff),
            ]),
          ]),
        ]),
      ]),
    ])
  );

  const decoded = decodeLensTranslateResponse(responseBytes);

  assert.equal(decoded.paragraphs.length, 1);
  const para = decoded.paragraphs[0];
  assert.equal(para.writingDirection, 2);
  assert.ok(Math.abs(para.geometry.boundingBox.centerX - 0.25) < 1e-6);
  assert.ok(Math.abs(para.geometry.boundingBox.centerY - 0.5) < 1e-6);
  assert.ok(Math.abs(para.geometry.boundingBox.width - 0.4) < 1e-6);
  assert.ok(Math.abs(para.geometry.boundingBox.height - 0.2) < 1e-6);
  assert.ok(Math.abs(para.geometry.boundingBox.rotationZ - 0.125) < 1e-6);
  assert.equal(para.geometry.boundingBox.coordinateType, 1);

  assert.equal(para.lines.length, 1);
  assert.equal(para.lines[0].words.length, 1);
  assert.equal(para.lines[0].words[0].plainText, "こんにちは");
  assert.equal(para.lines[0].words[0].textSeparator, "");
  assert.ok(Math.abs(para.lines[0].words[0].geometry.boundingBox.height - 0.1) < 1e-6);

  assert.equal(decoded.gleams.length, 2);
  const g0 = decoded.gleams[0].translation;
  assert.equal(g0.statusCode, 1);
  assert.equal(g0.targetLanguage, "en");
  assert.equal(g0.translation, "Hello 🌍");
  assert.equal(g0.writingDirection, 0);
  assert.equal(g0.alignment, 2);
  assert.equal(g0.lines.length, 1);
  assert.equal(g0.lines[0].start, 0);
  assert.equal(g0.lines[0].end, 8);
  assert.equal(g0.lines[0].textColor, 0xff112233);
  assert.equal(g0.lines[0].backgroundPrimaryColor, 0x80aabbcc);
  assert.deepEqual(g0.lines[0].words, [
    { start: 0, end: 5 },
    { start: 6, end: 8 },
  ]);

  const g1 = decoded.gleams[1].translation;
  assert.equal(g1.lines[0].textColor, 0xff010203);
  assert.equal(g1.lines[0].backgroundPrimaryColor, 0xffffffff);
});

test("decodeLensTranslateResponse handles missing deep_gleams, non-success status, and unknown fields", () => {
  const responseBytes = new Uint8Array([
    ...fVarint(99, 123456),
    ...fFixed64(98, 0xdeadbeefcafebaben),
    ...fString(97, "unknown-top"),
    ...fMsg(2, [
      ...fFixed32(96, 0x12345678),
      ...fMsg(3, [
        ...fString(2, "ja"),
        ...fMsg(1, [
          ...fMsg(1, [
            ...fVarint(95, 7),
            ...fMsg(2, [
              ...fMsg(1, [
                ...fString(2, "テスト"),
                ...fVarint(5, 1),
              ]),
            ]),
            ...fVarint(4, 0),
          ]),
        ]),
      ]),
      ...fMsg(4, [
        ...fString(11, "obj-1"),
      ]),
      ...fMsg(4, [
        ...fMsg(10, [
          ...fMsg(1, [fVarint(1, 3)]),
          ...fString(2, "en"),
          ...fString(99, "unknown-trans"),
        ]),
      ]),
    ]),
  ]);

  const decoded = decodeLensTranslateResponse(responseBytes);
  assert.equal(decoded.paragraphs.length, 1);
  assert.equal(decoded.paragraphs[0].lines[0].words[0].plainText, "テスト");
  assert.equal(decoded.paragraphs[0].lines[0].words[0].textSeparator, "");
  assert.equal(decoded.gleams.length, 2);
  assert.equal(decoded.gleams[0].translation, null);
  assert.equal(decoded.gleams[1].translation.statusCode, 3);
  assert.equal(decoded.gleams[1].translation.targetLanguage, "en");
  assert.equal(decoded.gleams[1].translation.translation, "");
  assert.deepEqual(decoded.gleams[1].translation.lines, []);

  const empty = decodeLensTranslateResponse(new Uint8Array(0));
  assert.deepEqual(empty, { paragraphs: [], gleams: [] });
});
