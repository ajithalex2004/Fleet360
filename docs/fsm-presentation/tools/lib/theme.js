// Fleet360 deck theme and slide layouts.
// Brand: deep navy + the gold of the Fleet360 logo. Each act has its own accent colour.
const THEME = {
  name: "Fleet360",
  headFontFace: "Calibri",
  bodyFontFace: "Calibri",
  colors: {
    dk1: "0A1326", // navy (dark backgrounds, body text on light slides)
    lt1: "FFFFFF",
    dk2: "16264A", // card navy
    lt2: "C9D3E3", // muted text on dark
    accent1: "D4A12A", // Fleet360 gold (brand)
    accent2: "14B8A6", // Act I   - teal
    accent3: "3B82F6", // Act II  - blue
    accent4: "F07A3E", // Act III - orange (kept clear of the brand gold)
    accent5: "8B5CF6", // Act IV  - violet
    accent6: "64748B", // slate
    hlink: "3B82F6",
    folHlink: "8B5CF6",
  },
};

// One-off alert red for "problem" visuals (not a theme slot).
const ALERT = "E5484D";

// Act kickers: label + theme accent slot (pres.SchemeColor key).
const ACTS = {
  1: { label: "ACT I  ·  THE CONCEPT", color: "accent2" },
  2: { label: "ACT II  ·  CORE WORKFLOWS", color: "accent3" },
  3: { label: "ACT III  ·  REAL-WORLD USE CASES", color: "accent4" },
  4: { label: "ACT IV  ·  ADVANCED INSIGHTS", color: "accent5" },
};

// Small act label above the title on content slides.
function addKicker(slide, C, act) {
  const a = ACTS[act];
  slide.addText(a.label, {
    x: 0.7, y: 0.42, w: 8, h: 0.3, fontSize: 12, bold: true, charSpacing: 2, color: C[a.color], margin: 0, isTextBox: true, objectName: "kicker",
  });
}

const W = 13.333;
const H = 7.5;

// Layouts are added lazily as slides need them. Each returns its layout name.
async function defineLayouts(pres, assets) {
  const C = pres.SchemeColor;
  const bgTitle = await assets.darkBackground({ cx: 0.62, cy: 0.5 });

  pres.defineSlideMaster({
    title: "Title (dark)",
    background: { data: bgTitle },
    objects: [
      {
        placeholder: {
          options: { name: "title", type: "title", x: 0.7, y: 2.85, w: 5.6, h: 1.65, fontSize: 44, bold: true, color: C.background1, align: "left", valign: "bottom", margin: 0 },
          text: "",
        },
      },
      {
        placeholder: {
          options: { name: "body", type: "body", x: 0.7, y: 4.7, w: 5.4, h: 0.95, fontSize: 18, color: C.background2, align: "left", valign: "top", margin: 0 },
          text: "",
        },
      },
    ],
  });

  // Content slides: title at the top, footer brand + slide number. Everything else is composed per slide.
  const bgContent = await assets.darkBackground({ glow: "15294F", cx: 0.5, cy: 0.35 });
  pres.defineSlideMaster({
    title: "Content (dark)",
    background: { data: bgContent },
    objects: [
      { text: { text: "FLEET360", options: { x: 0.7, y: 6.98, w: 3, h: 0.3, fontSize: 10, bold: true, charSpacing: 2, color: C.accent6, valign: "top", margin: 0 } } },
      {
        placeholder: {
          options: { name: "title", type: "title", x: 0.7, y: 0.75, w: 11.9, h: 0.85, fontSize: 36, bold: true, color: C.background1, align: "left", valign: "top", margin: 0 },
          text: "",
        },
      },
    ],
    slideNumber: { x: 11.9, y: 6.98, w: 0.73, h: 0.3, fontSize: 10, color: THEME.colors.accent6, align: "right", valign: "top", margin: 0 },
  });
}

module.exports = { THEME, ALERT, ACTS, W, H, defineLayouts, addKicker };
