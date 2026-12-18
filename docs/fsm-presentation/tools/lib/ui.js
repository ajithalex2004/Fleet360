// Small building blocks shared by the FSM slides: cards, icon dots, chips and step badges.
// Every shape gets an objectName so lib/anim.js can animate it.

// Rounded navy card. accent = theme slot name for the outline ("accent3"), or null for none.
function card(slide, pres, C, THEME, { x, y, w, h, name, accent = null, lineW = 1, trans = 0, fill = "text2" }) {
  slide.addShape(pres.shapes.ROUNDED_RECTANGLE, {
    x, y, w, h, rectRadius: 0.12,
    fill: { color: C[fill], transparency: trans },
    line: accent ? { color: THEME.colors[accent], width: lineW } : { type: "none" },
    objectName: name,
  });
}

// Icon inside a coloured circle. color = theme slot name.
async function iconDot(slide, pres, C, THEME, assets, { icon, x, y, d = 0.5, color = "accent1", name, alt }) {
  slide.addShape(pres.shapes.OVAL, { x, y, w: d, h: d, fill: { color: C[color] }, line: { type: "none" }, objectName: `${name}Dot` });
  const s = d * 0.52;
  slide.addImage({ data: await assets.icon(icon, "FFFFFF"), x: x + (d - s) / 2, y: y + (d - s) / 2, w: s, h: s, objectName: `${name}Icon`, altText: alt || name });
}

// Heading + description text block.
function titled(slide, C, { x, y, w, h, title, desc, name, titleSize = 15, descSize = 12, titleColor = "background1" }) {
  slide.addText([
    { text: title, options: { fontSize: titleSize, bold: true, color: C[titleColor], breakLine: true } },
    { text: desc, options: { fontSize: descSize, color: C.background2 } },
  ], { x, y, w, h, valign: "top", margin: 0, paraSpaceAfter: 3, isTextBox: true, objectName: name });
}

// Small pill label.
function chip(slide, pres, C, THEME, { x, y, w, h = 0.3, text, color = "accent1", name, size = 10, solid = false }) {
  slide.addText(text, {
    shape: pres.shapes.ROUNDED_RECTANGLE, x, y, w, h, rectRadius: h / 2,
    fill: solid ? { color: C[color] } : { color: C[color], transparency: 82 },
    line: { color: THEME.colors[color], width: 0.75 },
    fontSize: size, bold: true, color: solid ? C.background1 : C[color], align: "center", valign: "middle", margin: 0, objectName: name,
  });
}

// Small "EXAMPLE" caption so illustrative numbers are never mistaken for live data.
function exampleTag(slide, C, { x, y, w = 1.4, name = "exampleTag", text = "Example values" }) {
  slide.addText(text, { x, y, w, h: 0.22, fontSize: 9, italic: true, color: C.background2, align: "right", margin: 0, isTextBox: true, objectName: name });
}

module.exports = { card, iconDot, titled, chip, exampleTag };
