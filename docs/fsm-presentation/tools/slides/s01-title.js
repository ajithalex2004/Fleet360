// Slide 1 - Title. Hub (FSM engine) with the three apps around it, the AI badge, and the fleet core beneath.
const { FaUserTie, FaDesktop, FaMobileScreenButton, FaWandMagicSparkles } = require("react-icons/fa6");
const { chip } = require("../lib/ui");

const APPS = [
  { label: "Customer Portal", sub: "Request · track · rate", icon: FaUserTie, color: "accent2", dx: -2.35, dy: -1.55 },
  { label: "Operations Console", sub: "Dispatch · SLA · billing", icon: FaDesktop, color: "accent3", dx: 2.35, dy: -1.55 },
  { label: "Technician App", sub: "Offline · EN / AR / UR", icon: FaMobileScreenButton, color: "accent4", dx: 0, dy: 1.75 },
];
const AGENDA = ["1  Concept", "2  Workflows", "3  Use cases", "4  Insights"];

const NOTES = `[Timing: about 30 seconds. Let the opening animation finish before you speak.]

Good morning, everyone.

Fleet360 already runs vehicles: where they are, how they're maintained, what they cost. Field Service Management builds on that, adding technicians, customers and AI on the same data.

You'll see three apps: the Customer Portal to raise and track jobs, the Operations Console to plan and dispatch, and the Technician App for the engineer on site.

We'll go in four steps: the concept, the daily workflow, two real stories, and the insights and AI behind it.`;

