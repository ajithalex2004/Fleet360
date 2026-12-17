// Slide 9 - Step 5 SLA, contracts and billing.
// Facts: dynamic-sla.ts (3 milestones Response / On-site / Resolution, business hours + holiday calendars,
// pause/resume, 4-layer target resolver), sla-pause route, entitlements.ts (AMC & warranty resolver),
// cost-ledger.ts + integrations/finance-ar (5% VAT invoice), Peppol PINT-AE (UAE e-invoicing) per finance module.
const { FaBell, FaLocationDot, FaCircleCheck, FaPause, FaFileContract, FaShieldHalved, FaReceipt } = require("react-icons/fa6");
const { addKicker } = require("../lib/theme");
const { exampleTag } = require("../lib/ui");

const SECTION = "Act II — Core Workflows";
const MILESTONES = [
  { t: "1 · Response", d: "Target 15 min · met in 6 min", note: "Operations acknowledges the request", icon: FaBell },
  { t: "2 · On site", d: "Target 2 h · met in 1 h 10 m", note: "Stamped by the 250 m geofence check-in", icon: FaLocationDot },
  { t: "3 · Resolution", d: "Target 4 h · met in 1 h 43 m", note: "Closed when the customer signs", icon: FaCircleCheck },
];
const ENT = [
  { t: "AMC covered", d: "Visit quota and included labour / parts checked", icon: FaFileContract, color: "accent2" },
  { t: "Under warranty", d: "Asset serial matched; OEM claim flagged", icon: FaShieldHalved, color: "accent3" },
  { t: "Chargeable", d: "Rate card + parts mark-up applied", icon: FaReceipt, color: "accent4" },
];
const LINES = [
  ["Labour · 2.5 h × AED 120", "AED 300.00"],
  ["Van-stock part · condensate pump", "AED 420.00"],
  ["Subtotal", "AED 720.00"],
  ["UAE VAT 5%", "AED 36.00"],
];

const NOTES = `[Timing: about 45 seconds. Click once for the billing side.]

Stage five: close the job and get paid.

Every job runs on a three-step SLA clock: response, arrival, which the GPS check-in stamps, and resolution. It knows business hours and UAE holidays, and the dispatcher can pause it with a reason when the customer or a part is the hold-up.

[Click] Billing then decides who pays. Is it covered by the maintenance contract? Under warranty? Or chargeable?

If it's chargeable, labour and van parts go straight onto the bill, the margin is calculated live, and a 5 percent VAT invoice is ready the moment the customer signs, ready for UAE e-invoicing. No disputes, no unbilled work.`;

