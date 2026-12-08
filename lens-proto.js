const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeVarint(value) {
  let v = typeof value === "bigint" ? BigInt.asUintN(64, value) : BigInt.asUintN(64, BigInt(Math.trunc(value)));
  const out = [];
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
  return new Uint8Array(out);
}

function createWriter() {
  const chunks = [];
  let length = 0;

  function push(bytes) {
    if (bytes.length === 0) return;
    chunks.push(bytes);
    length += bytes.length;
  }

  function writeTag(field, wireType) {
    push(encodeVarint((BigInt(field) << 3n) | BigInt(wireType)));
  }

  return {
    get length() {
      return length;
    },
    get chunks() {
      return chunks;
    },
    writeVarint(field, value) {
      writeTag(field, 0);
      push(encodeVarint(value));
    },
    writeBytes(field, bytes) {
      writeTag(field, 2);
      push(encodeVarint(bytes.length));
      push(bytes);
    },
    writeString(field, str) {
      this.writeBytes(field, textEncoder.encode(str));
    },
    writeMessage(field, build) {
      const child = createWriter();
      build(child);
      writeTag(field, 2);
      push(encodeVarint(child.length));
      for (const chunk of child.chunks) {
        push(chunk);
      }
    },
    finish() {
      const out = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
      }
      return out;
    },
  };
}

function randomSessionUuid() {
  const buf = new BigUint64Array(1);
  crypto.getRandomValues(buf);
  return buf[0] & 0x7fffffffffffffffn;
}

export function encodeLensTranslateRequest({
  imageBytes,
  width,
  height,
  targetLanguage = "en",
  sourceLanguage,
  clientRegion = "US",
  clientTimeZone = "America/New_York",
  sessionUuid,
  sequenceId = 1,
  imageSequenceId = 1,
  timeUsec,
}) {
  const payloadBytes =
    imageBytes instanceof Uint8Array
      ? imageBytes
      : imageBytes instanceof ArrayBuffer
        ? new Uint8Array(imageBytes)
        : null;
  if (!payloadBytes) {
    throw new TypeError("imageBytes must be a Uint8Array or ArrayBuffer");
  }

  const uuid = sessionUuid === undefined || sessionUuid === null ? randomSessionUuid() : BigInt(sessionUuid);
  const stamp = timeUsec === undefined || timeUsec === null ? BigInt(Date.now()) * 1000n : BigInt(timeUsec);

  const w = createWriter();
  w.writeMessage(1, (objectsReq) => {
    objectsReq.writeMessage(1, (reqCtx) => {
      reqCtx.writeMessage(3, (reqId) => {
        reqId.writeVarint(1, uuid);
        reqId.writeVarint(2, sequenceId);
        reqId.writeVarint(3, imageSequenceId);
        reqId.writeVarint(7, stamp);
      });
      reqCtx.writeMessage(4, (clientCtx) => {
        clientCtx.writeVarint(1, 3);
        clientCtx.writeVarint(2, 4);
        clientCtx.writeMessage(4, (localeCtx) => {
          if (clientRegion) localeCtx.writeString(2, clientRegion);
          if (clientTimeZone) localeCtx.writeString(3, clientTimeZone);
        });
        clientCtx.writeMessage(17, (appliedFilters) => {
          appliedFilters.writeMessage(1, (filter) => {
            filter.writeVarint(1, 2);
            filter.writeMessage(3, (translate) => {
              if (targetLanguage) translate.writeString(1, targetLanguage);
              if (sourceLanguage) translate.writeString(2, sourceLanguage);
            });
          });
        });
        clientCtx.writeMessage(20, (renderingCtx) => {
          renderingCtx.writeVarint(2, 14);
        });
      });
    });
    objectsReq.writeMessage(3, (imageData) => {
      imageData.writeMessage(1, (payload) => {
        payload.writeBytes(1, payloadBytes);
      });
      imageData.writeMessage(3, (meta) => {
        meta.writeVarint(1, width);
        meta.writeVarint(2, height);
      });
    });
  });
  return w.finish();
}

function readVarint(ctx, state) {
  let value = 0n;
  let shift = 0n;
  for (let i = 0; i < 10; i++) {
    if (state.pos >= state.end) {
      throw new RangeError("Truncated varint");
    }
    const b = ctx.buf[state.pos++];
    value |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return value;
    shift += 7n;
  }
  throw new RangeError("Varint exceeds 10 bytes");
}

function readInt32(ctx, state) {
  return Number(BigInt.asIntN(32, readVarint(ctx, state)));
}

function readUint32(ctx, state) {
  return Number(readVarint(ctx, state) & 0xffffffffn);
}

function readFloat32(ctx, state) {
  if (state.pos + 4 > state.end) {
    throw new RangeError("Truncated float32");
  }
  const value = ctx.view.getFloat32(state.pos, true);
  state.pos += 4;
  return value;
}

