// Slide 7 - Step 3 Smart AI Dispatch.
// Facts: scoreTechnicianForAssignment in workforce.ts (skills 35, availability 25, dept & zone 20, distance 20,
// workload +4 / -6 / -15; expired regulated certs ineligible), recommend-technicians route (useAi → Gemini Flash
// via aiGateway, grounded in eligible ranked candidates, deterministic fallback), Gantt "1-Click Smart Schedule".
const { FaCertificate, FaClock, FaMapLocationDot, FaLocationCrosshairs, FaScaleBalanced, FaCalendarCheck } = require("react-icons/fa6");
const { addKicker } = require("../lib/theme");
const { addShot } = require("../lib/shots");
const { exampleTag } = require("../lib/ui");

const SECTION = "Act II — Core Workflows";
const SCORE = [
  { t: "Skills & certs", pts: 35, color: "accent5" },
  { t: "Availability", pts: 25, color: "accent3" },
  { t: "Dept & zone", pts: 20, color: "accent2" },
  { t: "Distance", pts: 20, color: "accent4" },
];
const FACTORS = [
  { t: "Skills read from the request; expired regulated certs never eligible", icon: FaCertificate, color: "accent5" },
  { t: "On shift and free now — leave and blocked time respected", icon: FaClock, color: "accent3" },
  { t: "Site pin inside the technician's circle or polygon zone", icon: FaMapLocationDot, color: "accent2" },
  { t: "Kilometres from live GPS (or home base) to the site", icon: FaLocationCrosshairs, color: "accent4" },
  { t: "Workload: +4 light day, −6 busy, −15 at the daily cap", icon: FaScaleBalanced, color: "accent6" },
];
const TECHS = [
  { name: "Technician A", note: "HVAC L3 valid · 2.8 km · 2 / 8 jobs today", score: 96, best: true },
  { name: "Technician B", note: "HVAC L2 valid · 14 km · 6 / 8 jobs today", score: 68 },
  { name: "Technician C", note: "Electrical only · 4 km · free", score: 45 },
];

const NOTES = `[Timing: about 50 seconds. Click once to run the ranking.]

Stage three: picking the technician, where AI helps most.

Every technician is scored out of a hundred in milliseconds. Thirty-five points for the right skills and a valid certificate. Twenty-five for being free. Twenty for covering the zone. Twenty for being close. Busy technicians lose points, so work is shared fairly.

[Click] For a hospital chiller job, Technician A is certified, nearby and has a light day, so they win.

Click "Ask Gemini", and the Smart Assign copilot explains the choice in plain English and adds a tip, like which tools to bring. It only picks from eligible technicians.

One more click books the winner into their earliest free slot on the Gantt board.`;

