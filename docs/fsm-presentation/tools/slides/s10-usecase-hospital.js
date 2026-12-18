// Slide 10 - Use case 1: hospital chiller fault (example timeline from the reference deck; every step maps to a real feature).
const { FaMobileScreenButton, FaWandMagicSparkles, FaWifi, FaStar } = require("react-icons/fa6");
const { addKicker } = require("../lib/theme");
const { exampleTag } = require("../lib/ui");

const SECTION = "Act III — Real-World Use Cases";
const STEPS = [
  { time: "08:02", t: "Branded request", d: "Hospital engineer opens the EXL-branded app, picks the site and the chiller. Ticket FSM-SRQ-2612-001 is created.", icon: FaMobileScreenButton, impact: "No call centre, no wrong category" },
  { time: "08:05", t: "Zone match + AI pick", d: "Site pin falls inside EXL's polygon zone. Smart Assign picks a valid L3 HVAC technician 2.8 km away.", icon: FaWandMagicSparkles, impact: "Certified, nearest, fair workload" },
  { time: "08:38", t: "Offline basement fix", d: "Geofence check-in. Works with no signal in the plant room, uses a pump from van stock, collects the signature.", icon: FaWifi, impact: "No signal, no delay" },
  { time: "09:45", t: "Report, AMC, 5★", d: "PDF report emailed, AMC covers the visit, 4-hour SLA met in 1 h 43 m, customer rates 5 stars.", icon: FaStar, impact: "Full audit trail, happy client" },
];
const RESULTS = [
  { big: "3 min", small: "request to dispatch" },
  { big: "1 h 43 m", small: "against a 4-hour SLA" },
  { big: "0", small: "paper forms or calls" },
  { big: "5 ★", small: "customer rating" },
];

const NOTES = `[Timing: about 50 seconds. The timeline plays on its own; click once for the results.]

Let's make it real. EXL Solutions maintains hospitals for Burjeel Holdings.

At 8:02, a hospital engineer spots a chiller leak, opens the EXL-branded app, picks the site and the chiller, and submits.

At 8:05, the hospital is matched to EXL's zone, and Smart Assign picks a certified HVAC technician under three kilometres away.

At 8:38, the technician checks in. The basement plant room has no signal, but the app keeps working. They fit a pump from their van, and the engineer signs on the phone.

By 9:45, the report is in the hospital's inbox, the contract covers the cost, the 4-hour SLA is met, and the customer gives five stars.

[Click] Three minutes to dispatch. No paper. No phone calls.`;

module.exports = {
  section: SECTION,
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Content (dark)", sectionTitle: SECTION });
    addKicker(slide, C, 3);
    slide.addText("Use case 1 · A hospital chiller, fixed before 10 a.m.", { placeholder: "title" });
    slide.addText("EXL Solutions LLC  ·  multi-site hospital maintenance for Burjeel Holdings  ·  24/7 HVAC & MEP contract", {
      x: 0.7, y: 1.6, w: 11.9, h: 0.3, fontSize: 13, italic: true, color: C.background2, margin: 0, isTextBox: true, objectName: "sub",
    });

    const X0 = 0.7, CW = (11.9 - 3 * 0.25) / 4, LY = 2.35;
    slide.addShape(pres.shapes.RECTANGLE, { x: X0 + 0.3, y: LY + 0.27, w: 11.9 - 0.6, h: 0.06, fill: { color: C.accent4 }, line: { type: "none" }, objectName: "line" });
    for (const [i, s] of STEPS.entries()) {
      const n = i + 1, x = X0 + i * (CW + 0.25);
      slide.addText(s.time, { shape: pres.shapes.ROUNDED_RECTANGLE, x: x + 0.1, y: LY, w: 1.15, h: 0.6, rectRadius: 0.3, fill: { color: C.accent4 }, line: { color: "FFFFFF", width: 1.5 }, fontSize: 18, bold: true, color: C.background1, align: "center", valign: "middle", margin: 0, objectName: `time${n}` });
      slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y: LY + 0.85, w: CW, h: 2.75, rectRadius: 0.12, fill: { color: C.text2 }, line: { color: THEME.colors.accent4, width: 1 }, objectName: `card${n}` });
      slide.addImage({ data: await assets.icon(s.icon, THEME.colors.accent4), x: x + 0.2, y: LY + 1.05, w: 0.38, h: 0.38, objectName: `icon${n}`, altText: s.t });
      slide.addText([
        { text: s.t, options: { fontSize: 16, bold: true, color: C.background1, breakLine: true } },
        { text: s.d, options: { fontSize: 12, color: C.background2 } },
      ], { x: x + 0.2, y: LY + 1.55, w: CW - 0.35, h: 1.55, valign: "top", margin: 0, paraSpaceAfter: 4, isTextBox: true, objectName: `text${n}` });
      slide.addText(s.impact, { x: x + 0.2, y: LY + 3.1, w: CW - 0.35, h: 0.38, fontSize: 11, bold: true, color: C.accent2, valign: "middle", margin: 0, isTextBox: true, objectName: `imp${n}` });
    }

    // Results strip.
    const RY = 6.15;
    RESULTS.forEach((r, i) => {
      const n = i + 1, x = X0 + i * (CW + 0.25);
      slide.addText([
        { text: r.big + "  ", options: { fontSize: 22, bold: true, color: C.accent1 } },
        { text: r.small, options: { fontSize: 12, color: C.background1 } },
      ], { shape: pres.shapes.ROUNDED_RECTANGLE, x, y: RY, w: CW, h: 0.62, rectRadius: 0.1, fill: { color: C.accent1, transparency: 86 }, line: { color: THEME.colors.accent1, width: 1 }, align: "center", valign: "middle", margin: 0, objectName: `res${n}` });
    });
    exampleTag(slide, C, { x: 11.2, y: 6.83, name: "ex", text: "Example scenario" });

    slide.addNotes(NOTES);
    const steps = [
      { items: [{ name: "sub", effect: "fade", dur: 400 }, { name: "line", effect: "wipeLeft", dur: 1200 }] },
      ...STEPS.map((_, i) => ({ gap: 250, items: [{ name: `time${i + 1}`, effect: "zoom", dur: 350 }, ...[`card${i + 1}`, `icon${i + 1}`, `text${i + 1}`].map((name) => ({ name, effect: "descend", dur: 450, delay: 150 })), { name: `imp${i + 1}`, effect: "fade", dur: 350, delay: 550 }] })),
      { trigger: "click" },
      { items: [...RESULTS.map((_, i) => ({ name: `res${i + 1}`, effect: "zoom", dur: 400, delay: i * 150 })), { name: "ex", effect: "fade", dur: 300, delay: 600 }] },
    ];
    return { transition: "push", steps };
  },
};
