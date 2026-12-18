// Slide 13 - Executive insights. KPI tiles (example values), real Executive Dashboard + CSAT Analytics screens.
// Facts: executive-analytics.ts (FTFR %, 3-milestone SLA compliance, MTTR excl. pauses, NPS, deltas vs previous period,
// breakdown by zone / team / customer / contract), reports/export (CSV / PDF), csat-analytics-engine.ts (CSAT, NPS, FCR),
// cost-ledger.ts (job-level margin).
const { FaWrench, FaStopwatch, FaGaugeHigh, FaFaceSmile, FaLayerGroup, FaSackDollar, FaFileExport } = require("react-icons/fa6");
const { addKicker } = require("../lib/theme");
const { addShot } = require("../lib/shots");
const { exampleTag } = require("../lib/ui");

const SECTION = "Act IV — Advanced Insights";
const KPIS = [
  { big: "88%", t: "First-time fix rate", d: "Right skills + right parts", icon: FaWrench, color: "accent2" },
  { big: "96%", t: "SLA compliance", d: "All 3 milestones, pauses fair", icon: FaStopwatch, color: "accent3" },
  { big: "1.9 h", t: "Mean time to resolve", d: "AI assign + route planning", icon: FaGaugeHigh, color: "accent4" },
  { big: "4.8 / 5", t: "CSAT · plus NPS", d: "Asked after every report", icon: FaFaceSmile, color: "accent1" },
];
const MORE = [
  { t: "Slice by zone, team, customer, service type or contract", icon: FaLayerGroup },
  { t: "Job-level margin from labour and van-stock parts", icon: FaSackDollar },
  { t: "One-click CSV and PDF executive reports", icon: FaFileExport },
];

const NOTES = `[Timing: about 40 seconds. Builds on its own.]

Finally, what does management get?

Every check-in, part and signature becomes a live number on the Executive Dashboard. Four matter most: first-time fix rate, SLA compliance across all three milestones, mean time to resolve, and customer satisfaction with a Net Promoter Score.

Each one can be sliced by zone, team, customer or contract and compared with last period, so you see straight away where help is needed. Finance sees the real margin on every job, and any view exports to CSV or PDF in one click.

[The tile numbers are illustrative targets. The screen on the right is the live demo tenant, which has only a handful of jobs so far.]`;

module.exports = {
  section: SECTION,
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Content (dark)", sectionTitle: SECTION });
    addKicker(slide, C, 4);
    slide.addText("Executive insights: from dispatch to margin", { placeholder: "title" });

    // KPI tiles (2 x 2).
    const LX = 0.7, TW = 2.3, TH = 1.5;
    for (const [i, k] of KPIS.entries()) {
      const n = i + 1, x = LX + (i % 2) * (TW + 0.2), y = 1.85 + Math.floor(i / 2) * (TH + 0.2);
      slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w: TW, h: TH, rectRadius: 0.12, fill: { color: C.text2 }, line: { color: THEME.colors[k.color], width: 1.25 }, objectName: `k${n}` });
      slide.addImage({ data: await assets.icon(k.icon, THEME.colors[k.color]), x: x + TW - 0.5, y: y + 0.18, w: 0.3, h: 0.3, objectName: `k${n}Icon`, altText: k.t });
      slide.addText([
        { text: k.big, options: { fontSize: 30, bold: true, color: C[k.color], breakLine: true } },
        { text: k.t, options: { fontSize: 13, bold: true, color: C.background1, breakLine: true } },
        { text: k.d, options: { fontSize: 11, color: C.background2 } },
      ], { x: x + 0.18, y: y + 0.1, w: TW - 0.3, h: TH - 0.2, valign: "middle", margin: 0, isTextBox: true, objectName: `k${n}Text` });
    }
    exampleTag(slide, C, { x: LX + 2 * TW + 0.2 - 1.4, y: 5.1, name: "ex", text: "Illustrative targets" });

    for (const [i, m] of MORE.entries()) {
      const n = i + 1, y = 5.45 + i * 0.44;
      slide.addImage({ data: await assets.icon(m.icon, THEME.colors.accent1), x: LX, y: y + 0.07, w: 0.26, h: 0.26, objectName: `m${n}Icon`, altText: "insight" });
      slide.addText(m.t, { x: LX + 0.4, y, w: 4.5, h: 0.4, fontSize: 12, color: C.background1, valign: "middle", margin: 0, isTextBox: true, objectName: `m${n}` });
    }

    // Right: real screens.
    const RX = 5.75, RW = 6.85;
    slide.addText("REAL SCREENS  ·  EXECUTIVE DASHBOARD  ·  CSAT ANALYTICS", { x: RX, y: 1.85, w: RW, h: 0.26, fontSize: 10, bold: true, charSpacing: 1, color: C.accent5, margin: 0, isTextBox: true, objectName: "shotLabel" });
    addShot(slide, pres, THEME, { file: "exec-dashboard.png", x: RX + 0.04, y: 2.22, w: RW - 0.08, name: "dash", alt: "FSM Executive Dashboard", ratio: 1.9 });
    addShot(slide, pres, THEME, { file: "csat.png", x: RX + RW - 3.3, y: 4.55, w: 3.2, name: "csat", alt: "CSAT Analytics", ratio: 1.6 });

    slide.addNotes(NOTES);
    const steps = [
      ...KPIS.map((_, i) => ({ gap: -250, items: [`k${i + 1}`, `k${i + 1}Icon`, `k${i + 1}Text`].map((name) => ({ name, effect: "zoom", dur: 450 })) })),
      { items: [{ name: "ex", effect: "fade", dur: 300 }, { name: "shotLabel", effect: "fade", dur: 300 }, { name: "dashFrame", effect: "fade", dur: 600 }, { name: "dash", effect: "fade", dur: 600 }] },
      { items: [{ name: "csatFrame", effect: "floatIn", dur: 500 }, { name: "csat", effect: "floatIn", dur: 500 }] },
      ...MORE.map((_, i) => ({ gap: -200, items: [{ name: `m${i + 1}Icon`, effect: "zoom", dur: 300 }, { name: `m${i + 1}`, effect: "fade", dur: 350 }] })),
    ];
    return { transition: "fade", steps };
  },
};
