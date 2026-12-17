// Slide 8 - Step 4 Route & execute.
// Facts: route-optimizer.ts (VRPTW: skill + shift + zone + arrival time windows; nearest insertion then 2-opt and
// relocate; distance/time/balanced objectives), technician-app/page.tsx (IndexedDB offline queue, EN/AR/UR,
// 250 m geofence check-in with override reason, QR/barcode asset scan, before/after photos, dual e-sign, PDF FSR + email),
// van stock deduction (inventory work-order-parts).
const { FaRoute, FaCarSide, FaLocationDot, FaQrcode, FaBoxOpen, FaCamera, FaFilePdf} = require("react-icons/fa6");
const { addKicker } = require("../lib/theme");
const { addShot, addPhone } = require("../lib/shots");
const { chip } = require("../lib/ui");

const SECTION = "Act II — Core Workflows";
const VISIT = [
  { t: "En route", d: "Live GPS, customer sees ETA", icon: FaCarSide },
  { t: "250 m check-in", d: "GPS proves arrival on site", icon: FaLocationDot },
  { t: "QR scan & checklist", d: "Right asset, safety steps", icon: FaQrcode },
  { t: "Van-stock parts", d: "Deducted, low stock alerted", icon: FaBoxOpen },
  { t: "Photos & e-sign", d: "Before / after, two signatures", icon: FaCamera },
  { t: "Instant PDF report", d: "Emailed, CSAT requested", icon: FaFilePdf },
];
const RULES = ["Only valid certificates", "Shifts, leave and daily caps", "Zones and arrival time windows", "One click publishes to the phones"];

const NOTES = `[Timing: about 50 seconds. Builds on its own; the offline badge appears last.]

Stage four: plan the day, then do the work.

The route optimiser plans every van's day at once, respecting skills, zones, shifts and customer time windows, then improves the order to cut driving. One click sends the plan to every phone.

On site, the technician follows six taps. Start the trip, and the customer sees the ETA. Check in: GPS confirms they're within 250 metres. Scan the asset and run the checklist. Use parts from the van. Take photos and collect signatures. And a PDF report goes to the customer instantly.

All of it works offline, in English, Arabic or Urdu, and syncs when the signal is back.`;

