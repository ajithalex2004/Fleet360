// Slide 2 - The problem: four disconnected tools vs one shared data core.
const { FaLocationDot, FaWhatsapp, FaFileLines, FaBuildingColumns, FaVanShuttle, FaSitemap, FaBoxesStacked, FaFileInvoiceDollar, FaArrowRight, FaXmark, FaCheck } = require("react-icons/fa6");
const { addKicker, ALERT } = require("../lib/theme");
const { card, titled } = require("../lib/ui");

const SECTION = "Act I — The Concept";
const SILOS = [
  { t: "GPS tracker", d: "Knows where the van is, not which job it is on", icon: FaLocationDot },
  { t: "WhatsApp & calls", d: "Complaints with no contract or site details", icon: FaWhatsapp },
  { t: "Paper & spreadsheets", d: "Manual assignment, lost spare parts", icon: FaFileLines },
  { t: "Separate ERP", d: "Late invoices, unbilled labour and parts", icon: FaBuildingColumns },
];
const UNIFIED = [
  { t: "Live fleet + crew", d: "Van GPS paired with skilled, certified technicians", icon: FaVanShuttle },
  { t: "Sites & assets", d: "Every customer site, contact and installed asset", icon: FaSitemap },
  { t: "Live van stock", d: "Parts tracked inside each technician's van", icon: FaBoxesStacked },
  { t: "AMCs & VAT billing", d: "Contract cover checked, 5% VAT invoice on sign-off", icon: FaFileInvoiceDollar },
];

const NOTES = `[Timing: about 40 seconds. The left side builds on its own. Click once for the Fleet360 side.]

Why build field service on a fleet platform?

Today, most service companies juggle four tools. The GPS tracker knows where the van is, but not the job. Complaints arrive on WhatsApp with no contract details. Jobs are handed out on paper. And finance invoices weeks later from another system.

The result: slow dispatch, the wrong technician, missed SLAs, and unbilled work.

[Click] Fleet360 puts it all on one database: vans, technicians, sites, van stock, contracts and invoices. So every request already knows the contract, the nearest skilled technician, and how to bill the job.`;

module.exports = {
  section: SECTION,
  async build(pres, { assets, C, THEME }) {
    const slide = pres.addSlide({ masterName: "Content (dark)", sectionTitle: SECTION });
    addKicker(slide, C, 1);
    slide.addText("Why build field service on the fleet platform?", { placeholder: "title" });

    const LX = 0.7, RX = 7.33, PW = 5.3, CW = (PW - 0.3) / 2, CH = 1.55;
    const panel = async (x, label, items, good) => {
      const key = good ? "R" : "L";
      slide.addText(label, { x, y: 1.85, w: PW, h: 0.3, fontSize: 12, bold: true, charSpacing: 1.5, color: good ? C.accent1 : ALERT, margin: 0, isTextBox: true, objectName: `${key}label` });
      for (const [i, it] of items.entries()) {
        const x0 = x + (i % 2) * (CW + 0.3), y0 = 2.3 + Math.floor(i / 2) * (CH + 0.25);
        const n = `${key}${i + 1}`;
        slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: x0, y: y0, w: CW, h: CH, rectRadius: 0.12, fill: { color: C.text2 }, line: { color: good ? THEME.colors.accent1 : ALERT, width: 1 }, objectName: n });
        slide.addImage({ data: await assets.icon(it.icon, good ? THEME.colors.accent1 : ALERT), x: x0 + 0.2, y: y0 + 0.2, w: 0.36, h: 0.36, objectName: `${n}icon`, altText: it.t });
        slide.addImage({ data: await assets.icon(good ? FaCheck : FaXmark, good ? THEME.colors.accent2 : ALERT), x: x0 + CW - 0.42, y: y0 + 0.22, w: 0.24, h: 0.24, objectName: `${n}mark`, altText: good ? "solved" : "problem" });
        titled(slide, C, { x: x0 + 0.2, y: y0 + 0.68, w: CW - 0.35, h: 0.8, title: it.t, desc: it.d, name: `${n}text`, titleSize: 15, descSize: 12 });
      }
    };
    await panel(LX, "TODAY  ·  FOUR TOOLS THAT DON'T TALK", SILOS, false);
    await panel(RX, "FLEET360  ·  ONE SHARED DATA CORE", UNIFIED, true);

    // Arrow between panels.
    slide.addShape(pres.shapes.OVAL, { x: 6.27, y: 3.67, w: 0.8, h: 0.8, fill: { color: C.accent1 }, line: { type: "none" }, objectName: "arrowDot" });
    slide.addImage({ data: await assets.icon(FaArrowRight, THEME.colors.dk1), x: 6.47, y: 3.87, w: 0.4, h: 0.4, objectName: "arrowIcon", altText: "becomes" });

    // Result lines.
    slide.addText([{ text: "Result: ", options: { bold: true, color: ALERT } }, { text: "slow dispatch, wrong technician, missed SLAs, unbilled work", options: { color: C.background1 } }],
      { x: LX, y: 6.15, w: PW, h: 0.55, fontSize: 13, valign: "middle", margin: 0, isTextBox: true, objectName: "Lresult" });
    slide.addText([{ text: "Outcome: ", options: { bold: true, color: C.accent1 } }, { text: "every request knows the contract, nearest skilled van and the job margin", options: { color: C.background1 } }],
      { x: RX, y: 6.15, w: PW, h: 0.55, fontSize: 13, valign: "middle", margin: 0, isTextBox: true, objectName: "Rresult" });

    slide.addNotes(NOTES);
    const group = (k, i) => [`${k}${i}`, `${k}${i}icon`, `${k}${i}mark`, `${k}${i}text`];
    const steps = [
      { items: [{ name: "Llabel", effect: "fade", dur: 400 }] },
      ...[1, 2, 3, 4].map((i) => ({ gap: -250, items: group("L", i).map((name) => ({ name, effect: "descend", dur: 400 })) })),
      { items: [{ name: "Lresult", effect: "fade", dur: 500 }] },
      { trigger: "click" },
      { items: [{ name: "arrowDot", effect: "zoom", dur: 400 }, { name: "arrowIcon", effect: "zoom", dur: 400 }, { name: "Rlabel", effect: "fade", dur: 400, delay: 200 }] },
      ...[1, 2, 3, 4].map((i) => ({ gap: -250, items: group("R", i).map((name) => ({ name, effect: "zoom", dur: 400 })) })),
      { items: [{ name: "Rresult", effect: "floatIn", dur: 500 }] },
    ];
    return { transition: "fade", steps };
  },
};
