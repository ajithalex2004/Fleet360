// Slide 12 - The AI agents & copilots behind FSM, and the governance layer.
// Facts: whatsapp-nlp-engine.ts, automation-engine.ts, recommend-technicians (fsm smart assign), route-optimiser agent +
// route-optimizer.ts, predictive-/preventive-maintenance agents, ops-assistant + incident-triage agents;
// all LLM calls go through aiGateway (src/lib/agents/gateway) with tenant RLS, RBAC, telemetry and audit.
const { FaWhatsapp, FaTags, FaUserCheck, FaRoute, FaHeartPulse, FaComments, FaCheck } = require("react-icons/fa6");
const { addKicker } = require("../lib/theme");

const SECTION = "Act IV — Advanced Insights";
const AGENTS = [
  { t: "WhatsApp AI Intake Agent", d: "Turns free-text messages (EN, AR, UR, HI, TL) into tickets and replies with the ID and SLA", tag: "< 300 ms", icon: FaWhatsapp },
  { t: "AI Triage & Automation", d: "Tags, priority, department, alerts, reminders and quiet-period auto-closure", tag: "Rules + Gemini", icon: FaTags },
  { t: "Smart Assign Copilot", d: "0–100 best-fit score, then Gemini explains the pick and adds a dispatch tip", tag: "Score + reason", icon: FaUserCheck },
  { t: "Route Optimisation Agent", d: "VRPTW solver plans every van's day around skills, zones, shifts and windows", tag: "2-opt solver", icon: FaRoute },
  { t: "Predictive & Preventive Maintenance", d: "Reads fault codes, engine hours and IoT alarms; books service before failure", tag: "Proactive", icon: FaHeartPulse },
  { t: "Ops Assistant & Incident Triage", d: "Ask questions in plain language; breakdowns triaged to towing and replacement", tag: "Copilots", icon: FaComments },
];
const GUARDS = ["Tenant data isolated (RLS)", "Role checked before every run", "No invented IDs", "Certificate rules never bypassed", "Full audit & cost tracking"];

const NOTES = `[Timing: about 50 seconds. The agents appear one by one; the governance band comes last.]

So which AI is working in this module? Six agents and copilots.

The WhatsApp agent turns messages, in five languages, into tickets. The triage engine tags, prioritises and follows up. The Smart Assign copilot scores technicians and explains its pick. The route optimiser plans every van's day. The maintenance agents book service before things fail. And the Ops Assistant and Incident Triage copilots answer questions and handle breakdowns.

How do we keep it safe? Fixed rules and maths run first; the language model adds understanding on top. Every call goes through one gateway, with fallback to other providers. It keeps each customer's data separate, checks the user's role, never invents a record, never bypasses a safety rule, and logs every call and its cost.`;

module.exports = {
  section: SECTION,
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Content (dark)", sectionTitle: SECTION });
    addKicker(slide, C, 4);
    slide.addText("Six AI agents & copilots — rules first, AI second", { placeholder: "title" });

    const CW = (11.9 - 2 * 0.3) / 3, CH = 1.82;
    for (const [i, a] of AGENTS.entries()) {
      const n = i + 1, x = 0.7 + (i % 3) * (CW + 0.3), y = 1.85 + Math.floor(i / 3) * (CH + 0.25);
      slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w: CW, h: CH, rectRadius: 0.12, fill: { color: C.text2 }, line: { color: THEME.colors.accent5, width: 1.25 }, objectName: `a${n}` });
      slide.addShape(pres.shapes.OVAL, { x: x + 0.2, y: y + 0.2, w: 0.6, h: 0.6, fill: { color: C.accent5 }, line: { type: "none" }, objectName: `a${n}Dot` });
      slide.addImage({ data: await assets.icon(a.icon, "FFFFFF"), x: x + 0.35, y: y + 0.35, w: 0.3, h: 0.3, objectName: `a${n}Icon`, altText: a.t });
      slide.addText(a.tag, { shape: pres.shapes.ROUNDED_RECTANGLE, x: x + CW - 1.45, y: y + 0.22, w: 1.27, h: 0.3, rectRadius: 0.15, fill: { color: C.accent5, transparency: 80 }, line: { color: THEME.colors.accent5, width: 0.75 }, fontSize: 10, bold: true, color: C.background1, align: "center", valign: "middle", margin: 0, objectName: `a${n}Tag` });
      slide.addText([
        { text: a.t, options: { fontSize: 15, bold: true, color: C.background1, breakLine: true } },
        { text: a.d, options: { fontSize: 12, color: C.background2 } },
      ], { x: x + 0.2, y: y + 0.88, w: CW - 0.4, h: CH - 0.98, valign: "top", margin: 0, isTextBox: true, objectName: `a${n}Text` });
    }

    // Governance band.
    const GY = 5.95;
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 0.7, y: GY, w: 11.9, h: 0.8, rectRadius: 0.12, fill: { color: C.accent1, transparency: 86 }, line: { color: THEME.colors.accent1, width: 1.25 }, objectName: "gov" });
    slide.addText([
      { text: "ONE AI GATEWAY", options: { fontSize: 12, bold: true, charSpacing: 1, color: C.accent1, breakLine: true } },
      { text: "Gemini Flash · multi-provider fallback", options: { fontSize: 11, color: C.background1 } },
    ], { x: 0.95, y: GY, w: 2.5, h: 0.8, valign: "middle", margin: 0, isTextBox: true, objectName: "govTitle" });
    const GW = (11.9 - 2.95 - 0.2) / GUARDS.length;
    for (const [i, g] of GUARDS.entries()) {
      const x = 3.65 + i * GW;
      slide.addImage({ data: await assets.icon(FaCheck, THEME.colors.accent2), x, y: GY + 0.29, w: 0.22, h: 0.22, objectName: `g${i + 1}Icon`, altText: "check" });
      slide.addText(g, { x: x + 0.28, y: GY, w: GW - 0.32, h: 0.8, fontSize: 11, bold: true, color: C.background1, valign: "middle", margin: 0, isTextBox: true, objectName: `g${i + 1}` });
    }

    slide.addNotes(NOTES);
    const steps = [
      ...AGENTS.map((_, i) => ({ gap: -280, items: [`a${i + 1}`, `a${i + 1}Dot`, `a${i + 1}Icon`, `a${i + 1}Text`, `a${i + 1}Tag`].map((name) => ({ name, effect: "zoom", dur: 450, delay: name.endsWith("Tag") ? 200 : 0 })) })),
      { items: [{ name: "gov", effect: "wipeLeft", dur: 600 }, { name: "govTitle", effect: "fade", dur: 400, delay: 300 }, ...GUARDS.flatMap((_, i) => [{ name: `g${i + 1}Icon`, effect: "zoom", dur: 300, delay: 500 + i * 180 }, { name: `g${i + 1}`, effect: "fade", dur: 300, delay: 550 + i * 180 }])] },
    ];
    return { transition: "push", steps };
  },
};