module.exports = {
  section: SECTION,
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Content (dark)", sectionTitle: SECTION });
    addKicker(slide, C, 2);
    slide.addText("Step 4 · Plan the route, run the visit — even offline", { placeholder: "title" });

    // Left: route optimiser.
    const LX = 0.7, LW = 4.55;
    slide.addImage({ data: await assets.icon(FaRoute, THEME.colors.accent3), x: LX, y: 1.85, w: 0.3, h: 0.3, objectName: "rIcon", altText: "route" });
    slide.addText("VRPTW ROUTE OPTIMISER", { x: LX + 0.4, y: 1.85, w: LW - 0.4, h: 0.3, fontSize: 11, bold: true, charSpacing: 1, color: C.accent3, valign: "middle", margin: 0, isTextBox: true, objectName: "rLabel" });
    addShot(slide, pres, THEME, { file: "route-optimizer.png", x: LX + 0.04, y: 2.3, w: 4.2, name: "shot", alt: "Route Optimizer screen", ratio: 1.6 });
    slide.addText(RULES.map((r, k) => ({ text: r, options: { bullet: { indent: 12 }, breakLine: k < RULES.length - 1 } })), {
      x: LX, y: 5.25, w: LW, h: 1.05, fontSize: 12, color: C.background1, valign: "top", margin: 0, paraSpaceAfter: 2, isTextBox: true, objectName: "rules",
    });
    ["Distance", "Time", "Balanced"].forEach((t, i) => chip(slide, pres, C, THEME, { x: LX + i * 1.12, y: 6.42, w: 1.0, h: 0.3, text: t, color: "accent3", name: `mode${i + 1}` }));
    slide.addText("+ 2-opt", { x: LX + 3.4, y: 6.42, w: 1.1, h: 0.3, fontSize: 11, bold: true, color: C.accent3, valign: "middle", margin: 0, isTextBox: true, objectName: "twoOpt" });

    // Middle: six visit steps (2 x 3).
    const MX = 5.6, CW = 2.15, CH = 1.22;
    slide.addText("THE VISIT, IN SIX TAPS", { x: MX, y: 1.85, w: 4.5, h: 0.3, fontSize: 11, bold: true, charSpacing: 1, color: C.accent4, valign: "middle", margin: 0, isTextBox: true, objectName: "vLabel" });
    for (const [i, v] of VISIT.entries()) {
      const n = i + 1, x = MX + (i % 2) * (CW + 0.18), y = 2.3 + Math.floor(i / 2) * (CH + 0.2);
      slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w: CW, h: CH, rectRadius: 0.1, fill: { color: C.text2 }, line: { color: THEME.colors.accent4, width: 1 }, objectName: `v${n}` });
      slide.addText(String(n), { shape: pres.shapes.OVAL, x: x + 0.14, y: y + 0.14, w: 0.32, h: 0.32, fill: { color: C.accent4 }, line: { type: "none" }, fontSize: 11, bold: true, color: C.background1, align: "center", valign: "middle", margin: 0, objectName: `v${n}Num` });
      slide.addImage({ data: await assets.icon(v.icon, THEME.colors.accent4), x: x + CW - 0.46, y: y + 0.16, w: 0.3, h: 0.3, objectName: `v${n}Icon`, altText: v.t });
      slide.addText([
        { text: v.t, options: { fontSize: 13, bold: true, color: C.background1, breakLine: true } },
        { text: v.d, options: { fontSize: 11, color: C.background2 } },
      ], { x: x + 0.14, y: y + 0.52, w: CW - 0.24, h: CH - 0.58, valign: "top", margin: 0, isTextBox: true, objectName: `v${n}Text` });
    }

    // Right: technician phone + offline badge.
    const PX = 10.35;
    slide.addText("REAL SCREEN  ·  TECHNICIAN APP", { x: PX - 0.1, y: 1.85, w: 2.4, h: 0.3, fontSize: 10, bold: true, charSpacing: 1, color: C.accent4, valign: "middle", margin: 0, isTextBox: true, objectName: "pLabel" });
    const ph = addPhone(slide, pres, { file: "tech-phone-ar.png", x: PX, y: 2.3, w: 2.2, name: "phone", alt: "Technician App visit screen", ratio: 1.85 });
    slide.addText([
      { text: "OFFLINE-FIRST  ", options: { bold: true, color: C.accent2 } },
      { text: "English · Arabic · Urdu", options: { color: C.background1 } },
    ], { shape: pres.shapes.ROUNDED_RECTANGLE, x: PX - 0.12, y: 2.3 + ph.outerH + 0.15, w: 2.4, h: 0.42, rectRadius: 0.21, fill: { color: C.accent2, transparency: 80 }, line: { color: THEME.colors.accent2, width: 1 }, fontSize: 10, align: "center", valign: "middle", margin: 0, objectName: "offline" });

    slide.addNotes(NOTES);
    const steps = [
      { items: [{ name: "rIcon", effect: "fade", dur: 300 }, { name: "rLabel", effect: "fade", dur: 300 }, { name: "shotFrame", effect: "wipeLeft", dur: 700 }, { name: "shot", effect: "wipeLeft", dur: 700 }] },
      { items: [{ name: "rules", effect: "fade", dur: 400 }, ...[1, 2, 3].map((i) => ({ name: `mode${i}`, effect: "zoom", dur: 300, delay: 200 + i * 120 })), { name: "twoOpt", effect: "fade", dur: 300, delay: 650 }] },
      { items: [{ name: "pLabel", effect: "fade", dur: 300 }, { name: "phoneFrame", effect: "floatIn", dur: 500 }, { name: "phone", effect: "floatIn", dur: 500 }, { name: "vLabel", effect: "fade", dur: 300, delay: 200 }] },
      ...VISIT.map((_, i) => ({ gap: -150, items: [`v${i + 1}`, `v${i + 1}Num`, `v${i + 1}Icon`, `v${i + 1}Text`].map((name) => ({ name, effect: "zoom", dur: 350 })) })),
      { items: [{ name: "offline", effect: "zoom", dur: 500 }] },
    ];
    return { transition: "fade", steps };
  },
};
