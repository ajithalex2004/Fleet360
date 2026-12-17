// Reads a PNG's pixel size from its header (no extra dependencies).
const fs = require("fs");

function imageSize(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString("ascii", 1, 4) !== "PNG") throw new Error(`${file} is not a PNG`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

module.exports = { imageSize };
