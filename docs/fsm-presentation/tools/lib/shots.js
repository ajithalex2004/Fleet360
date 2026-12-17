// Real app screenshots (docs/presentation/screenshots) placed as framed "windows" with a soft shadow.
const fs = require("fs");
const path = require("path");
const { imageSize } = require("./img-size");

const DIR = path.resolve(__dirname, "..", "..", "screenshots");

// Adds a white frame + the image. Give w (height follows the image's aspect) or h.
// Returns { x, y, w, h } of the image.
function addShot(slide, pres, THEME, { file, x, y, w, h, name, alt, ratio }) {
  const full = path.join(DIR, file);
  if (!fs.existsSync(full)) return placeholder(slide, pres, THEME, { file, x, y, w: w || h * (ratio || 1.6), h: h || w / (ratio || 1.6), name });
  const { width, height } = imageSize(full);
  if (w && !h) h = (w * height) / width;
  if (h && !w) w = (h * width) / height;
  slide.addShape(pres.shapes.RECTANGLE, {
    x: x - 0.04, y: y - 0.04, w: w + 0.08, h: h + 0.08, fill: { color: "FFFFFF" }, line: { color: THEME.colors.accent6, width: 0.75 },
    shadow: { type: "outer", color: "000000", blur: 14, offset: 4, angle: 90, opacity: 0.45 }, objectName: `${name}Frame`,
  });
  slide.addImage({ path: full, x, y, w, h, objectName: name, altText: alt });
  return { x, y, w, h };
}

// A phone-shaped frame (dark bezel, rounded) around a mobile screenshot. w = outer width.
// Returns the screen rectangle { x, y, w, h }.
function addPhone(slide, pres, { file, x, y, w, name, alt, ratio }) {
  const full = path.join(DIR, file);
  const { width, height } = fs.existsSync(full) ? imageSize(full) : { width: 390, height: 390 * (ratio || 1.9) };
  const bez = 0.09, top = 0.16;
  const sw = w - 2 * bez, sh = (sw * height) / width;
  const h = sh + top + 0.16;
  slide.addShape(pres.shapes.ROUNDED_RECTANGLE, {
    x, y, w, h, rectRadius: 0.22, fill: { color: "05080F" }, line: { color: "3A4558", width: 1.25 },
    shadow: { type: "outer", color: "000000", blur: 16, offset: 5, angle: 90, opacity: 0.5 }, objectName: `${name}Frame`,
  });
  if (fs.existsSync(full)) slide.addImage({ path: full, x: x + bez, y: y + top, w: sw, h: sh, objectName: name, altText: alt });
  else slide.addText(`[screenshot pending: ${file}]`, { x: x + bez, y: y + top, w: sw, h: sh, fontSize: 10, color: "FF5555", fill: { color: "222222" }, align: "center", objectName: name });
  return { x: x + bez, y: y + top, w: sw, h: sh, outerH: h };
}

// Visible stand-in while a screenshot has not been captured yet (build never fails on it).
function placeholder(slide, pres, THEME, { file, x, y, w, h, name }) {
  slide.addShape(pres.shapes.RECTANGLE, { x, y, w, h, fill: { color: "222222" }, line: { color: "FF5555", width: 1 }, objectName: `${name}Frame` });
  slide.addText(`[screenshot pending: ${file}]`, { x, y, w, h, fontSize: 10, color: "FF5555", align: "center", isTextBox: true, objectName: name });
  console.warn(`  ! screenshot missing: ${file}`);
  return { x, y, w, h };
}

module.exports = { addShot, addPhone, SHOT_DIR: DIR };
