// Slide 5 - Step 1 Intake. Left: the channels + AI triage. Right: a WhatsApp message turning into a ticket (on click),
// and the real Customer Portal "New Service Request" screen.
// Facts: whatsapp-nlp-engine.ts (Tier 1 regex <5 ms, Tier 2 Gemini 2.0 Flash <300 ms, auto-reply),
// automation-engine.ts (classification, priority, routing, fan-out), customer-context.ts (FSM-SRQ-YYMM-001),
// iot-ingest / email-ingest routes, WhiteLabelBrandingDialog.tsx (logo, colours, PWA ?tenant=, 1-click APK).
const { FaUserTie, FaWhatsapp, FaMicrochip, FaEnvelope, FaWandMagicSparkles, FaArrowRight, FaTicket } = require("react-icons/fa6");
const { addKicker } = require("../lib/theme");
const { addShot } = require("../lib/shots");
const { iconDot, exampleTag } = require("../lib/ui");

const SECTION = "Act II — Core Workflows";
const CHANNELS = [
  { t: "White-label Customer Portal", d: "Site, contacts and assets fill in by themselves; only contracted services shown", icon: FaUserTie, color: "accent2" },
  { t: "WhatsApp AI Intake Agent", d: "Rules first, then Gemini Flash: a structured ticket in under 300 ms", icon: FaWhatsapp, color: "accent2" },
  { t: "IoT / BMS alarms", d: "Building sensor alarms open tickets with no human typing", icon: FaMicrochip, color: "accent2" },
  { t: "Email to ticket", d: "Support mailbox messages become tickets automatically", icon: FaEnvelope, color: "accent2" },
];

const NOTES = `[Timing: about 45 seconds. Click once to show the WhatsApp message becoming a ticket.]

Stage one: the request.

Customers open the Customer Portal in your brand. When they pick their site, their details, equipment and contracted services fill in by themselves. You set the logo and colours once, and get a web portal, an installable app link and an Android app.

Prefer WhatsApp? [Click] A customer types "Chiller leaking in Ward B, urgent." Our WhatsApp AI agent turns it into a proper HVAC ticket in under a third of a second, and replies with the ticket number and target time.

Building alarms and emails come in the same way. Then AI triage adds tags, priority and department, and the SLA clock starts.`;

