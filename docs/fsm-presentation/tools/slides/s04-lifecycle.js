// Slide 4 - The job lifecycle at a glance: six stages, with the AI agent / engine that helps at each.
const { FaInbox, FaUserCheck, FaRoute, FaScrewdriverWrench, FaFileInvoiceDollar, FaChartLine, FaWandMagicSparkles } = require("react-icons/fa6");
const { addKicker } = require("../lib/theme");

const SECTION = "Act II — Core Workflows";
const STAGES = [
  { t: "Intake", d: "Portal, WhatsApp, email, IoT alarm", ai: "WhatsApp AI Agent + AI triage", icon: FaInbox },
  { t: "Assign", d: "Best technician, earliest slot", ai: "Smart Assign Copilot", icon: FaUserCheck },
  { t: "Route", d: "Every van's day in the best order", ai: "VRPTW route optimiser", icon: FaRoute },
  { t: "Execute", d: "Check-in, checklists, parts, sign-off", ai: "Offline sync + geofence", icon: FaScrewdriverWrench },
  { t: "Close & bill", d: "SLA met, contract checked, invoiced", ai: "Entitlement & SLA engines", icon: FaFileInvoiceDollar },
  { t: "Learn", d: "KPIs, CSAT, margins by zone and team", ai: "Executive analytics", icon: FaChartLine },
];

const NOTES = `[Timing: about 25 seconds. The track builds on its own.]

Here is how a job flows, in six stages.

A request comes in. It's assigned. The route is planned. The work is done. The job is closed and billed. And the data feeds the dashboards.

Notice the purple badges: at every stage, an AI agent or smart engine does part of the work. The next five slides take these one at a time.`;

module.exports = {
  section: SECTION,
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Content (dark)", sectionTitle: SECTION });
    addKicker(slide, C, 2);
    slide.addText("One job, six stages, AI at every step", { placeholder: "title" });

    const N = STAGES.length, X0 = 0.7, TW = 11.9, SW = TW / N, CY = 2.85, D = 1.0;
    // Track line behind the circles.
    slide.addShape(pres.shapes.RECTANGLE, { x: X0 + SW / 2, y: CY + D / 2 - 0.04, w: TW - SW, h: 0.08, fill: { color: C.accent3 }, line: { type: "none" }, objectName: "track" });

    for (const [i, s] of STAGES.entries()) {
      const n = i + 1, cx = X0 + SW * i + SW / 2;
      slide.addShape(pres.shapes.OVAL, { x: cx - D / 2, y: CY, w: D, h: D, fill: { color: C.text2 }, line: { color: THEME.colors.accent3, width: 2.5 }, objectName: `c${n}` });
      slide.addImage({ data: await assets.icon(s.icon, "FFFFFF"), x: cx - 0.22, y: CY + 0.28, w: 0.44, h: 0.44, objectName: `i${n}`, altText: s.t });
      slide.addText(String(n), { shape: pres.shapes.OVAL, x: cx + 0.22, y: CY - 0.12, w: 0.36, h: 0.36, fill: { color: C.accent3 }, line: { type: "none" }, fontSize: 12, bold: true, color: C.background1, align: "center", valign: "middle", margin: 0, objectName: `n${n}` });
      slide.addText([
        { text: s.t, options: { fontSize: 18, bold: true, color: C.background1, breakLine: true } },
        { text: s.d, options: { fontSize: 12, color: C.background2 } },
      ], { x: cx - SW / 2 + 0.08, y: CY + D + 0.2, w: SW - 0.16, h: 1.05, align: "center", valign: "top", margin: 0, isTextBox: true, objectName: `t${n}` });
      // AI badge.
      slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: cx - SW / 2 + 0.12, y: 5.35, w: SW - 0.24, h: 0.95, rectRadius: 0.12, fill: { color: C.accent5, transparency: 78 }, line: { color: THEME.colors.accent5, width: 1 }, objectName: `ab${n}` });
      slide.addImage({ data: await assets.icon(FaWandMagicSparkles, THEME.colors.accent5), x: cx - 0.13, y: 5.45, w: 0.26, h: 0.26, objectName: `ai${n}`, altText: "AI" });
      slide.addText(s.ai, { x: cx - SW / 2 + 0.18, y: 5.75, w: SW - 0.36, h: 0.5, fontSize: 11, bold: true, color: C.background1, align: "center", valign: "middle", margin: 0, isTextBox: true, objectName: `at${n}` });
    }
    slide.addText("Each stage is one of the next five slides", { x: 0.7, y: 1.85, w: 11.9, h: 0.35, fontSize: 14, italic: true, color: C.background2, margin: 0, isTextBox: true, objectName: "lead" });

    slide.addNotes(NOTES);
    const steps = [
      { items: [{ name: "lead", effect: "fade", dur: 400 }, { name: "track", effect: "wipeLeft", dur: 1600, delay: 200 }] },
    ];
    // Circles pop in along the track (overlapping the wipe), then their labels.
    STAGES.forEach((_, i) => {
      const n = i + 1;
      steps.push({ gap: -420, items: [{ name: `c${n}`, effect: "zoom", dur: 350 }, { name: `i${n}`, effect: "zoom", dur: 350 }, { name: `n${n}`, effect: "zoom", dur: 300, delay: 150 }, { name: `t${n}`, effect: "fade", dur: 400, delay: 150 }] });
    });
    steps.push({ items: STAGES.flatMap((_, i) => [`ab${i + 1}`, `ai${i + 1}`, `at${i + 1}`].map((name) => ({ name, effect: "descend", dur: 400, delay: i * 120 }))) });
    return { transition: "push", steps };
  },
};