module.exports = {
  section: "Act I — The Concept",
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Title (dark)", sectionTitle: "Act I — The Concept" });
    const gold = THEME.colors.accent1;

    const logo = await assets.brandLogo();
    const logoH = 1.55;
    slide.addImage({ data: logo.data, x: 0.7, y: 0.85, w: logoH * logo.ratio, h: logoH, objectName: "logo", altText: "Fleet360 logo" });
    slide.addText([
      { text: "Field Service,", options: { breakLine: true } },
      { text: "Request to Resolution", options: { color: C.accent1 } },
    ], { placeholder: "title", align: "left" });
    slide.addText("Technicians, customers and AI on top of the Fleet360 fleet platform", { placeholder: "body", objectName: "subtitle" });

    AGENDA.forEach((t, i) => chip(slide, pres, C, THEME, { x: 0.7 + i * 1.38, y: 5.95, w: 1.26, h: 0.36, text: t, color: "accent1", name: `agenda${i + 1}`, size: 11 }));
    slide.addText("FIELD SERVICE MANAGEMENT  ·  10-MINUTE BRIEFING", {
      x: 0.7, y: 6.55, w: 5.6, h: 0.35, fontSize: 11, bold: true, charSpacing: 2, color: C.background2, margin: 0, isTextBox: true, objectName: "caption",
    });

    // Right-hand diagram.
    const hub = { x: 9.55, y: 3.35 };
    const NODE = 0.9;
    for (const [i, a] of APPS.entries()) {
      const cx = hub.x + a.dx, cy = hub.y + a.dy;
      // Connector from hub edge to node edge.
      const len = Math.hypot(a.dx, a.dy), ux = a.dx / len, uy = a.dy / len;
      const sx = hub.x + ux * 0.95, sy = hub.y + uy * 0.95, ex = cx - ux * (NODE / 2 + 0.05), ey = cy - uy * (NODE / 2 + 0.05);
      slide.addShape(pres.shapes.LINE, {
        x: Math.min(sx, ex), y: Math.min(sy, ey), w: Math.max(Math.abs(ex - sx), 0.001), h: Math.max(Math.abs(ey - sy), 0.001),
        flipH: ex < sx, flipV: ey < sy, line: { color: THEME.colors[a.color], width: 2.5, dashType: "dash" }, objectName: `link${i + 1}`,
      });
      slide.addShape(pres.shapes.OVAL, { x: cx - NODE / 2, y: cy - NODE / 2, w: NODE, h: NODE, fill: { color: C[a.color] }, line: { color: "FFFFFF", width: 1.5 }, objectName: `node${i + 1}` });
      slide.addImage({ data: await assets.icon(a.icon, "FFFFFF"), x: cx - 0.22, y: cy - 0.22, w: 0.44, h: 0.44, objectName: `icon${i + 1}`, altText: a.label });
      const below = a.dy > 0;
      slide.addText([
        { text: a.label, options: { fontSize: 15, bold: true, color: C.background1, breakLine: true } },
        { text: a.sub, options: { fontSize: 11, color: C.background2 } },
      ], {
        x: below ? cx + NODE / 2 + 0.15 : cx - 1.3, y: below ? cy - 0.3 : cy - NODE / 2 - 0.72, w: 2.6, h: 0.62,
        align: below ? "left" : "center", valign: "bottom", margin: 0, isTextBox: true, objectName: `label${i + 1}`,
      });
    }
    slide.addShape(pres.shapes.OVAL, { x: hub.x - 1.12, y: hub.y - 1.12, w: 2.24, h: 2.24, fill: { type: "none" }, line: { color: gold, width: 1, transparency: 50 }, objectName: "hubRing" });
    slide.addText([
      { text: "FLEET360", options: { fontSize: 11, bold: true, color: C.accent1, charSpacing: 2, breakLine: true } },
      { text: "FSM", options: { fontSize: 30, bold: true, color: C.background1, breakLine: true } },
      { text: "live engine", options: { fontSize: 11, color: C.background2 } },
    ], { shape: pres.shapes.OVAL, x: hub.x - 0.85, y: hub.y - 0.85, w: 1.7, h: 1.7, fill: { color: C.text2 }, line: { color: gold, width: 2.5 }, align: "center", valign: "middle", margin: 0, objectName: "hub" });
    // AI badge on the hub.
    slide.addShape(pres.shapes.OVAL, { x: hub.x + 0.9, y: hub.y + 0.05, w: 0.56, h: 0.56, fill: { color: C.accent5 }, line: { color: "FFFFFF", width: 1.5 }, objectName: "aiDot" });
    slide.addImage({ data: await assets.icon(FaWandMagicSparkles, "FFFFFF"), x: hub.x + 1.04, y: hub.y + 0.19, w: 0.28, h: 0.28, objectName: "aiIcon", altText: "AI" });
    slide.addText("Governed AI agents & copilots", { x: hub.x + 1.55, y: hub.y + 0.08, w: 1.6, h: 0.5, fontSize: 11, bold: true, color: C.accent5, valign: "middle", margin: 0, isTextBox: true, objectName: "aiLabel" });

    // Fleet core foundation.
    slide.addText([
      { text: "BUILT ON THE FLEET360 CORE   ", options: { fontSize: 10, bold: true, charSpacing: 1.5, color: C.accent1 } },
      { text: "vehicles · telematics · van stock · billing", options: { fontSize: 12, color: C.background1 } },
    ], { shape: pres.shapes.ROUNDED_RECTANGLE, x: 7.0, y: 6.2, w: 5.65, h: 0.55, rectRadius: 0.1, fill: { color: C.text2 }, line: { color: gold, width: 1 }, align: "center", valign: "middle", margin: 0, objectName: "core" });

    slide.addNotes(NOTES);
    const steps = [
      { items: [{ name: "core", effect: "wipeUp", dur: 500 }, { name: "hub", effect: "zoom", dur: 600, delay: 300 }, { name: "hubRing", effect: "fade", dur: 600, delay: 500 }] },
      ...APPS.map((_, i) => ({
        gap: -250,
        items: [
          { name: `link${i + 1}`, effect: "fade", dur: 350 },
          { name: `node${i + 1}`, effect: "zoom", dur: 350, delay: 150 },
          { name: `icon${i + 1}`, effect: "zoom", dur: 350, delay: 150 },
          { name: `label${i + 1}`, effect: "fade", dur: 350, delay: 250 },
        ],
      })),
      { items: [{ name: "aiDot", effect: "zoom", dur: 400 }, { name: "aiIcon", effect: "zoom", dur: 400 }, { name: "aiLabel", effect: "fade", dur: 400, delay: 200 }] },
      {
        items: [
          { name: "logo", effect: "fade", dur: 600 },
          { name: "ph:title", effect: "floatIn", dur: 700, delay: 200 },
          { name: "ph:body", effect: "fade", dur: 500, delay: 700 },
          ...AGENDA.map((_, i) => ({ name: `agenda${i + 1}`, effect: "floatIn", dur: 350, delay: 1000 + i * 150 })),
          { name: "caption", effect: "fade", dur: 500, delay: 1600 },
        ],
      },
    ];
    return { transition: "fade", steps };
  },
};
