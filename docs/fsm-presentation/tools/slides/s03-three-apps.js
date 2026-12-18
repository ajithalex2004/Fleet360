// Slide 3 - Three apps, one live engine. Each column: real screen + four capabilities. Sync band underneath.
const { FaUserTie, FaDesktop, FaMobileScreenButton, FaArrowsRotate } = require("react-icons/fa6");
const { addKicker } = require("../lib/theme");
const { addShot, addPhone } = require("../lib/shots");
const { iconDot } = require("../lib/ui");

const SECTION = "Act I — The Concept";
const APPS = [
  {
    t: "Customer Portal", who: "For customers", icon: FaUserTie, color: "accent2", shot: "cp-phone.png", phone: true,
    pts: ["White-label web, PWA and Android APK", "Only their sites, assets and contracted services", "Live status, ETA and tracking link", "PDF service reports and star rating"],
  },
  {
    t: "Operations Console", who: "For dispatch & managers", icon: FaDesktop, color: "accent3", shot: "ops-console.png",
    pts: ["16 FSM screens in one module", "AI dispatch, Gantt board and live map", "Zones, routes, AMCs and SLA matrix", "KPIs, CSAT and exports"],
  },
  {
    t: "Technician App", who: "For field engineers", icon: FaMobileScreenButton, color: "accent4", shot: "tech-phone.png", phone: true,
    pts: ["Works offline, syncs when back online", "English, Arabic and Urdu", "250 m GPS check-in, QR asset scan", "Photos, e-signature, instant PDF report"],
  },
];

const NOTES = `[Timing: about 40 seconds. The three columns build on their own.]

Each person gets their own app.

Customers use the Customer Portal, in your brand, on the web, as an installable app or an Android app. They only see their own sites and contracted services, track the job live, and rate the visit.

The operations team works in the Operations Console: sixteen screens for dispatch, zones, routes, contracts, SLAs and dashboards.

Technicians carry the Technician App. It works offline, speaks English, Arabic and Urdu, and guides them from check-in to signature.

And underneath is one live engine: every tap in one app shows up in the other two straight away.`;

module.exports = {
  section: SECTION,
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Content (dark)", sectionTitle: SECTION });
    addKicker(slide, C, 1);
    slide.addText("Three apps, one live engine", { placeholder: "title" });

    const CW = 3.75, GAP = 0.33, Y = 1.85, CH = 4.05;
    for (const [i, a] of APPS.entries()) {
      const n = i + 1, x = 0.7 + i * (CW + GAP);
      slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y: Y, w: CW, h: CH, rectRadius: 0.14, fill: { color: C.text2 }, line: { color: THEME.colors[a.color], width: 1.25 }, objectName: `col${n}` });
      await iconDot(slide, pres, C, THEME, assets, { icon: a.icon, x: x + 0.2, y: Y + 0.2, d: 0.5, color: a.color, name: `head${n}`, alt: a.t });
      slide.addText([
        { text: a.t, options: { fontSize: 16, bold: true, color: C.background1, breakLine: true } },
        { text: a.who, options: { fontSize: 11, color: C[a.color] } },
      ], { x: x + 0.82, y: Y + 0.17, w: CW - 1, h: 0.56, valign: "middle", margin: 0, isTextBox: true, objectName: `head${n}Text` });

      // Screen on the left of the column, points on the right (phones) or screen on top (console).
      if (a.phone) {
        addPhone(slide, pres, { file: a.shot, x: x + 0.2, y: Y + 0.9, w: 1.45, name: `shot${n}`, alt: `${a.t} screen`, ratio: 1.95 });
        slide.addText(a.pts.map((p, k) => ({ text: p, options: { bullet: { indent: 12 }, breakLine: k < a.pts.length - 1 } })), {
          x: x + 1.8, y: Y + 0.95, w: CW - 1.95, h: 2.95, fontSize: 12, color: C.background1, valign: "top", margin: 0, paraSpaceAfter: 8, isTextBox: true, objectName: `pts${n}`,
        });
      } else {
        addShot(slide, pres, THEME, { file: a.shot, x: x + 0.22, y: Y + 0.95, w: CW - 0.44, name: `shot${n}`, alt: `${a.t} screen`, ratio: 1.75 });
        slide.addText(a.pts.map((p, k) => ({ text: p, options: { bullet: { indent: 12 }, breakLine: k < a.pts.length - 1 } })), {
          x: x + 0.22, y: Y + 2.95, w: CW - 0.4, h: 1.05, fontSize: 12, color: C.background1, valign: "top", margin: 0, paraSpaceAfter: 3, isTextBox: true, objectName: `pts${n}`,
        });
      }
    }

    // Sync band.
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 0.7, y: 6.1, w: 11.9, h: 0.65, rectRadius: 0.12, fill: { color: C.accent1, transparency: 85 }, line: { color: THEME.colors.accent1, width: 1 }, objectName: "band" });
    slide.addImage({ data: await assets.icon(FaArrowsRotate, THEME.colors.accent1), x: 0.95, y: 6.25, w: 0.35, h: 0.35, objectName: "bandIcon", altText: "sync" });
    slide.addText([
      { text: "ONE LIVE ENGINE  ", options: { bold: true, color: C.accent1, charSpacing: 1.5 } },
      { text: "Every status change, GPS ping, part used and signature syncs to all three apps, with Email · WhatsApp · SMS alerts", options: { color: C.background1 } },
    ], { x: 1.45, y: 6.1, w: 11, h: 0.65, fontSize: 13, valign: "middle", margin: 0, isTextBox: true, objectName: "bandText" });

    slide.addNotes(NOTES);
    const col = (n) => [`col${n}`, `head${n}Dot`, `head${n}Icon`, `head${n}Text`, `shot${n}Frame`, `shot${n}`, `pts${n}`];
    const steps = [
      ...[1, 2, 3].map((n) => ({ gap: -350, items: col(n).map((name, k) => ({ name, effect: "floatIn", dur: 500, delay: k > 3 ? 150 : 0 })) })),
      { items: [{ name: "band", effect: "wipeLeft", dur: 700 }, { name: "bandIcon", effect: "zoom", dur: 400, delay: 400 }, { name: "bandText", effect: "fade", dur: 500, delay: 500 }] },
    ];
    return { transition: "fade", steps };
  },
};
