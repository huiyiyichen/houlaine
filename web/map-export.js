export async function saveMapImage(art, journey, tags = [], snapshot = null) {
  if (!art) throw new Error("未找到可导出的地图画布");
  const isNeural = Boolean(snapshot && snapshot.layout && art.classList && art.classList.contains("ng-svg"));
  const drawing = art.cloneNode(true);
  const vars = getComputedStyle(document.documentElement);
  for (const name of ["ink", "ink-soft", "paper", "mist", "line", "a", "a-soft", "b", "b-deep", "b-soft", "pine"]) {
    const val = vars.getPropertyValue("--" + name).trim();
    if (val) drawing.style.setProperty("--" + name, val);
  }
  const displayFont = vars.getPropertyValue("--display").trim() ||
    '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STZhongsong", "FangSong", serif';
  const bodyFont = vars.getPropertyValue("--body").trim() ||
    '"PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif';
  const svgDisplayFont = displayFont.replace(/"/g, "'");
  const svgBodyFont = bodyFont.replace(/"/g, "'");

  const drawW = isNeural ? 1040 : 1000;
  const drawH = isNeural ? 557 : 430;
  drawing.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  drawing.setAttribute("width", String(drawW));
  drawing.setAttribute("height", String(drawH));
  if (isNeural) drawing.setAttribute("viewBox", "0 0 1120 600");

  const styles = document.createElementNS("http://www.w3.org/2000/svg", "style");
  styles.textContent = isNeural
    ? [
      "text { font-family:" + svgBodyFont + "; }",
      ".ng-serif { font-family:" + svgDisplayFont + "; font-weight:700; }",
      ".ng-edge { fill:none; stroke-linecap:round; }",
      ".ng-pulse-line { opacity:0 !important; display:none; }"
    ].join("\n")
    : [
      ".route { fill:none; stroke-width:5; stroke-linecap:round }",
      ".rs { stroke:var(--ink) } .ra { stroke:var(--a) } .rb { stroke:var(--b) }",
      "text { fill:var(--ink); font-family:" + svgDisplayFont + "; font-weight:700 }",
      ".contour { fill:none; stroke:var(--ink); stroke-opacity:.07 }",
      ".unknown { fill:none; stroke:var(--ink-soft); stroke-width:3; stroke-dasharray:3 10; stroke-linecap:round }",
      ".cross-path { fill:none; stroke:var(--ink-soft); stroke-width:2.8; stroke-dasharray:5 5; stroke-linecap:round; opacity:.82 }",
      ".cross-pin .cross-ring { fill:var(--paper); stroke:var(--ink); stroke-width:2.4 }",
      ".cross-pin .cross-core { fill:var(--ink) }",
      ".pin circle { stroke:var(--paper); stroke-width:3 }",
      ".pin text { font-size:21px; text-anchor:middle; dominant-baseline:central; fill:white }",
      ".pin.b text { fill:var(--ink) }"
    ].join("\n");
  drawing.prepend(styles);

  const xml = new XMLSerializer().serializeToString(drawing);
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
  await image.decode();

  const cards = Array.isArray(journey.cards) ? journey.cards : [];
  const cardById = new Map(cards.map((card) => [card.id, card]));
  const canvas = document.createElement("canvas");
  canvas.width = isNeural ? 1160 : 1120;
  const ctx = canvas.getContext("2d");

  const tipFont = "20px " + bodyFont;
  const fromFont = "15px " + bodyFont;
  const emptyFont = "17px " + bodyFont;
  const titleFont = "700 34px " + displayFont;
  const colFont = "700 24px " + displayFont;
  const footFont = "15px " + bodyFont;
  const chipFont = "600 15px " + bodyFont;

  const weightLabels = [];
  if (isNeural && snapshot.data?.graph?.conditions && snapshot.weights) {
    for (const c of snapshot.data.graph.conditions) {
      const val = snapshot.weights[c.id];
      if (Number.isFinite(val)) weightLabels.push(c.label + " " + Math.round(val));
    }
  }
  const hasWeightsRow = weightLabels.length > 0;
  ctx.font = chipFont;
  const weightLine = hasWeightsRow ? "当前筹码权重：" + weightLabels.join("  ·  ") : "";
  const weightLines = weightLine ? wrap(ctx, weightLine, drawW) : [];
  const weightBlockH = weightLines.length ? weightLines.length * 24 + 14 : 0;

  const pair = isNeural ? snapshot.counterPair : null;
  let pairLines = [];
  if (pair && pair.source && pair.counter) {
    ctx.font = fromFont;
    const summary = "反例对照：" + pair.source.author + "（" + (journey.paths?.[pair.source.path]?.name || "") + "） vs " +
      pair.counter.author + "（" + (journey.paths?.[pair.counter.path]?.name || "") + "）" +
      (pair.sharedConditions?.length ? " · 共同条件：" + pair.sharedConditions.join("、") : "");
    pairLines = wrap(ctx, summary, drawW - 24);
  }
  const pairBlockH = pairLines.length ? pairLines.length * 22 + 24 : 0;

  const columns = ["a", "b"].map((path) => {
    const rawTips = Array.isArray(journey.map?.[path]) ? journey.map[path] : [];
    const tips = rawTips.map((item) => {
      ctx.font = tipFont;
      const lines = wrap(ctx, item.text, 445);
      const authors = Array.isArray(item.from)
        ? [...new Set(item.from.map((id) => cardById.get(id)?.author).filter(Boolean))]
        : [];
      const fromText = authors.length ? "来自 " + authors.join("、") + " 的讲述" : "";
      ctx.font = fromFont;
      const fromLines = fromText ? wrap(ctx, fromText, 445) : [];
      return { lines, fromLines };
    });
    const hasCards = cards.some((card) => card.path === path);
    const emptyText = hasCards ? "找到的讲述还不足以整理这条路的提醒。" : "这条路暂时还没有找到讲述。";
    ctx.font = emptyFont;
    const emptyLines = tips.length ? [] : wrap(ctx, emptyText, 455);
    return { path, tips, emptyLines };
  });

  const hasTransitions = (Array.isArray(journey.map?.transitions) && journey.map.transitions.length > 0) ||
    cards.some((c) => c.transition && c.transition.from && c.transition.to);
  const cleanTags = Array.isArray(tags) ? tags.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim()) : [];
  const footParts = ["来自 " + cards.length + " 段知乎经历", "提醒由看山（AI）整理"];
  if (hasTransitions) footParts.push("虚线小径：有过来人中途换过路");
  if (cleanTags.length) footParts.push("本次关注：" + cleanTags.join("、"));
  ctx.font = footFont;
  const footLines = wrap(ctx, footParts.join(" · "), drawW);

  const colHeights = columns.map(({ tips, emptyLines }) => {
    if (!tips.length) return emptyLines.length * 26 + 24;
    return tips.reduce((height, { lines, fromLines }) => {
      return height + lines.length * 30 + (fromLines.length ? fromLines.length * 22 + 4 : 0) + 18;
    }, 0);
  });
  const tallest = Math.max(60, ...colHeights);
  const footHeight = footLines.length * 22;
  const graphTop = 86 + weightBlockH;
  const colsTop = graphTop + drawH + 26 + pairBlockH;
  canvas.height = colsTop + 56 + tallest + footHeight + 24;

  const paperColor = vars.getPropertyValue("--paper").trim() || "#ffffff";
  const mistColor = vars.getPropertyValue("--mist").trim() || "#eef1f6";
  const inkColor = vars.getPropertyValue("--ink").trim() || "#0f1726";
  const softColor = vars.getPropertyValue("--ink-soft").trim() || "#566176";
  const lineColor = vars.getPropertyValue("--line").trim() || "#c4ccd9";

  ctx.fillStyle = paperColor;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = inkColor;
  ctx.font = titleFont;
  ctx.fillText(String(journey.title || "你的岔路口地图"), 60, 62, drawW);

  if (weightLines.length) {
    ctx.fillStyle = softColor;
    ctx.font = chipFont;
    let wy = 92;
    weightLines.forEach((line) => {
      ctx.fillText(line, 60, wy, drawW);
      wy += 24;
    });
  }

  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(59, graphTop - 1, drawW + 2, drawH + 2);
  ctx.drawImage(image, 60, graphTop, drawW, drawH);

  if (pairLines.length) {
    const py = graphTop + drawH + 14;
    ctx.fillStyle = mistColor;
    ctx.fillRect(60, py, drawW, pairBlockH - 8);
    ctx.strokeStyle = inkColor;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(60, py, drawW, pairBlockH - 8);
    ctx.fillStyle = inkColor;
    ctx.font = fromFont;
    let ty = py + 22;
    pairLines.forEach((line) => {
      ctx.fillText(line, 74, ty, drawW - 28);
      ty += 22;
    });
  }

  for (const [index, { path, tips, emptyLines }] of columns.entries()) {
    const x = index ? (isNeural ? 600 : 587) : 60;
    const routeColor = vars.getPropertyValue("--" + path).trim() || inkColor;
    ctx.fillStyle = routeColor;
    ctx.fillRect(x, colsTop, 10, 22);
    ctx.fillStyle = inkColor;
    ctx.font = colFont;
    ctx.fillText(String(journey.paths?.[path]?.name || ""), x + 22, colsTop + 20, 450);

    let y = colsTop + 56;
    if (!tips.length) {
      ctx.fillStyle = softColor;
      ctx.font = emptyFont;
      emptyLines.forEach((line) => {
        ctx.fillText(line, x, y);
        y += 26;
      });
      continue;
    }

    tips.forEach(({ lines, fromLines }, i) => {
      ctx.fillStyle = inkColor;
      ctx.font = tipFont;
      ctx.fillText(String(i + 1), x, y);
      lines.forEach((line) => {
        ctx.fillText(line, x + 31, y);
        y += 30;
      });
      if (fromLines.length) {
        ctx.fillStyle = softColor;
        ctx.font = fromFont;
        y += 2;
        fromLines.forEach((line) => {
          ctx.fillText(line, x + 31, y);
          y += 22;
        });
      }
      y += 18;
    });
  }

  ctx.fillStyle = softColor;
  ctx.font = footFont;
  let footY = canvas.height - 20 - (footLines.length - 1) * 22;
  footLines.forEach((line) => {
    ctx.fillText(line, 60, footY, drawW);
    footY += 22;
  });

  const png = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!png) throw new Error("地图图片未生成");
  const url = URL.createObjectURL(png);
  const link = document.createElement("a");
  link.href = url;
  link.download = "后来呢-岔路口地图.png";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const NO_LINE_START_RE = /^[，。、！？；：）》」』】”’…,.!?;:\])}]$/u;