module.exports = {
  section: SECTION,
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Content (dark)", sectionTitle: SECTION });
    addKicker(slide, C, 2);
    slide.addText("Step 3 · Smart AI dispatch: scored, explained, booked", { placeholder: "title" });

    // Left: 100-point bar + factor rows.
    const LX = 0.7, LW = 5.75;
    slide.addText("EVERY TECHNICIAN SCORED OUT OF 100", { x: LX, y: 1.85, w: LW, h: 0.26, fontSize: 11, bold: true, charSpacing: 1, color: C.accent5, margin: 0, isTextBox: true, objectName: "scoreLabel" });
    let sx = LX;
    SCORE.forEach((s, i) => {
      const w = (LW * s.pts) / 100;
      slide.addText([
        { text: String(s.pts), options: { fontSize: 18, bold: true, color: "FFFFFF", breakLine: true } },
        { text: s.t, options: { fontSize: 11, color: "FFFFFF" } },
      ], { shape: pres.shapes.RECTANGLE, x: sx, y: 2.2, w: w - 0.03, h: 0.8, fill: { color: C[s.color] }, line: { type: "none" }, align: "center", valign: "middle", margin: 0, objectName: `seg${i + 1}` });
      sx += w;
    });
    for (const [i, f] of FACTORS.entries()) {
      const n = i + 1, y = 3.2 + i * 0.5;
      slide.addShape(pres.shapes.OVAL, { x: LX, y: y + 0.04, w: 0.36, h: 0.36, fill: { color: C[f.color] }, line: { type: "none" }, objectName: `f${n}Dot` });
      slide.addImage({ data: await assets.icon(f.icon, "FFFFFF"), x: LX + 0.08, y: y + 0.12, w: 0.2, h: 0.2, objectName: `f${n}Icon`, altText: "factor" });
      slide.addText(f.t, { x: LX + 0.5, y, w: LW - 0.5, h: 0.44, fontSize: 12, color: C.background1, valign: "middle", margin: 0, isTextBox: true, objectName: `f${n}` });
    }
    // Smart schedule card.
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: LX, y: 5.85, w: LW, h: 0.9, rectRadius: 0.12, fill: { color: C.accent1, transparency: 85 }, line: { color: THEME.colors.accent1, width: 1 }, objectName: "sched" });
    slide.addImage({ data: await assets.icon(FaCalendarCheck, THEME.colors.accent1), x: LX + 0.2, y: 6.1, w: 0.4, h: 0.4, objectName: "schedIcon", altText: "schedule" });
    slide.addText([
      { text: "1-Click Smart Schedule  ", options: { fontSize: 14, bold: true, color: C.accent1, breakLine: true } },
      { text: "Books the #1 technician into their earliest conflict-free slot on the Gantt board", options: { fontSize: 12, color: C.background1 } },
    ], { x: LX + 0.75, y: 5.88, w: LW - 0.9, h: 0.84, valign: "middle", margin: 0, isTextBox: true, objectName: "schedText" });

    // Right: real dispatch board + example ranking.
    const RX = 6.85, RW = 5.75;
    slide.addText("REAL SCREENS  ·  RANKED DISPATCH FORM  ·  GANTT BOARD", { x: RX, y: 1.85, w: RW, h: 0.26, fontSize: 10, bold: true, charSpacing: 1, color: C.accent3, margin: 0, isTextBox: true, objectName: "shotLabel" });
    addShot(slide, pres, THEME, { file: "dispatch-modal.png", x: RX + 0.04, y: 2.2, h: 1.85, name: "shot", alt: "Schedule & Dispatch form with lead technician ranked best-fit: 70% match, available, 1 of 8 jobs" });
    addShot(slide, pres, THEME, { file: "dispatch-gantt.png", x: RX + 2.6, y: 2.2, w: RW - 2.64, name: "gantt", alt: "Resource Gantt schedule with each technician's jobs today" });
    slide.addText("Live ranking inside the dispatch form; the Gantt shows each technician's jobs against their daily cap.", { x: RX + 2.6, y: 3.18, w: RW - 2.6, h: 0.85, fontSize: 11, italic: true, color: C.background2, valign: "top", margin: 0, isTextBox: true, objectName: "shotNote" });

    const PY = 4.25;
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: RX, y: PY, w: RW, h: 2.5, rectRadius: 0.12, fill: { color: C.text2, transparency: 20 }, line: { type: "none" }, objectName: "panel" });
    slide.addText([
      { text: "NEW JOB  ", options: { fontSize: 10, bold: true, color: C.accent4, charSpacing: 1 } },
      { text: "Chiller leak · hospital · HVAC · 4 h SLA", options: { fontSize: 12, bold: true, color: C.background1 } },
    ], { x: RX + 0.2, y: PY + 0.1, w: RW - 1.6, h: 0.32, valign: "middle", margin: 0, isTextBox: true, objectName: "job" });
    exampleTag(slide, C, { x: RX + RW - 1.55, y: PY + 0.15, w: 1.35, name: "exCap", text: "Example ranking" });
    TECHS.forEach((t, i) => {
      const n = i + 1, y = PY + 0.47 + i * 0.49;
      if (t.best) slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: RX + 0.1, y: y - 0.05, w: RW - 0.2, h: 0.5, rectRadius: 0.08, fill: { color: C.accent1, transparency: 80 }, line: { color: THEME.colors.accent1, width: 1.5 }, objectName: "bestHl" });
      slide.addText([
        { text: t.name, options: { fontSize: 12, bold: true, color: C.background1, breakLine: true } },
        { text: t.note, options: { fontSize: 10, color: C.background2 } },
      ], { x: RX + 0.22, y, w: 2.6, h: 0.42, valign: "middle", margin: 0, isTextBox: true, objectName: `tech${n}` });
      slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: RX + 2.9, y: y + 0.13, w: 2.05, h: 0.16, rectRadius: 0.08, fill: { color: THEME.colors.accent6, transparency: 60 }, line: { type: "none" }, objectName: `track${n}` });
      slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: RX + 2.9, y: y + 0.13, w: (2.05 * t.score) / 100, h: 0.16, rectRadius: 0.08, fill: { color: t.best ? C.accent1 : C.accent3 }, line: { type: "none" }, objectName: `bar${n}` });
      slide.addText(String(t.score), { x: RX + 5.05, y, w: 0.5, h: 0.42, fontSize: 14, bold: true, color: t.best ? C.accent1 : C.background1, valign: "middle", margin: 0, isTextBox: true, objectName: `score${n}` });
    });
    slide.addText([
      { text: "✦ Ask Gemini: ", options: { fontSize: 10.5, bold: true, color: C.accent5 } },
      { text: "“Valid L3 HVAC cert, 2.8 km away, light day. Tip: bring R-410A gauges.”", options: { fontSize: 10.5, italic: true, color: C.background1 } },
    ], {
      shape: pres.shapes.ROUNDED_RECTANGLE, x: RX + 0.15, y: PY + 1.96, w: RW - 0.3, h: 0.46, rectRadius: 0.1, fill: { color: C.text1 }, line: { color: THEME.colors.accent5, width: 1 },
      valign: "middle", margin: [0, 8, 0, 8], objectName: "gemini",
    });

    slide.addNotes(NOTES);
    const steps = [
      { items: [{ name: "scoreLabel", effect: "fade", dur: 300 }, ...SCORE.map((_, i) => ({ name: `seg${i + 1}`, effect: "wipeLeft", dur: 350, delay: 150 + i * 280 }))] },
      ...FACTORS.map((_, i) => ({ gap: -200, items: [`f${i + 1}Dot`, `f${i + 1}Icon`, `f${i + 1}`].map((name) => ({ name, effect: "floatIn", dur: 350 })) })),
      { items: [{ name: "shotLabel", effect: "fade", dur: 300 }, { name: "shotFrame", effect: "fade", dur: 450 }, { name: "shot", effect: "fade", dur: 450 }, { name: "ganttFrame", effect: "fade", dur: 450, delay: 150 }, { name: "gantt", effect: "fade", dur: 450, delay: 150 }, { name: "shotNote", effect: "fade", dur: 400, delay: 250 }, { name: "panel", effect: "fade", dur: 400, delay: 200 }, { name: "job", effect: "fade", dur: 400, delay: 300 }, { name: "exCap", effect: "fade", dur: 300, delay: 300 }, ...TECHS.flatMap((_, i) => [`tech${i + 1}`, `track${i + 1}`].map((name) => ({ name, effect: "fade", dur: 300, delay: 400 + i * 100 })))] },
      { trigger: "click" },
      {
        items: [
          ...TECHS.flatMap((_, i) => [{ name: `bar${i + 1}`, effect: "wipeLeft", dur: 700, delay: i * 150 }, { name: `score${i + 1}`, effect: "zoom", dur: 250, delay: 650 + i * 150 }]),
          { name: "bestHl", effect: "fade", dur: 400, delay: 1200 },
          { name: "gemini", effect: "floatIn", dur: 500, delay: 1500 },
        ],
      },
      { items: [{ name: "sched", effect: "wipeLeft", dur: 500 }, { name: "schedIcon", effect: "zoom", dur: 400, delay: 300 }, { name: "schedText", effect: "fade", dur: 400, delay: 300 }] },
    ];
    return { transition: "fade", steps };
  },
};
