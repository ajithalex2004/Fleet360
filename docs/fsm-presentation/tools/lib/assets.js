// Shared image assets for the Fleet360 deck: backgrounds, the brand logo, and icons.
// Everything is generated in memory and returned as pptxgenjs "data" strings.
const path = require("path");
const sharp = require("sharp");
const React = require("react");
const ReactDOMServer = require("react-dom/server");

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const toData = (buf) => "image/png;base64," + buf.toString("base64");

// Radial navy glow used behind dark slides (13.333 x 7.5 in at 144 dpi).
async function darkBackground({ glow = "1B3366", base = "0A1326", cx = 0.62, cy = 0.5 } = {}) {
  const W = 1920, H = 1080;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs>
      <radialGradient id="g" cx="${cx}" cy="${cy}" r="0.75">
        <stop offset="0" stop-color="#${glow}"/>
        <stop offset="1" stop-color="#${base}"/>
      </radialGradient>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>
  </svg>`;
  return toData(await sharp(Buffer.from(svg)).png().toBuffer());
}

// The repo logo sits on a white square. Flood-fill the white that touches the image edge
// to transparent (inner highlights stay), then trim the empty margin.
async function brandLogo() {
  const file = path.join(REPO_ROOT, "public", "logo-fleet360.png");
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const isWhite = (i) => data[i] > 235 && data[i + 1] > 235 && data[i + 2] > 235;
  const seen = new Uint8Array(w * h);
  const stack = [];
  for (let x = 0; x < w; x++) stack.push([x, 0], [x, h - 1]);
  for (let y = 0; y < h; y++) stack.push([0, y], [w - 1, y]);
  while (stack.length) {
    const [x, y] = stack.pop();
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const p = y * w + x;
    if (seen[p]) continue;
    seen[p] = 1;
    const i = p * 4;
    if (!isWhite(i)) continue;
    data[i + 3] = 0;
    stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
  const buf = await sharp(data, { raw: { width: w, height: h, channels: 4 } }).trim().png().toBuffer();
  const meta = await sharp(buf).metadata();
  return { data: toData(buf), ratio: meta.width / meta.height };
}

// Render a react-icons component to a PNG data string.
async function icon(IconComponent, color = "FFFFFF", size = 256) {
  const svg = ReactDOMServer.renderToStaticMarkup(
    React.createElement(IconComponent, { color: "#" + color, size: String(size) })
  );
  return toData(await sharp(Buffer.from(svg)).resize(size, size).png().toBuffer());
}

module.exports = { darkBackground, brandLogo, icon };
