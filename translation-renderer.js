(function initMangaeraTranslation(root) {
  const TRANSLATION_STATUS_SUCCESS = 1;
  const WRITING_DIRECTION_RTL = 1;
  const WRITING_DIRECTION_TOP_TO_BOTTOM = 2;
  const HULL_PADDING = 0.22;
  const RENDER_MIN_FONT_SIZE = 5;
  const RENDER_MAX_FONT_SIZE = 28;
  const MANGA_BOX_GROWTH = 1.25;
  const OUTLINE_SCALE = 1.0;
  const OUTLINE_RATIO = 0.09;
  const ALIGNMENT = { 0: "left", 1: "right", 2: "center" };
  const RTL_LANGS = new Set(["ar", "fa", "he", "ur"]);
  const CJK_LANGS = new Set(["ja", "zh", "ko", "yue", "zh-cn", "zh-tw", "zh-hk"]);
  const FONT_FAMILY = "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";

  function extractComicId(pathname) {
    if (typeof pathname !== "string") return null;
    const match = /^\/view\/(\d+)(?:\/|$)/.exec(pathname);
    return match ? match[1] : null;
  }

  function resolveImageUrl(rawSrc, baseHref) {
    if (typeof rawSrc !== "string") return null;
    const trimmed = rawSrc.trim();
    if (!trimmed) return null;
    try {
      return new URL(trimmed, baseHref).href;
    } catch {
      return null;
    }
  }

  function nextComicState(current, outcome) {
    const prev =
      current && typeof current === "object"
        ? current
        : { consecutiveEmpty: 0, disabled: false, hasTranslated: false };
    const consecutiveEmpty = Number(prev.consecutiveEmpty) || 0;
    const disabled = Boolean(prev.disabled);
    const hasTranslated = Boolean(prev.hasTranslated);

    if (outcome === "translated") {
      return { consecutiveEmpty: 0, disabled: false, hasTranslated: true };
    }
    if (outcome === "empty") {
      if (hasTranslated) {
        return { consecutiveEmpty: 0, disabled: false, hasTranslated: true };
      }
      const nextCount = consecutiveEmpty + 1;
      return {
        consecutiveEmpty: nextCount,
        disabled: disabled || nextCount >= 2,
        hasTranslated: false,
      };
    }
    return { consecutiveEmpty, disabled, hasTranslated };
  }

  function boxCorners(box, width, height) {
    const cx = box.centerX * width;
    const cy = box.centerY * height;
    const halfW = (box.width * width) / 2;
    const halfH = (box.height * height) / 2;
    const angle = -(box.rotationZ || 0);
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const offsets = [
      [-halfW, -halfH],
      [halfW, -halfH],
      [halfW, halfH],
      [-halfW, halfH],
    ];
    return offsets.map(([dx, dy]) => [
      cx + dx * cosA - dy * sinA,
      cy + dx * sinA + dy * cosA,
    ]);
  }

  function convexHull(points) {
    if (!Array.isArray(points) || points.length < 3) {
      return Array.isArray(points) ? points.slice() : [];
    }

    const uniqueMap = new Map();
    for (const pt of points) {
      const key = `${pt[0]},${pt[1]}`;
      if (!uniqueMap.has(key)) {
        uniqueMap.set(key, [pt[0], pt[1]]);
      }
    }
    const ordered = Array.from(uniqueMap.values()).sort((a, b) =>
      a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1],
    );
    if (ordered.length < 3) return ordered;

    function buildHalf(seq) {
      const chain = [];
      for (const p of seq) {
        while (chain.length >= 2) {
          const o = chain[chain.length - 2];
          const a = chain[chain.length - 1];
          const cross = (a[0] - o[0]) * (p[1] - o[1]) - (a[1] - o[1]) * (p[0] - o[0]);
          if (cross > 0) break;
          chain.pop();
        }
        chain.push(p);
      }
      chain.pop();
      return chain;
    }

    const lower = buildHalf(ordered);
    const upper = buildHalf(ordered.slice().reverse());
    return lower.concat(upper);
  }

  function extractParagraphSourceText(paragraph) {
    if (!paragraph || !Array.isArray(paragraph.lines)) return "";
    const parts = [];
    for (const line of paragraph.lines) {
      if (!line || !Array.isArray(line.words)) continue;
      let lineText = "";
      for (const word of line.words) {
        if (!word) continue;
        lineText += (word.plainText || "") + (word.textSeparator || "");
      }
      const trimmed = lineText.trim();
      if (trimmed) parts.push(trimmed);
    }
    return parts.join(" ").trim();
  }

  function normalizeCompareText(text) {
    return (text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function isAlreadyEnglish(sourceText, translationText, targetLanguage) {
    const baseTarget = (targetLanguage || "en").split("-")[0].toLowerCase();
    if (baseTarget !== "en") return false;
    const src = (sourceText || "").trim();
    if (!src) return false;
    const normSrc = normalizeCompareText(src);
    const normDst = normalizeCompareText(translationText);
    return Boolean(normSrc && normDst && normSrc === normDst);
  }

  function isRotatedVertical(box) {
    if (!box) return false;
    const rot = Math.abs(box.rotationZ || 0) % Math.PI;
    return rot > 0.7 && rot < Math.PI - 0.7;
  }

  function computeReflowBox(box, imgWidth, imgHeight) {
    const rotated = isRotatedVertical(box);
    const rawW = (rotated ? box.height : box.width) * imgWidth;
    const rawH = (rotated ? box.width : box.height) * imgHeight;
    const growth = Math.max(1.0, MANGA_BOX_GROWTH);
    let pw = rawW * growth;
    const ph = rawH * 1.05;
    if (ph > pw * 1.8) {
      const targetW = Math.min(ph * 0.48, imgWidth * 0.22);
      pw = Math.max(pw, targetW);
    }
    pw = Math.min(pw, imgWidth * 0.92);
    return {
      pw,
      ph,
      rotationZ: rotated ? 0 : box.rotationZ || 0,
    };
  }

  function isVerticalBox(box) {
    if (!box || box.width <= 0 || box.height <= 0) return false;
    if (box.height > box.width * 1.4) return true;
    return isRotatedVertical(box);
  }

  function isVerticalParagraph(paragraph, translation) {
    if (
      (paragraph && paragraph.writingDirection === WRITING_DIRECTION_TOP_TO_BOTTOM) ||
      (translation && translation.writingDirection === WRITING_DIRECTION_TOP_TO_BOTTOM)
    ) {
      return true;
    }
    const lines = paragraph && Array.isArray(paragraph.lines) ? paragraph.lines : [];
    let checkedLines = 0;
    let verticalLines = 0;
    for (const line of lines) {
      const lbox = line && line.geometry && line.geometry.boundingBox;
      if (!lbox) continue;
      checkedLines += 1;
      if (isVerticalBox(lbox)) verticalLines += 1;
    }
    if (checkedLines > 0 && verticalLines * 2 >= checkedLines) {
      return true;
    }
    const box = paragraph && paragraph.geometry && paragraph.geometry.boundingBox;
    if (box && lines.length <= 1 && isVerticalBox(box)) {
      return true;
    }
    return false;
  }

  function isLikelyNoiseOrSfx(paragraph, translation, hasVerticalPage) {
    const src = extractParagraphSourceText(paragraph);
    const cleanSrc = src.replace(/[\s…・.!?！？。、♡♥〜～ー\-「」『』（）()]+/g, "");
    const box = paragraph && paragraph.geometry && paragraph.geometry.boundingBox;
    const area = box ? box.width * box.height : 0;
    if (cleanSrc.length === 1 && area > 0 && area < 0.0012) {
      return true;
    }
    if (
      hasVerticalPage &&
      ((translation && translation.writingDirection === WRITING_DIRECTION_RTL) ||
        (paragraph && paragraph.writingDirection === WRITING_DIRECTION_RTL))
    ) {
      return true;
    }
    if (
      hasVerticalPage &&
      paragraph &&
      paragraph.writingDirection === 0 &&
      box &&
      isRotatedVertical(box)
    ) {
      return true;
    }
    return false;
  }

  function clusterParagraphs(paragraphs, gleams, imgWidth, imgHeight) {
    if (!Array.isArray(paragraphs) || !Array.isArray(gleams)) return [];

    let hasVerticalPage = false;
    for (let i = 0; i < paragraphs.length && i < gleams.length; i += 1) {
      const p = paragraphs[i];
      const t = gleams[i] && gleams[i].translation;
      if (!p || !t || t.statusCode !== TRANSLATION_STATUS_SUCCESS) continue;
      if (
        p.writingDirection === WRITING_DIRECTION_TOP_TO_BOTTOM ||
        t.writingDirection === WRITING_DIRECTION_TOP_TO_BOTTOM
      ) {
        hasVerticalPage = true;
        break;
      }
    }

    const skippedIndices = new Set();
    const vertIndices = [];
    for (let i = 0; i < paragraphs.length; i += 1) {
      if (i >= gleams.length) break;
      const g = gleams[i];
      const p = paragraphs[i];
      if (!g || !g.translation || !p || !p.geometry || !p.geometry.boundingBox) continue;
      const t = g.translation;
      if (t.statusCode !== TRANSLATION_STATUS_SUCCESS) continue;
      const srcText = extractParagraphSourceText(p);
      if (isAlreadyEnglish(srcText, t.translation, t.targetLanguage)) {
        skippedIndices.add(i);
        continue;
      }
      if (isLikelyNoiseOrSfx(p, t, hasVerticalPage)) {
        skippedIndices.add(i);
        continue;
      }
      if (isVerticalParagraph(p, t)) {
        vertIndices.push(i);
      }
    }

    const parent = new Map();
    for (const i of vertIndices) parent.set(i, i);

    function find(i) {
      let rootNode = i;
      while (parent.get(rootNode) !== rootNode) {
        rootNode = parent.get(rootNode);
      }
      let curr = i;
      while (curr !== rootNode) {
        const nxt = parent.get(curr);
        parent.set(curr, rootNode);
        curr = nxt;
      }
      return rootNode;
    }

    function union(i, j) {
      const ri = find(i);
      const rj = find(j);
      if (ri !== rj) parent.set(ri, rj);
    }

    function maxLineWidth(paragraph) {
      const lines = paragraph && Array.isArray(paragraph.lines) ? paragraph.lines : [];
      let best = 0;
      for (const line of lines) {
        const lbox = line && line.geometry && line.geometry.boundingBox;
        if (!lbox) continue;
        const w = (isRotatedVertical(lbox) ? lbox.height : lbox.width) * imgWidth;
        if (w > best) best = w;
      }
      if (best > 0) return best;
      const pbox = paragraph && paragraph.geometry && paragraph.geometry.boundingBox;
      if (!pbox) return 0;
      return (isRotatedVertical(pbox) ? pbox.height : pbox.width) * imgWidth;
    }

    for (let a = 0; a < vertIndices.length; a += 1) {
      const i = vertIndices[a];
      const bi = paragraphs[i].geometry.boundingBox;
      const colWi = maxLineWidth(paragraphs[i]);
      const y0i = (bi.centerY - bi.height / 2) * imgHeight;
      const y1i = (bi.centerY + bi.height / 2) * imgHeight;
      const x0i = (bi.centerX - bi.width / 2) * imgWidth;
      const x1i = (bi.centerX + bi.width / 2) * imgWidth;

      for (let b = a + 1; b < vertIndices.length; b += 1) {
        const j = vertIndices[b];
        const bj = paragraphs[j].geometry.boundingBox;
        const colWj = maxLineWidth(paragraphs[j]);
        const y0j = (bj.centerY - bj.height / 2) * imgHeight;
        const y1j = (bj.centerY + bj.height / 2) * imgHeight;
        const ovY = Math.max(0, Math.min(y1i, y1j) - Math.max(y0i, y0j));
        const minH = Math.min(bi.height * imgHeight, bj.height * imgHeight);
        if (minH > 0 && ovY / minH > 0.70) {
          const x0j = (bj.centerX - bj.width / 2) * imgWidth;
          const x1j = (bj.centerX + bj.width / 2) * imgWidth;
          const gapX = Math.max(0, Math.max(x0i, x0j) - Math.min(x1i, x1j));
          const minColW = Math.min(colWi, colWj);
          if (minColW > 0 && gapX < minColW * 0.90) {
            union(i, j);
          }
        }
      }
    }

    const clusters = new Map();
    for (const i of vertIndices) {
      const r = find(i);
      if (!clusters.has(r)) clusters.set(r, []);
      clusters.get(r).push(i);
    }

    const used = new Set();
    const items = [];

    for (const members of clusters.values()) {
      members.sort(
        (a, b) =>
          paragraphs[b].geometry.boundingBox.centerX -
          paragraphs[a].geometry.boundingBox.centerX,
      );

      const lines = [];
      const gleamLines = [];
      const texts = [];
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;

      for (const m of members) {
        used.add(m);
        const p = paragraphs[m];
        const t = gleams[m].translation;
        if (Array.isArray(p.lines)) lines.push(...p.lines);
        if (Array.isArray(t.lines)) gleamLines.push(...t.lines);
        const txt = (t.translation || "").trim();
        if (txt) texts.push(txt);
        const box = p.geometry.boundingBox;
        minX = Math.min(minX, box.centerX - box.width / 2);
        maxX = Math.max(maxX, box.centerX + box.width / 2);
        minY = Math.min(minY, box.centerY - box.height / 2);
        maxY = Math.max(maxY, box.centerY + box.height / 2);
      }

      const firstP = paragraphs[members[0]];
      const firstT = gleams[members[0]].translation;
      items.push({
        lines,
        bbox: {
          centerX: (minX + maxX) / 2,
          centerY: (minY + maxY) / 2,
          width: maxX - minX,
          height: maxY - minY,
          rotationZ:
            members.length === 1 ? firstP.geometry.boundingBox.rotationZ || 0 : 0,
          coordinateType: firstP.geometry.boundingBox.coordinateType || 0,
        },
        translation: texts.join(" "),
        targetLanguage: firstT.targetLanguage || "",
        writingDirection: WRITING_DIRECTION_TOP_TO_BOTTOM,
        alignment: firstT.alignment ?? 0,
        gleamLines,
      });
    }

    for (let i = 0; i < paragraphs.length; i += 1) {
      if (used.has(i) || skippedIndices.has(i) || i >= gleams.length) continue;
      const g = gleams[i];
      if (!g || !g.translation) continue;
      const t = g.translation;
      if (t.statusCode !== TRANSLATION_STATUS_SUCCESS) continue;
      const p = paragraphs[i];
      items.push({
        lines: Array.isArray(p.lines) ? p.lines : [],
        bbox: p.geometry ? p.geometry.boundingBox : null,
        translation: (t.translation || "").trim(),
        targetLanguage: t.targetLanguage || "",
        writingDirection: isVerticalParagraph(p, t)
          ? WRITING_DIRECTION_TOP_TO_BOTTOM
          : t.writingDirection || 0,
        alignment: t.alignment ?? 0,
        gleamLines: Array.isArray(t.lines) ? t.lines : [],
      });
    }

    return items;
  }

  function traceRoundedHullClip(ctx, hull, pad) {
    ctx.beginPath();
    if (pad <= 0) {
      ctx.moveTo(hull[0][0], hull[0][1]);
      for (let i = 1; i < hull.length; i += 1) {
        ctx.lineTo(hull[i][0], hull[i][1]);
      }
      ctx.closePath();
      return;
    }

    let cx = 0;
    let cy = 0;
    for (const pt of hull) {
      cx += pt[0];
      cy += pt[1];
    }
    cx /= hull.length;
    cy /= hull.length;

    const n = hull.length;
    const normals = [];
    for (let i = 0; i < n; i += 1) {
      const a = hull[i];
      const b = hull[(i + 1) % n];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      let nx = dy / len;
      let ny = -dx / len;
      const mx = (a[0] + b[0]) / 2 - cx;
      const my = (a[1] + b[1]) / 2 - cy;
      if (nx * mx + ny * my < 0) {
        nx = -nx;
        ny = -ny;
      }
      normals.push(Math.atan2(ny, nx));
    }

    let signedArea = 0;
    for (let i = 0; i < n; i += 1) {
      const a = hull[i];
      const b = hull[(i + 1) % n];
      signedArea += a[0] * b[1] - b[0] * a[1];
    }
    const anticlockwise = signedArea < 0;

    for (let i = 0; i < n; i += 1) {
      const prevAngle = normals[(i - 1 + n) % n];
      const nextAngle = normals[i];
      ctx.arc(hull[i][0], hull[i][1], pad, prevAngle, nextAngle, anticlockwise);
    }
    ctx.closePath();
  }

  function blurHullArea(ctx, sourceBitmap, imgWidth, imgHeight, lines, padding) {
    const points = [];
    let thinnest = Infinity;
    for (const line of lines) {
      const box = line && line.geometry && line.geometry.boundingBox;
      if (!box) continue;
      points.push(...boxCorners(box, imgWidth, imgHeight));
      thinnest = Math.min(thinnest, box.width * imgWidth, box.height * imgHeight);
    }

    const hull = convexHull(points);
    if (hull.length < 3) return;

    const pad = Number.isFinite(thinnest) ? Math.round(thinnest * padding) : 0;
    const radius = Math.max(8, Math.floor((Number.isFinite(thinnest) ? thinnest : 20) * 0.4));

    ctx.save();
    traceRoundedHullClip(ctx, hull, pad);
    ctx.clip();
    ctx.filter = `blur(${radius}px)`;
    ctx.drawImage(sourceBitmap, 0, 0, imgWidth, imgHeight);
    ctx.restore();
  }

  function argbComponents(value) {
    return {
      r: (value >>> 16) & 0xff,
      g: (value >>> 8) & 0xff,
      b: value & 0xff,
      a: ((value >>> 24) & 0xff) / 255,
    };
  }

  function relativeLuminance(c) {
    return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
  }

  function resolveColors(style) {
    if (!style || (!style.textColor && !style.backgroundPrimaryColor)) {
      return {
        fill: "rgba(0, 0, 0, 1)",
        outline: "rgba(255, 255, 255, 1)",
      };
    }
    const fg = argbComponents(style.textColor || 0xff000000);
    const bg = argbComponents(style.backgroundPrimaryColor || 0xffffffff);
    const l1 = relativeLuminance(fg);
    const l2 = relativeLuminance(bg);
    const contrast = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const bgLum = relativeLuminance(bg);
    if (bgLum > 0.5) {
      return { fill: "#111111", outline: "rgba(255, 255, 255, 0.95)" };
    }
    if (contrast < 1.5) {
      return { fill: "#ffffff", outline: "rgba(0, 0, 0, 0.95)" };
    }
    return {
      fill: `rgba(${fg.r}, ${fg.g}, ${fg.b}, ${fg.a.toFixed(3)})`,
      outline: `rgba(${bg.r}, ${bg.g}, ${bg.b}, ${bg.a.toFixed(3)})`,
    };
  }

  function wrapsPerCharacter(targetLanguage) {
    const lower = (targetLanguage || "").toLowerCase();
    const base = lower.split("-")[0];
    return CJK_LANGS.has(base) || CJK_LANGS.has(lower);
  }

  function measureTextWidth(ctx, text, fontSize) {
    if (!text) return 0;
    const measured = ctx && typeof ctx.measureText === "function" ? ctx.measureText(text).width : 0;
    const minPlausible = text.length * fontSize * 0.25;
    if (Number.isFinite(measured) && measured >= minPlausible) {
      return measured;
    }
    return text.length * fontSize * 0.56;
  }

  function wrapText(ctx, text, maxWidth, perCharacter, fontSize = 14) {
    const lines = [];
    const hardLines = text.split(/\r?\n/);
    for (const hard of hardLines) {
      if (!hard) {
        lines.push("");
        continue;
      }
      const tokens = perCharacter ? Array.from(hard) : hard.trim().split(/\s+/);
      const joiner = perCharacter ? "" : " ";
      let current = "";
      for (const token of tokens) {
        const candidate = current ? `${current}${joiner}${token}` : token;
        if (!current || measureTextWidth(ctx, candidate, fontSize) <= maxWidth) {
          current = candidate;
        } else {
          lines.push(current);
          current = token;
        }
      }
      if (current) lines.push(current);
    }
    return lines;
  }

  function balanceWrappedLines(ctx, text, maxWidth, perCharacter, fontSize = 14) {
    const greedy = wrapText(ctx, text, maxWidth, perCharacter, fontSize);
    if (perCharacter || greedy.length <= 1 || /\r?\n/.test(text)) {
      return greedy;
    }
    const targetCount = greedy.length;
    let low = Math.ceil(maxWidth * 0.35);
    let high = Math.floor(maxWidth);
    let best = greedy;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const candidate = wrapText(ctx, text, mid, false, fontSize);
      if (candidate.length <= targetCount) {
        best = candidate;
        high = mid - 1;
      } else {
        low = mid + 1;
      }
    }
    return best;
  }

  function fitTextBlock(ctx, text, boxW, boxH, perCharacter) {
    let low = RENDER_MIN_FONT_SIZE;
    let high = RENDER_MAX_FONT_SIZE;
    let bestLines = [];

    while (low <= high) {
      const mid = (low + high) >> 1;
      ctx.font = `600 ${mid}px ${FONT_FAMILY}`;
      const lines = balanceWrappedLines(ctx, text, boxW, perCharacter, mid);
      const lineHeight = mid * 1.2;
      const totalH = lines.length * lineHeight;
      let widest = 0;
      for (const ln of lines) {
        const w = measureTextWidth(ctx, ln, mid);
        if (w > widest) widest = w;
      }
      if (widest >= boxW || totalH >= boxH) {
        high = mid - 1;
      } else {
        low = mid + 1;
        bestLines = lines;
      }
    }

    let fontSize = Math.max(RENDER_MIN_FONT_SIZE, Math.min(low - 1, RENDER_MAX_FONT_SIZE));
    if (bestLines.length === 0) {
      ctx.font = `600 ${fontSize}px ${FONT_FAMILY}`;
      bestLines = balanceWrappedLines(ctx, text, boxW, perCharacter, fontSize);
    }

    return { fontSize, lines: bestLines };
  }

  function fitSingleLine(ctx, text, boxW, boxH) {
    let low = RENDER_MIN_FONT_SIZE;
    let high = RENDER_MAX_FONT_SIZE;

    while (low <= high) {
      const mid = (low + high) >> 1;
      ctx.font = `600 ${mid}px ${FONT_FAMILY}`;
      const w = measureTextWidth(ctx, text, mid);
      const h = mid * 1.2;
      if (w >= boxW || h >= boxH) {
        high = mid - 1;
      } else {
        low = mid + 1;
      }
    }

    return Math.max(RENDER_MIN_FONT_SIZE, Math.min(low - 1, RENDER_MAX_FONT_SIZE));
  }

  function resolveAlignment(item, isRtl) {
    let align = ALIGNMENT[item.alignment] || "center";
    if (isRtl && align === "left") align = "right";
    return align;
  }

  function drawTextLines(ctx, lines, fontSize, boxW, boxH, cx, cy, rotationZ, align, colors) {
    const lineHeight = fontSize * 1.18;
    const totalH = lines.length * lineHeight;
    const outlinePx = Math.max(1.2, fontSize * OUTLINE_RATIO * OUTLINE_SCALE);

    ctx.save();
    ctx.translate(cx, cy);
    if (rotationZ) ctx.rotate(-rotationZ);
    ctx.font = `600 ${fontSize}px ${FONT_FAMILY}`;
    ctx.textBaseline = "top";
    ctx.textAlign = align;
    ctx.fillStyle = colors.fill;
    ctx.strokeStyle = colors.outline;
    ctx.lineWidth = outlinePx * 2;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    let x = 0;
    if (align === "left") x = -boxW / 2;
    else if (align === "right") x = boxW / 2;

    let y = -totalH / 2;
    for (const line of lines) {
      ctx.strokeText(line, x, y);
      ctx.fillText(line, x, y);
      y += lineHeight;
    }
    ctx.restore();
  }

  function buildLineText(translation, tline, nextLine) {
    if (!tline || !Array.isArray(tline.words) || tline.words.length === 0) {
      if (tline && tline.end > tline.start) {
        return translation.slice(tline.start, tline.end);
      }
      return "";
    }
    const words = tline.words;
    let out = "";
    for (let i = 0; i < words.length; i += 1) {
      const w = words[i];
      out += translation.slice(w.start, w.end);
      if (i < words.length - 1) {
        out += translation.slice(w.end, words[i + 1].start);
      } else if (nextLine && Array.isArray(nextLine.words) && nextLine.words.length > 0) {
        out += translation.slice(w.end, nextLine.words[0].start);
      }
    }
    return out;
  }

  function shouldReflowHorizontally(targetLanguage) {
    const lower = (targetLanguage || "").toLowerCase();
    const base = lower.split("-")[0];
    return !(CJK_LANGS.has(lower) || CJK_LANGS.has(base));
  }

  function hasRenderableText(item, imgWidth, imgHeight) {
    if (!item) return false;
    const vertical = item.writingDirection === WRITING_DIRECTION_TOP_TO_BOTTOM;
    const reflow = vertical && shouldReflowHorizontally(item.targetLanguage);
    if (reflow && item.bbox) {
      const growth = Math.max(1.0, MANGA_BOX_GROWTH);
      const pw = item.bbox.width * imgWidth * growth;
      const ph = item.bbox.height * imgHeight * Math.min(growth, 1.2);
      return pw >= 1 && ph >= 1 && Boolean((item.translation || "").trim());
    }
    if (
      Array.isArray(item.gleamLines) &&
      Array.isArray(item.lines) &&
      item.gleamLines.length === item.lines.length &&
      item.gleamLines.length > 0
    ) {
      for (let i = 0; i < item.gleamLines.length; i += 1) {
        const tline = item.gleamLines[i];
        const pbox = item.lines[i] && item.lines[i].geometry && item.lines[i].geometry.boundingBox;
        if (!pbox) continue;
        if (pbox.width * imgWidth < 1 || pbox.height * imgHeight < 1) continue;
        const nextLine = i + 1 < item.gleamLines.length ? item.gleamLines[i + 1] : null;
        if (buildLineText(item.translation || "", tline, nextLine).trim()) {
          return true;
        }
      }
      return false;
    }
    if (item.bbox && (item.translation || "").trim()) {
      return item.bbox.width * imgWidth >= 1 && item.bbox.height * imgHeight >= 1;
    }
    return false;
  }

  function renderTranslationOverlay(canvas, sourceBitmap, imgWidth, imgHeight, items) {
    const renderableItems = Array.isArray(items)
      ? items.filter((item) => hasRenderableText(item, imgWidth, imgHeight))
      : [];
    if (renderableItems.length === 0) {
      canvas.width = 0;
      canvas.height = 0;
      return 0;
    }

    canvas.width = imgWidth;
    canvas.height = imgHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      return 0;
    }
    if (typeof ctx.clearRect === "function") {
      ctx.clearRect(0, 0, imgWidth, imgHeight);
    }

    for (const item of renderableItems) {
      if (Array.isArray(item.lines) && item.lines.length > 0) {
        blurHullArea(ctx, sourceBitmap, imgWidth, imgHeight, item.lines, HULL_PADDING);
      }
    }

    let drawn = 0;
    for (const item of renderableItems) {
      const vertical = item.writingDirection === WRITING_DIRECTION_TOP_TO_BOTTOM;
      const baseLang = (item.targetLanguage || "").split("-")[0].toLowerCase();
      const isRtl =
        item.writingDirection === WRITING_DIRECTION_RTL || RTL_LANGS.has(baseLang);
      const reflow = vertical && shouldReflowHorizontally(item.targetLanguage);
      const align = reflow ? "center" : resolveAlignment(item, isRtl);

      if (reflow && item.bbox) {
        const { pw, ph, rotationZ } = computeReflowBox(item.bbox, imgWidth, imgHeight);
        const text = (item.translation || "").trim();
        if (pw >= 1 && ph >= 1 && text) {
          const perChar = wrapsPerCharacter(item.targetLanguage);
          const { fontSize, lines } = fitTextBlock(ctx, text, pw, ph, perChar);
          const colors = resolveColors(item.gleamLines && item.gleamLines[0]);
          const drawCx = Math.max(pw / 2 + 2, Math.min(imgWidth - pw / 2 - 2, item.bbox.centerX * imgWidth));
          drawTextLines(
            ctx,
            lines,
            fontSize,
            pw,
            ph,
            drawCx,
            item.bbox.centerY * imgHeight,
            rotationZ,
            align,
            colors,
          );
          drawn += lines.length;
        }
        continue;
      }

      if (
        Array.isArray(item.gleamLines) &&
        Array.isArray(item.lines) &&
        item.gleamLines.length === item.lines.length &&
        item.gleamLines.length > 0
      ) {
        for (let i = 0; i < item.gleamLines.length; i += 1) {
          const tline = item.gleamLines[i];
          const pbox = item.lines[i] && item.lines[i].geometry && item.lines[i].geometry.boundingBox;
          if (!pbox) continue;
          const bw = pbox.width * imgWidth;
          const bh = pbox.height * imgHeight;
          if (bw < 1 || bh < 1) continue;
          const nextLine = i + 1 < item.gleamLines.length ? item.gleamLines[i + 1] : null;
          const text = buildLineText(item.translation || "", tline, nextLine).trim();
          if (!text) continue;
          const colors = resolveColors(tline);
          if (isVerticalBox(pbox) && shouldReflowHorizontally(item.targetLanguage)) {
            const { pw: rw, ph: rh, rotationZ: drawRot } = computeReflowBox(pbox, imgWidth, imgHeight);
            const perChar = wrapsPerCharacter(item.targetLanguage);
            const { fontSize, lines } = fitTextBlock(ctx, text, rw, rh, perChar);
            drawTextLines(
              ctx,
              lines,
              fontSize,
              rw,
              rh,
              pbox.centerX * imgWidth,
              pbox.centerY * imgHeight,
              drawRot,
              align,
              colors,
            );
            drawn += lines.length;
            continue;
          }
          const fontSize = fitSingleLine(ctx, text, bw, bh);
          drawTextLines(
            ctx,
            [text],
            fontSize,
            bw,
            bh,
            pbox.centerX * imgWidth,
            pbox.centerY * imgHeight,
            pbox.rotationZ || 0,
            align,
            colors,
          );
          drawn += 1;
        }
      } else if (item.bbox && item.translation) {
        const pw = item.bbox.width * imgWidth;
        const ph = item.bbox.height * imgHeight;
        if (pw >= 1 && ph >= 1) {
          const perChar = wrapsPerCharacter(item.targetLanguage);
          const { fontSize, lines } = fitTextBlock(ctx, item.translation, pw, ph, perChar);
          const colors = resolveColors(item.gleamLines && item.gleamLines[0]);
          const rot = Math.abs(item.bbox.rotationZ || 0) % Math.PI;
          const drawRot = rot > 0.7 && rot < Math.PI - 0.7 ? 0 : item.bbox.rotationZ || 0;
          drawTextLines(
            ctx,
            lines,
            fontSize,
            pw,
            ph,
            item.bbox.centerX * imgWidth,
            item.bbox.centerY * imgHeight,
            drawRot,
            align,
            colors,
          );
          drawn += lines.length;
        }
      }
    }

    if (drawn === 0) {
      canvas.width = 0;
      canvas.height = 0;
    }
    return drawn;
  }

  const api = {
    extractComicId,
    resolveImageUrl,
    nextComicState,
    clusterParagraphs,
    convexHull,
    renderTranslationOverlay,
  };

  root.__mangaeraTranslation = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