module.exports = {
  section: SECTION,
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Content (dark)", sectionTitle: SECTION });
    addKicker(slide, C, 2);
    slide.addText("Step 1 · Intake: every channel becomes a clean ticket", { placeholder: "title" });

    // Left: channels.
    const LX = 0.7, LW = 5.6;
    for (const [i, ch] of CHANNELS.entries()) {
      const n = i + 1, y = 1.85 + i * 0.86;
      slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: LX, y, w: LW, h: 0.74, rectRadius: 0.1, fill: { color: C.text2 }, line: { type: "none" }, objectName: `ch${n}` });
      await iconDot(slide, pres, C, THEME, assets, { icon: ch.icon, x: LX + 0.15, y: y + 0.13, d: 0.48, color: ch.color, name: `ch${n}`, alt: ch.t });
      slide.addText([
        { text: ch.t, options: { fontSize: 14, bold: true, color: C.background1, breakLine: true } },
        { text: ch.d, options: { fontSize: 11, color: C.background2 } },
      ], { x: LX + 0.8, y, w: LW - 0.95, h: 0.74, valign: "middle", margin: 0, isTextBox: true, objectName: `ch${n}Text` });
    }
    // AI triage card.
    const TY = 5.35;
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: LX, y: TY, w: LW, h: 1.4, rectRadius: 0.12, fill: { color: C.accent5, transparency: 80 }, line: { color: THEME.colors.accent5, width: 1.25 }, objectName: "triage" });
    await iconDot(slide, pres, C, THEME, assets, { icon: FaWandMagicSparkles, x: LX + 0.15, y: TY + 0.18, d: 0.48, color: "accent5", name: "triage", alt: "AI triage" });
    slide.addText([
      { text: "AI triage & automation engine", options: { fontSize: 14, bold: true, color: C.background1, breakLine: true } },
      { text: "Tags · priority · department · ID like FSM-SRQ-2612-001 · SLA clock starts · Email, WhatsApp and SMS alerts sent", options: { fontSize: 12, color: C.background1 } },
    ], { x: LX + 0.8, y: TY + 0.12, w: LW - 0.95, h: 1.2, valign: "middle", margin: 0, isTextBox: true, objectName: "triageText" });

    // Right top: WhatsApp → ticket demo.
    const RX = 6.75, RW = 5.85, DY = 1.85;
    slide.addText([
      { text: "Customer · WhatsApp", options: { fontSize: 10, bold: true, color: C.accent2, breakLine: true } },
      { text: "“Chiller leaking in Ward B, urgent!”", options: { fontSize: 13, color: "0A1326" } },
    ], { shape: pres.shapes.ROUNDED_RECTANGLE, x: RX, y: DY + 0.15, w: 2.45, h: 0.95, rectRadius: 0.12, fill: { color: "DCF8C6" }, line: { type: "none" }, valign: "middle", margin: [0, 10, 0, 10], objectName: "bubble" });
    slide.addImage({ data: await assets.icon(FaArrowRight, THEME.colors.accent5), x: RX + 2.6, y: DY + 0.45, w: 0.36, h: 0.36, objectName: "wArrow", altText: "becomes" });
    slide.addText("< 300 ms", { x: RX + 2.45, y: DY + 0.85, w: 0.66, h: 0.25, fontSize: 9, bold: true, color: C.accent5, align: "center", margin: 0, isTextBox: true, objectName: "wTime" });
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: RX + 3.15, y: DY, w: 2.7, h: 1.3, rectRadius: 0.12, fill: { color: C.text2 }, line: { color: THEME.colors.accent1, width: 1.25 }, objectName: "ticket" });
    slide.addImage({ data: await assets.icon(FaTicket, THEME.colors.accent1), x: RX + 3.3, y: DY + 0.13, w: 0.28, h: 0.28, objectName: "ticketIcon", altText: "ticket" });
    slide.addText([
      { text: "FSM-SRQ-2612-001", options: { fontSize: 13, bold: true, color: C.accent1, breakLine: true } },
      { text: "HVAC · Chiller · High priority", options: { fontSize: 11, color: C.background1, breakLine: true } },
      { text: "Auto-reply sent · target 4 h", options: { fontSize: 11, color: C.accent2 } },
    ], { x: RX + 3.65, y: DY + 0.08, w: 2.15, h: 1.15, valign: "middle", margin: 0, isTextBox: true, objectName: "ticketText" });
    exampleTag(slide, C, { x: RX + RW - 1.4, y: DY + 1.36, name: "ex1", text: "Example" });

    // Right bottom: real Customer Portal screen.
    slide.addText("REAL SCREEN  ·  WHITE-LABEL BRANDING & APK STUDIO", { x: RX, y: 3.55, w: RW, h: 0.26, fontSize: 10, bold: true, charSpacing: 1, color: C.accent2, margin: 0, isTextBox: true, objectName: "shotLabel" });
    addShot(slide, pres, THEME, { file: "branding-studio.png", x: RX + 0.04, y: 3.92, h: 2.6, name: "shot", alt: "White-label branding studio: brand name, logo, colours, PWA link and APK build command" });
    slide.addText([
      { text: "Set once:", options: { bold: true, color: C.accent2, breakLine: true } },
      { text: "logo, colours, name", options: { color: C.background1, breakLine: true } },
      { text: "Get:", options: { bold: true, color: C.accent2, breakLine: true } },
      { text: "branded web portal, installable PWA link and a 1-click Android APK", options: { color: C.background1 } },
    ], { x: RX + 4.35, y: 3.95, w: RW - 4.35, h: 2.75, fontSize: 12, valign: "top", margin: 0, paraSpaceAfter: 4, isTextBox: true, objectName: "brandText" });

    slide.addNotes(NOTES);
    const steps = [
      ...CHANNELS.map((_, i) => ({ gap: -300, items: [`ch${i + 1}`, `ch${i + 1}Dot`, `ch${i + 1}Icon`, `ch${i + 1}Text`].map((name) => ({ name, effect: "floatIn", dur: 450 })) })),
      { items: [{ name: "shotLabel", effect: "fade", dur: 400 }, { name: "shotFrame", effect: "fade", dur: 500 }, { name: "shot", effect: "fade", dur: 500 }, { name: "brandText", effect: "fade", dur: 500, delay: 300 }] },
      { items: [{ name: "triage", effect: "wipeLeft", dur: 500 }, { name: "triageDot", effect: "zoom", dur: 400, delay: 300 }, { name: "triageIcon", effect: "zoom", dur: 400, delay: 300 }, { name: "triageText", effect: "fade", dur: 500, delay: 400 }] },
      { trigger: "click" },
      { items: [{ name: "bubble", effect: "floatIn", dur: 500 }] },
      { items: [{ name: "wArrow", effect: "wipeLeft", dur: 400 }, { name: "wTime", effect: "fade", dur: 300, delay: 200 }] },
      { items: [{ name: "ticket", effect: "zoom", dur: 500 }, { name: "ticketIcon", effect: "zoom", dur: 500 }, { name: "ticketText", effect: "fade", dur: 500, delay: 250 }, { name: "ex1", effect: "fade", dur: 300, delay: 500 }] },
    ];
    return { transition: "fade", steps };
  },
};