function readFixed32(ctx, state) {
  if (state.pos + 4 > state.end) {
    throw new RangeError("Truncated fixed32");
  }
  const value = ctx.view.getUint32(state.pos, true);
  state.pos += 4;
  return value;
}

function readBytesSlice(ctx, state) {
  const len = Number(readVarint(ctx, state));
  if (len < 0 || state.pos + len > state.end) {
    throw new RangeError("Truncated length-delimited field");
  }
  const slice = ctx.buf.subarray(state.pos, state.pos + len);
  state.pos += len;
  return slice;
}

function readString(ctx, state) {
  return textDecoder.decode(readBytesSlice(ctx, state));
}

function skipField(ctx, state, wireType, targetField) {
  if (wireType === 0) {
    readVarint(ctx, state);
    return;
  }
  if (wireType === 1) {
    if (state.pos + 8 > state.end) throw new RangeError("Truncated fixed64");
    state.pos += 8;
    return;
  }
  if (wireType === 2) {
    const len = Number(readVarint(ctx, state));
    if (len < 0 || state.pos + len > state.end) throw new RangeError("Truncated bytes");
    state.pos += len;
    return;
  }
  if (wireType === 3) {
    while (state.pos < state.end) {
      const tag = readVarint(ctx, state);
      const innerField = Number(tag >> 3n);
      const innerWire = Number(tag & 7n);
      if (innerWire === 4) {
        if (innerField === targetField) return;
        throw new Error("Mismatched end group");
      }
      skipField(ctx, state, innerWire, innerField);
    }
    throw new RangeError("Unterminated group");
  }
  if (wireType === 5) {
    if (state.pos + 4 > state.end) throw new RangeError("Truncated fixed32");
    state.pos += 4;
    return;
  }
  throw new Error(`Unsupported wire type: ${wireType}`);
}

function eachField(ctx, start, end, onField) {
  const state = { pos: start, end };
  while (state.pos < state.end) {
    const tag = readVarint(ctx, state);
    const field = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (wireType === 4) break;
    if (!onField(field, wireType, state)) {
      skipField(ctx, state, wireType, field);
    }
  }
}

function decodeSub(ctx, state, target, fn) {
  const len = Number(readVarint(ctx, state));
  if (len < 0 || state.pos + len > state.end) {
    throw new RangeError("Truncated submessage");
  }
  const subEnd = state.pos + len;
  fn(ctx, state.pos, subEnd, target);
  state.pos = subEnd;
}

function createBox() {
  return {
    centerX: 0,
    centerY: 0,
    width: 0,
    height: 0,
    rotationZ: 0,
    coordinateType: 0,
  };
}

function decodeBox(ctx, start, end, box) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 1 && wireType === 5) {
      box.centerX = readFloat32(ctx, state);
      return true;
    }
    if (field === 2 && wireType === 5) {
      box.centerY = readFloat32(ctx, state);
      return true;
    }
    if (field === 3 && wireType === 5) {
      box.width = readFloat32(ctx, state);
      return true;
    }
    if (field === 4 && wireType === 5) {
      box.height = readFloat32(ctx, state);
      return true;
    }
    if (field === 5 && wireType === 5) {
      box.rotationZ = readFloat32(ctx, state);
      return true;
    }
    if (field === 6 && wireType === 0) {
      box.coordinateType = readInt32(ctx, state);
      return true;
    }
    return false;
  });
}

function decodeGeometry(ctx, start, end, geometry) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 1 && wireType === 2) {
      if (!geometry.boundingBox) geometry.boundingBox = createBox();
      decodeSub(ctx, state, geometry.boundingBox, decodeBox);
      return true;
    }
    return false;
  });
}

function decodeTextWord(ctx, start, end, word) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 2 && wireType === 2) {
      word.plainText = readString(ctx, state);
      return true;
    }
    if (field === 3 && wireType === 2) {
      word.textSeparator = readString(ctx, state);
      return true;
    }
    if (field === 4 && wireType === 2) {
      decodeSub(ctx, state, word.geometry, decodeGeometry);
      return true;
    }
    return false;
  });
}

function decodeTextLine(ctx, start, end, line) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 1 && wireType === 2) {
      const word = {
        plainText: "",
        textSeparator: "",
        geometry: { boundingBox: null },
      };
      decodeSub(ctx, state, word, decodeTextWord);
      line.words.push(word);
      return true;
    }
    if (field === 2 && wireType === 2) {
      decodeSub(ctx, state, line.geometry, decodeGeometry);
      return true;
    }
    return false;
  });
}

function decodeParagraph(ctx, start, end, paragraph) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 2 && wireType === 2) {
      const line = {
        words: [],
        geometry: { boundingBox: null },
      };
      decodeSub(ctx, state, line, decodeTextLine);
      paragraph.lines.push(line);
      return true;
    }
    if (field === 3 && wireType === 2) {
      decodeSub(ctx, state, paragraph.geometry, decodeGeometry);
      return true;
    }
    if (field === 4 && wireType === 0) {
      paragraph.writingDirection = readInt32(ctx, state);
      return true;
    }
    return false;
  });
}

