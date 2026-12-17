// Slide 11 - Use case 2: where fleet and FSM meet. Reactive rescue lane + proactive prevention lane.
// Facts: incident-triage agent, context-360-engine.ts, towing-recovery-engine.ts (20–35 min ETA, digital voucher,
// replacement vehicle of the same category, booking/lease billing continuity), dispatch-towing / provision-replacement
// routes, telematics provider-adapters (Teltonika, Ruptela, Wialon, Geotab, Samsara), predictive- and
// preventive-maintenance agents.
const { FaTriangleExclamation, FaIdCard, FaTruckPickup, FaScrewdriverWrench, FaCarSide, FaSatelliteDish, FaBrain, FaCalendarDays, FaChevronRight } = require("react-icons/fa6");
const { addKicker, ALERT } = require("../lib/theme");

const SECTION = "Act III — Real-World Use Cases";
const REACTIVE = [
  { t: "SOS or fault code", d: "Incident-triage agent opens a critical towing ticket", icon: FaTriangleExclamation },
  { t: "Context 360", d: "Vehicle, driver, live trips and history in one drawer", icon: FaIdCard },
  { t: "Tow + workshop job", d: "Recovery truck in 20–35 min; linked mechanic job", icon: FaTruckPickup },
  { t: "Replacement vehicle", d: "Same-type unit swapped in; booking keeps billing", icon: FaCarSide },
];
const PROACTIVE = [
  { t: "5 telematics connectors", d: "Teltonika · Ruptela · Wialon · Geotab · Samsara", icon: FaSatelliteDish },
  { t: "Predictive & preventive agents", d: "Fault codes, engine hours and mileage forecast the next failure", icon: FaBrain },
  { t: "Off-peak service jobs", d: "Booked when the vehicle is idle, parts reserved", icon: FaCalendarDays },
];

const NOTES = `[Timing: about 45 seconds. The rescue lane plays first; click once for the prevention lane.]

Our second story needs the fleet underneath, so a stand-alone FSM tool can't do it.

A staff bus breaks down on Sheikh Zayed Road. The driver presses SOS, or the bus reports a fault code, and the incident-triage agent opens a critical towing ticket.

In one drawer, Context 360, the dispatcher sees the bus, the driver and the passengers' trips. One click sends a recovery truck and creates a workshop job. Then a replacement bus of the same type takes over the trips, so nobody is stranded and the booking keeps billing.

[Click] Better still, prevent it. Five telematics connectors feed fault codes and mileage to our maintenance agents, which book the service while the vehicle is idle.`;

module.exports = {
  section: SECTION,
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Content (dark)", sectionTitle: SECTION });
    addKicker(slide, C, 3);
    slide.addText("Use case 2 · Breakdown to back-on-the-road", { placeholder: "title" });

    const lane = async (key, label, sub, items, y, color, lineColor) => {
      slide.addText([
        { text: label, options: { fontSize: 13, bold: true, charSpacing: 1, color: lineColor === ALERT ? ALERT : C[color] } },
        { text: "   " + sub, options: { fontSize: 12, italic: true, color: C.background2 } },
      ], { x: 0.7, y, w: 11.9, h: 0.3, valign: "middle", margin: 0, isTextBox: true, objectName: `${key}Label` });
      const n = items.length, GAP = 0.42, CW = (11.9 - (n - 1) * GAP) / n, CY = y + 0.42, CH = 1.55;
      for (const [i, it] of items.entries()) {
        const k = `${key}${i + 1}`, x = 0.7 + i * (CW + GAP);
        slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y: CY, w: CW, h: CH, rectRadius: 0.12, fill: { color: C.text2 }, line: { color: lineColor, width: 1.25 }, objectName: k });
        slide.addShape(pres.shapes.OVAL, { x: x + 0.18, y: CY + 0.2, w: 0.56, h: 0.56, fill: { color: lineColor }, line: { type: "none" }, objectName: `${k}Dot` });
        slide.addImage({ data: await assets.icon(it.icon, "FFFFFF"), x: x + 0.32, y: CY + 0.34, w: 0.28, h: 0.28, objectName: `${k}Icon`, altText: it.t });
        slide.addText([
          { text: it.t, options: { fontSize: 15, bold: true, color: C.background1, breakLine: true } },
          { text: it.d, options: { fontSize: 12, color: C.background2 } },
        ], { x: x + 0.9, y: CY + 0.12, w: CW - 1.05, h: CH - 0.24, valign: "middle", margin: 0, isTextBox: true, objectName: `${k}Text` });
        if (i < n - 1) slide.addImage({ data: await assets.icon(FaChevronRight, lineColor), x: x + CW + 0.09, y: CY + CH / 2 - 0.12, w: 0.24, h: 0.24, objectName: `${k}Arrow`, altText: "then" });
      }
    };
    await lane("r", "REACTIVE RESCUE", "a staff bus breaks down on Sheikh Zayed Road", REACTIVE, 1.85, "accent4", ALERT);
    await lane("p", "PROACTIVE PREVENTION", "stop the breakdown before it happens", PROACTIVE, 4.2, "accent2", THEME.colors.accent2);

    slide.addText([
      { text: "Only possible because FSM runs on the fleet core: ", options: { bold: true, color: C.accent1 } },
      { text: "the same vehicles, trips, bookings and telematics", options: { color: C.background1 } },
    ], { x: 0.7, y: 6.35, w: 11.9, h: 0.4, fontSize: 13, valign: "middle", margin: 0, isTextBox: true, objectName: "moat" });

    slide.addNotes(NOTES);
    const group = (k, last) => [k, `${k}Dot`, `${k}Icon`, `${k}Text`, ...(last ? [] : [`${k}Arrow`])];
    const steps = [
      { items: [{ name: "rLabel", effect: "fade", dur: 400 }] },
      ...REACTIVE.map((_, i) => ({ gap: 100, items: group(`r${i + 1}`, i === REACTIVE.length - 1).map((name) => ({ name, effect: name.endsWith("Arrow") ? "wipeLeft" : "floatIn", dur: 400, delay: name.endsWith("Arrow") ? 300 : 0 })) })),
      { trigger: "click" },
      { items: [{ name: "pLabel", effect: "fade", dur: 400 }] },
      ...PROACTIVE.map((_, i) => ({ gap: -100, items: group(`p${i + 1}`, i === PROACTIVE.length - 1).map((name) => ({ name, effect: name.endsWith("Arrow") ? "wipeLeft" : "floatIn", dur: 400, delay: name.endsWith("Arrow") ? 300 : 0 })) })),
      { items: [{ name: "moat", effect: "floatIn", dur: 500 }] },
    ];
    return { transition: "fade", steps };
  },
};
