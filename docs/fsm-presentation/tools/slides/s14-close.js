// Slide 14 - Close: four recap tiles (one per act) and Q&A / live demo.
const { FaLightbulb, FaDiagramProject, FaHospital, FaWandMagicSparkles } = require("react-icons/fa6");

const SECTION = "Act IV — Advanced Insights";
const RECAP = [
  { t: "Concept", d: "Field service on the fleet core: one data, three apps", icon: FaLightbulb, color: "accent2" },
  { t: "Workflows", d: "Intake → assign → route → execute → bill, AI at each step", icon: FaDiagramProject, color: "accent3" },
  { t: "Use cases", d: "Hospital fix in 1 h 43 m; breakdowns rescued, then prevented", icon: FaHospital, color: "accent4" },
  { t: "Insights", d: "Six governed agents; live FTFR, SLA, CSAT and margin", icon: FaWandMagicSparkles, color: "accent5" },
];

const NOTES = `[Timing: about 30 seconds.]

To wrap up.

The concept: field service on the fleet platform, one set of data for three apps. The workflow: request to invoice, with AI at every step. The results: a hospital chiller fixed in under two hours, and breakdowns rescued, then prevented. And the insights: six governed AI agents and live numbers for fix rate, SLAs, satisfaction and margin.

That's Fleet360 Field Service Management. Thank you. Happy to take questions, or we can go straight into a live demo.`;

module.exports = {
  section: SECTION,
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Title (dark)", sectionTitle: SECTION });
    const logo = await assets.brandLogo();
    slide.addImage({ data: logo.data, x: 0.7, y: 0.85, w: 1.55 * logo.ratio, h: 1.55, objectName: "logo", altText: "Fleet360 logo" });
    slide.addText([
      { text: "Field service that", options: { breakLine: true } },
      { text: "runs itself", options: { color: C.accent1 } },
    ], { placeholder: "title", align: "left" });
    slide.addText("Fleet core · Technician App · Customer Portal · governed AI", { placeholder: "body", objectName: "subtitle" });
    slide.addText("THANK YOU  ·  Q&A  ·  LIVE DEMO", {
      shape: pres.shapes.ROUNDED_RECTANGLE, x: 0.7, y: 6.0, w: 4.6, h: 0.6, rectRadius: 0.3, fill: { color: C.accent1 }, line: { type: "none" },
      fontSize: 16, bold: true, charSpacing: 2, color: C.text1, align: "center", valign: "middle", margin: 0, objectName: "qa",
    });

    const X = 7.0, W = 5.6, H = 1.2;
    for (const [i, r] of RECAP.entries()) {
      const n = i + 1, y = 1.25 + i * (H + 0.25);
      slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: X, y, w: W, h: H, rectRadius: 0.14, fill: { color: C.text2 }, line: { color: THEME.colors[r.color], width: 1.25 }, objectName: `r${n}` });
      slide.addShape(pres.shapes.OVAL, { x: X + 0.25, y: y + 0.27, w: 0.66, h: 0.66, fill: { color: C[r.color] }, line: { type: "none" }, objectName: `r${n}Dot` });
      slide.addImage({ data: await assets.icon(r.icon, "FFFFFF"), x: X + 0.42, y: y + 0.44, w: 0.32, h: 0.32, objectName: `r${n}Icon`, altText: r.t });
      slide.addText([
        { text: `${n} · ${r.t}`, options: { fontSize: 17, bold: true, color: C.background1, breakLine: true } },
        { text: r.d, options: { fontSize: 13, color: C.background2 } },
      ], { x: X + 1.1, y: y + 0.1, w: W - 1.3, h: H - 0.2, valign: "middle", margin: 0, isTextBox: true, objectName: `r${n}Text` });
    }

    slide.addNotes(NOTES);
    const steps = [
      { items: [{ name: "logo", effect: "fade", dur: 500 }, { name: "ph:title", effect: "floatIn", dur: 700, delay: 200 }, { name: "ph:body", effect: "fade", dur: 500, delay: 600 }] },
      ...RECAP.map((_, i) => ({ gap: -200, items: [`r${i + 1}`, `r${i + 1}Dot`, `r${i + 1}Icon`, `r${i + 1}Text`].map((name) => ({ name, effect: "floatIn", dur: 450 })) })),
      { items: [{ name: "qa", effect: "zoom", dur: 500 }] },
    ];
    return { transition: "fade", steps };
  },
};