function decodeTextLayout(ctx, start, end, paragraphs) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 1 && wireType === 2) {
      const paragraph = {
        lines: [],
        geometry: { boundingBox: null },
        writingDirection: 0,
      };
      decodeSub(ctx, state, paragraph, decodeParagraph);
      paragraphs.push(paragraph);
      return true;
    }
    return false;
  });
}

function decodeText(ctx, start, end, paragraphs) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 1 && wireType === 2) {
      decodeSub(ctx, state, paragraphs, decodeTextLayout);
      return true;
    }
    return false;
  });
}

function decodeTranslationStatus(ctx, start, end, translation) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 1 && wireType === 0) {
      translation.statusCode = readInt32(ctx, state);
      return true;
    }
    return false;
  });
}

function decodeTranslationStyle(ctx, start, end, line) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 1) {
      if (wireType === 0) {
        line.textColor = readUint32(ctx, state);
        return true;
      }
      if (wireType === 5) {
        line.textColor = readFixed32(ctx, state);
        return true;
      }
    }
    if (field === 2) {
      if (wireType === 0) {
        line.backgroundPrimaryColor = readUint32(ctx, state);
        return true;
      }
      if (wireType === 5) {
        line.backgroundPrimaryColor = readFixed32(ctx, state);
        return true;
      }
    }
    return false;
  });
}

function decodeTranslationWord(ctx, start, end, word) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 1 && wireType === 0) {
      word.start = readInt32(ctx, state);
      return true;
    }
    if (field === 2 && wireType === 0) {
      word.end = readInt32(ctx, state);
      return true;
    }
    return false;
  });
}

function decodeTranslationLine(ctx, start, end, line) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 1 && wireType === 0) {
      line.start = readInt32(ctx, state);
      return true;
    }
    if (field === 2 && wireType === 0) {
      line.end = readInt32(ctx, state);
      return true;
    }
    if (field === 3 && wireType === 2) {
      decodeSub(ctx, state, line, decodeTranslationStyle);
      return true;
    }
    if (field === 5 && wireType === 2) {
      const word = { start: 0, end: 0 };
      decodeSub(ctx, state, word, decodeTranslationWord);
      line.words.push(word);
      return true;
    }
    return false;
  });
}

function decodeTranslationData(ctx, start, end, translation) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 1 && wireType === 2) {
      decodeSub(ctx, state, translation, decodeTranslationStatus);
      return true;
    }
    if (field === 2 && wireType === 2) {
      translation.targetLanguage = readString(ctx, state);
      return true;
    }
    if (field === 4 && wireType === 2) {
      translation.translation = readString(ctx, state);
      return true;
    }
    if (field === 5 && wireType === 2) {
      const line = {
        start: 0,
        end: 0,
        textColor: 0,
        backgroundPrimaryColor: 0,
        words: [],
      };
      decodeSub(ctx, state, line, decodeTranslationLine);
      translation.lines.push(line);
      return true;
    }
    if (field === 7 && wireType === 0) {
      translation.writingDirection = readInt32(ctx, state);
      return true;
    }
    if (field === 8 && wireType === 0) {
      translation.alignment = readInt32(ctx, state);
      return true;
    }
    return false;
  });
}

function decodeDeepGleam(ctx, start, end, gleam) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 10 && wireType === 2) {
      if (!gleam.translation) {
        gleam.translation = {
          statusCode: 0,
          targetLanguage: "",
          translation: "",
          writingDirection: 0,
          alignment: 0,
          lines: [],
        };
      }
      decodeSub(ctx, state, gleam.translation, decodeTranslationData);
      return true;
    }
    return false;
  });
}

function decodeObjectsResponse(ctx, start, end, out) {
  eachField(ctx, start, end, (field, wireType, state) => {
    if (field === 3 && wireType === 2) {
      decodeSub(ctx, state, out.paragraphs, decodeText);
      return true;
    }
    if (field === 4 && wireType === 2) {
      const gleam = { translation: null };
      decodeSub(ctx, state, gleam, decodeDeepGleam);
      out.gleams.push(gleam);
      return true;
    }
    return false;
  });
}

export function decodeLensTranslateResponse(bytes) {
  const buf =
    bytes instanceof Uint8Array
      ? bytes
      : bytes instanceof ArrayBuffer
        ? new Uint8Array(bytes)
        : null;
  if (!buf) {
    throw new TypeError("bytes must be a Uint8Array or ArrayBuffer");
  }

  const out = { paragraphs: [], gleams: [] };
  const ctx = {
    buf,
    view: new DataView(buf.buffer, buf.byteOffset, buf.byteLength),
  };

  eachField(ctx, 0, buf.length, (field, wireType, state) => {
    if (field === 2 && wireType === 2) {
      decodeSub(ctx, state, out, decodeObjectsResponse);
      return true;
    }
    return false;
  });

  return out;
}