const NO_LINE_END_RE = /^[（《「『【“‘(\[{]$/u;

function wrap(ctx, text, width) {
  const lines = [];
  let lineChars = [];
  for (const char of Array.from(String(text ?? ""))) {
    const candidate = lineChars.join("") + char;
    if (lineChars.length && ctx.measureText(candidate).width > width) {
      if (NO_LINE_START_RE.test(char)) {
        let cut = lineChars.length;
        while (cut > 1 && NO_LINE_START_RE.test(lineChars[cut - 1])) cut--;
        if (cut > 1) cut--;
        while (cut > 1 && NO_LINE_END_RE.test(lineChars[cut - 1])) cut--;
        if (cut > 0 && cut < lineChars.length) {
          const carried = lineChars.slice(cut);
          if (ctx.measureText(carried.join("") + char).width <= width) {
            lines.push(lineChars.slice(0, cut).join(""));
            lineChars = [...carried, char];
            continue;
          }
        }
        lineChars.push(char);
        continue;
      }
      let cut = lineChars.length;
      while (cut > 1 && NO_LINE_END_RE.test(lineChars[cut - 1])) cut--;
      if (cut > 0 && cut < lineChars.length) {
        const carried = lineChars.slice(cut);
        if (ctx.measureText(carried.join("") + char).width <= width) {
          lines.push(lineChars.slice(0, cut).join(""));
          lineChars = [...carried, char];
          continue;
        }
      }
      lines.push(lineChars.join(""));
      lineChars = [char];
      continue;
    }
    lineChars.push(char);
  }
  if (lineChars.length) lines.push(lineChars.join(""));
  return lines;
}
