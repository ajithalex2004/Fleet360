// Builds docs/fsm-presentation/Fleet360-FSM-Presentation.pptx
//   cd docs/fsm-presentation/tools && npm install && node build.js
// Slides live in ./slides (one module per slide, built in file-name order).
const fs = require("fs");
const path = require("path");
const pptxgen = require("pptxgenjs");
const assets = require("./lib/assets");
const { THEME, defineLayouts } = require("./lib/theme");
const { applyTheme } = require("./lib/apply_theme");
const { applyAnimations } = require("./lib/anim");

const OUT = path.resolve(__dirname, "..", process.env.DECK_NAME || "Fleet360-FSM-Presentation.pptx");

(async () => {
  const pres = new pptxgen();
  pres.layout = "LAYOUT_WIDE";
  pres.title = "Fleet360 Field Service — From Request to Resolution";
  pres.author = "Fleet360";
  pres.company = "Fleet360";
  pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };

  await defineLayouts(pres, assets);

  const files = fs.readdirSync(path.join(__dirname, "slides")).filter((f) => /^s\d+.*\.js$/.test(f)).sort();
  const sections = new Set();
  const animSpecs = [];
  for (const f of files) {
    const mod = require(path.join(__dirname, "slides", f));
    if (!sections.has(mod.section)) {
      pres.addSection({ title: mod.section });
      sections.add(mod.section);
    }
    animSpecs.push(await mod.build(pres, { assets, C: pres.SchemeColor, THEME }));
  }

  await pres.writeFile({ fileName: OUT });
  await applyTheme(OUT, THEME);
  await applyAnimations(OUT, animSpecs);
  console.log(`Wrote ${OUT} (${files.length} slides)`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
