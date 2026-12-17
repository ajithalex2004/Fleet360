// Slide 6 - Step 2 Workforce: zones, skills, teams, roles.
// Facts: workforce.ts COMMON_FSM_SKILLS (12 trades, 6 regulated), cert status EXPIRED/EXPIRING_SOON,
// FSM_ROLE_META (6 roles), territory-map.ts + PR #411 (Territory renamed Zone; Circle & Polygon on Google Maps).
const { FaDrawPolygon, FaRegCircle, FaCertificate, FaUsersGear, FaUserShield, FaBan } = require("react-icons/fa6");
const { addKicker, ALERT } = require("../lib/theme");
const { addShot } = require("../lib/shots");
const { iconDot, chip } = require("../lib/ui");

const SECTION = "Act II — Core Workflows";
const CARDS = [
  { t: "Service zones on Google Maps", d: "Draw a circle (centre + radius) or a polygon, corner by corner. A site's pin is matched to its zone.", icon: FaDrawPolygon },
  { t: "12 trade skills, levels L1–L4", d: "HVAC, electrical, fire safety, lifts, towing… 6 are regulated: alert 30 days before expiry.", icon: FaCertificate },
  { t: "Teams, shifts and capacity", d: "Named squads with team leads, leave and on-call, daily job caps, cost and bill rates.", icon: FaUsersGear },
  { t: "6 FSM roles", d: "Admin, dispatcher, team lead, technician, commercial manager, viewer — scoped to zones and teams.", icon: FaUserShield },
];

const NOTES = `[Timing: about 40 seconds. Everything builds on its own.]

Stage two is set up before any job arrives: who can do what, and where.

Zones are drawn right on Google Maps, as a circle or a polygon. Each request is matched to its zone automatically.

Each technician has trade skills at levels one to four. Six trades are regulated: an expiring certificate raises an alert, and an expired one means that technician is never sent to that kind of job.

Add teams, shifts, leave and a daily job cap, and six roles, each limited to their own zones and teams.`;

module.exports = {
  section: SECTION,
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Content (dark)", sectionTitle: SECTION });
    addKicker(slide, C, 2);
    slide.addText("Step 2 · Workforce: zones, skills and teams", { placeholder: "title" });

    // Left: real screen.
    slide.addText("REAL SCREEN  ·  TECHNICIANS, TEAMS & ZONES", { x: 0.7, y: 1.85, w: 6, h: 0.26, fontSize: 10, bold: true, charSpacing: 1, color: C.accent3, margin: 0, isTextBox: true, objectName: "shotLabel" });
    addShot(slide, pres, THEME, { file: "zones-map.png", x: 0.74, y: 2.22, w: 6.1, name: "shot", alt: "Service zones plotted on Google Maps", ratio: 1.45 });

    // Mode chips + blocked badge under the screenshot.
    slide.addImage({ data: await assets.icon(FaRegCircle, THEME.colors.accent2), x: 0.75, y: 6.5, w: 0.26, h: 0.26, objectName: "m1i", altText: "circle zone" });
    slide.addText("Circle zone", { x: 1.08, y: 6.48, w: 1.4, h: 0.3, fontSize: 12, bold: true, color: C.background1, valign: "middle", margin: 0, isTextBox: true, objectName: "m1t" });
    slide.addImage({ data: await assets.icon(FaDrawPolygon, THEME.colors.accent2), x: 2.45, y: 6.5, w: 0.26, h: 0.26, objectName: "m2i", altText: "polygon zone" });
    slide.addText("Polygon zone", { x: 2.78, y: 6.48, w: 1.5, h: 0.3, fontSize: 12, bold: true, color: C.background1, valign: "middle", margin: 0, isTextBox: true, objectName: "m2t" });
    slide.addImage({ data: await assets.icon(FaBan, ALERT), x: 4.3, y: 6.5, w: 0.26, h: 0.26, objectName: "m3i", altText: "blocked" });
    slide.addText("Expired cert = never dispatched", { x: 4.63, y: 6.48, w: 2.3, h: 0.3, fontSize: 12, bold: true, color: ALERT, valign: "middle", margin: 0, isTextBox: true, objectName: "m3t" });

    // Right: four cards.
    const RX = 7.25, RW = 5.35, CH = 1.06;
    for (const [i, c] of CARDS.entries()) {
      const n = i + 1, y = 1.85 + i * (CH + 0.18);
      slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: RX, y, w: RW, h: CH, rectRadius: 0.12, fill: { color: C.text2 }, line: { color: THEME.colors.accent3, width: 1 }, objectName: `k${n}` });
      await iconDot(slide, pres, C, THEME, assets, { icon: c.icon, x: RX + 0.18, y: y + 0.24, d: 0.56, color: "accent3", name: `k${n}`, alt: c.t });
      slide.addText([
        { text: c.t, options: { fontSize: 15, bold: true, color: C.background1, breakLine: true } },
        { text: c.d, options: { fontSize: 12, color: C.background2 } },
      ], { x: RX + 0.9, y: y + 0.06, w: RW - 1.05, h: CH - 0.12, valign: "middle", margin: 0, isTextBox: true, objectName: `k${n}Text` });
    }

    slide.addNotes(NOTES);
    const steps = [
      { items: [{ name: "shotLabel", effect: "fade", dur: 400 }, { name: "shotFrame", effect: "zoom", dur: 600 }, { name: "shot", effect: "zoom", dur: 600 }] },
      { gap: -200, items: ["m1i", "m1t", "m2i", "m2t"].map((name, k) => ({ name, effect: "fade", dur: 350, delay: k * 120 })) },
      ...CARDS.map((_, i) => ({ gap: -250, items: [`k${i + 1}`, `k${i + 1}Dot`, `k${i + 1}Icon`, `k${i + 1}Text`].map((name) => ({ name, effect: "floatIn", dur: 450 })) })),
      { items: [{ name: "m3i", effect: "zoom", dur: 400 }, { name: "m3t", effect: "fade", dur: 400, delay: 150 }] },
    ];
    return { transition: "fade", steps };
  },
};
