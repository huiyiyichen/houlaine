// 把“看整张图”存成一张海报：标题、两条路的名字、整张路网、样本说明。
const PAINT = [
  "fill", "stroke", "stroke-width", "stroke-dasharray", "stroke-linecap", "stroke-linejoin",
  "opacity", "stop-color", "display"
];

export async function saveMapPoster(svg, { title, paths, count }) {
  // 页面样式带不进图片里，这里把每个元素算出来的颜色和线型写到副本上
  const drawing = svg.cloneNode(true);
  const originals = [svg, ...svg.querySelectorAll("*")];
  [drawing, ...drawing.querySelectorAll("*")].forEach((node, index) => {
    const computed = getComputedStyle(originals[index]);
    node.setAttribute("style", PAINT.map((name) => `${name}:${computed.getPropertyValue(name)}`).join(";"));
    node.removeAttribute("class");
  });

  const [, , boxWidth, boxHeight] = drawing.getAttribute("viewBox").split(" ").map(Number);
  const width = 1480;
  const artHeight = Math.round(boxHeight * (width / boxWidth));
  drawing.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  drawing.setAttribute("width", String(width));
  drawing.setAttribute("height", String(artHeight));
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(drawing));
  await image.decode();

  const vars = getComputedStyle(document.documentElement);
  const color = (name) => vars.getPropertyValue("--" + name).trim();
  const display = vars.getPropertyValue("--display").trim();
  const body = vars.getPropertyValue("--body").trim();

  const canvas = document.createElement("canvas");
  canvas.width = width + 120;
  canvas.height = artHeight + 280;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = color("mist");
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = color("ink");
  ctx.font = `900 60px ${display}`;
  ctx.fillText(String(title), 60, 100, width);

  let x = 60;
  ctx.font = `700 30px ${display}`;
  for (const path of ["a", "b"]) {
    const name = String(paths[path]?.name ?? "");
    ctx.fillStyle = color(path);
    ctx.fillRect(x, 136, 56, 12);
    ctx.fillStyle = color("ink");
    ctx.fillText(name, x + 72, 153);
    x += 72 + ctx.measureText(name).width + 56;
  }

  ctx.drawImage(image, 60, 184, width, artHeight);
  ctx.fillStyle = color("ink-soft");
  ctx.font = `24px ${body}`;
  ctx.fillText(`后来呢 · 这张地图来自 ${count} 段知乎经历 · 实线是同一个人接着说的后来`, 60, canvas.height - 40, width);

  const png = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!png) throw new Error("地图图片未生成");
  const url = URL.createObjectURL(png);
  const link = document.createElement("a");
  link.href = url;
  link.download = "后来呢-岔路口地图.png";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