module.exports = {
  section: SECTION,
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Content (dark)", sectionTitle: SECTION });
    addKicker(slide, C, 2);
    slide.addText("Step 5 · SLA, contracts and billing: nothing leaks", { placeholder: "title" });

    // SLA timeline.
    slide.addText("3-MILESTONE SLA CLOCK  ·  BUSINESS HOURS & UAE HOLIDAYS", { x: 0.7, y: 1.85, w: 8, h: 0.28, fontSize: 11, bold: true, charSpacing: 1, color: C.accent3, margin: 0, isTextBox: true, objectName: "slaLabel" });
    slide.addText([{ text: "⏸ ", options: { bold: true } }, { text: "Pause with a reason", options: { bold: true } }], {
      shape: pres.shapes.ROUNDED_RECTANGLE, x: 10.4, y: 1.8, w: 2.2, h: 0.36, rectRadius: 0.18, fill: { color: C.accent1, transparency: 82 }, line: { color: THEME.colors.accent1, width: 1 }, fontSize: 11, color: C.accent1, align: "center", valign: "middle", margin: 0, objectName: "pause",
    });
    const TX = 0.7, TW = 11.9, BY = 2.45;
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: TX, y: BY, w: TW, h: 0.16, rectRadius: 0.08, fill: { color: THEME.colors.accent6, transparency: 55 }, line: { type: "none" }, objectName: "barBg" });
    const SEG = TW / 3;
    for (const [i, m] of MILESTONES.entries()) {
      const n = i + 1;
      slide.addShape(pres.shapes.RECTANGLE, { x: TX + i * SEG, y: BY, w: SEG, h: 0.16, fill: { color: C.accent2 }, line: { type: "none" }, objectName: `fill${n}` });
      const cx = TX + (i + 1) * SEG - 0.3;
      slide.addShape(pres.shapes.OVAL, { x: cx - 0.3, y: BY - 0.22, w: 0.6, h: 0.6, fill: { color: C.accent2 }, line: { color: "FFFFFF", width: 1.5 }, objectName: `m${n}Dot` });
      slide.addImage({ data: await assets.icon(m.icon, "FFFFFF"), x: cx - 0.15, y: BY - 0.07, w: 0.3, h: 0.3, objectName: `m${n}Icon`, altText: m.t });
      slide.addText([
        { text: m.t, options: { fontSize: 16, bold: true, color: C.background1, breakLine: true } },
        { text: m.d, options: { fontSize: 12, bold: true, color: C.accent2, breakLine: true } },
        { text: m.note, options: { fontSize: 11, color: C.background2 } },
      ], { x: TX + i * SEG + 0.1, y: BY + 0.5, w: SEG - 0.3, h: 0.95, align: "right", valign: "top", margin: 0, isTextBox: true, objectName: `m${n}Text` });
    }
    exampleTag(slide, C, { x: 11.2, y: 3.95, name: "ex1", text: "Example times" });

    // Entitlements (left) and invoice (right).
    const EY = 4.35;
    slide.addText("WHO PAYS? DECIDED AUTOMATICALLY", { x: 0.7, y: EY, w: 6, h: 0.28, fontSize: 11, bold: true, charSpacing: 1, color: C.accent1, margin: 0, isTextBox: true, objectName: "entLabel" });
    for (const [i, e] of ENT.entries()) {
      const n = i + 1, y = EY + 0.4 + i * 0.68;
      slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 0.7, y, w: 6.2, h: 0.58, rectRadius: 0.1, fill: { color: C.text2 }, line: { color: THEME.colors[e.color], width: 1 }, objectName: `e${n}` });
      slide.addImage({ data: await assets.icon(e.icon, THEME.colors[e.color]), x: 0.88, y: y + 0.14, w: 0.3, h: 0.3, objectName: `e${n}Icon`, altText: e.t });
      slide.addText([
        { text: e.t + "   ", options: { fontSize: 14, bold: true, color: C[e.color] } },
        { text: e.d, options: { fontSize: 12, color: C.background1 } },
      ], { x: 1.35, y, w: 5.45, h: 0.58, valign: "middle", margin: 0, isTextBox: true, objectName: `e${n}Text` });
    }

    const IX = 7.3, IW = 5.3;
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: IX, y: EY, w: IW, h: 2.4, rectRadius: 0.12, fill: { color: "FFFFFF" }, line: { type: "none" }, shadow: { type: "outer", color: "000000", blur: 12, offset: 4, angle: 90, opacity: 0.4 }, objectName: "inv" });
    slide.addText([
      { text: "JOB COST LEDGER → DRAFT INVOICE", options: { fontSize: 10, bold: true, charSpacing: 1, color: "64748B" } },
    ], { x: IX + 0.25, y: EY + 0.12, w: IW - 0.5, h: 0.28, valign: "middle", margin: 0, isTextBox: true, objectName: "invHead" });
    LINES.forEach(([l, v], i) => {
      slide.addText([{ text: l, options: { color: "0A1326" } }], { x: IX + 0.25, y: EY + 0.45 + i * 0.32, w: IW - 2, h: 0.3, fontSize: 12, bold: i === 2, valign: "middle", margin: 0, isTextBox: true, objectName: `l${i + 1}` });
      slide.addText(v, { x: IX + IW - 1.75, y: EY + 0.45 + i * 0.32, w: 1.5, h: 0.3, fontSize: 12, bold: i === 2, color: "0A1326", align: "right", valign: "middle", margin: 0, isTextBox: true, objectName: `v${i + 1}` });
    });
    slide.addText([
      { text: "Total  AED 756.00", options: { fontSize: 16, bold: true, color: "FFFFFF" } },
      { text: "   Peppol PINT-AE ready", options: { fontSize: 11, color: "FFFFFF" } },
    ], { shape: pres.shapes.ROUNDED_RECTANGLE, x: IX + 0.2, y: EY + 1.82, w: IW - 0.4, h: 0.45, rectRadius: 0.08, fill: { color: C.accent2 }, line: { type: "none" }, align: "center", valign: "middle", margin: 0, objectName: "total" });
    exampleTag(slide, C, { x: IX + IW - 1.4, y: EY + 2.45, name: "ex2", text: "Example invoice" });

    slide.addNotes(NOTES);
    const steps = [
      { items: [{ name: "slaLabel", effect: "fade", dur: 300 }, { name: "barBg", effect: "fade", dur: 300 }] },
      ...MILESTONES.map((_, i) => ({ items: [{ name: `fill${i + 1}`, effect: "wipeLeft", dur: 600 }, { name: `m${i + 1}Dot`, effect: "zoom", dur: 300, delay: 500 }, { name: `m${i + 1}Icon`, effect: "zoom", dur: 300, delay: 500 }, { name: `m${i + 1}Text`, effect: "fade", dur: 400, delay: 550 }] })),
      { items: [{ name: "pause", effect: "zoom", dur: 400 }, { name: "ex1", effect: "fade", dur: 300 }] },
      { trigger: "click" },
      { items: [{ name: "entLabel", effect: "fade", dur: 300 }] },
      ...ENT.map((_, i) => ({ gap: -200, items: [`e${i + 1}`, `e${i + 1}Icon`, `e${i + 1}Text`].map((name) => ({ name, effect: "floatIn", dur: 400 })) })),
      { items: [{ name: "inv", effect: "fade", dur: 400 }, { name: "invHead", effect: "fade", dur: 400 }, ...LINES.flatMap((_, i) => [`l${i + 1}`, `v${i + 1}`].map((name) => ({ name, effect: "fade", dur: 300, delay: 250 + i * 220 })))] },
      { items: [{ name: "total", effect: "zoom", dur: 500 }, { name: "ex2", effect: "fade", dur: 300, delay: 300 }] },
    ];
    return { transition: "fade", steps };
  },
};
