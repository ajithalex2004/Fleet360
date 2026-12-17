// Native PowerPoint animations for pptxgenjs decks.
//
// pptxgenjs cannot write <p:timing>, so after writeFile() this opens the .pptx and adds, per
// slide, a slide transition and an entrance-animation timeline built from a small spec:
//
//   {
//     transition: "fade",                      // optional: fade | push | none
//     steps: [                                 // each step plays After Previous
//       { trigger: "click" },                  //   (optional marker: next steps wait for a click)
//       { items: [ { name: "hub", effect: "zoom", dur: 600 },
//                  { name: "hubRing", effect: "fade", dur: 600, delay: 200 } ] },
//     ],
//   }
//
// Steps before the first click marker start automatically when the slide appears. Items in one
// step play together (With Previous). Shapes are matched by the objectName given in pptxgenjs.
const fs = require("fs");

function loadJSZip() {
  return require(require.resolve("jszip", { paths: [require.resolve("pptxgenjs")] }));
}

// presetID / presetSubtype / filter per entrance effect.
const EFFECTS = {
  fade: { id: 10, sub: 0 },
  wipeLeft: { id: 22, sub: 8, filter: "wipe(left)" },
  wipeDown: { id: 22, sub: 1, filter: "wipe(up)" }, // reveals top-to-bottom
  wipeUp: { id: 22, sub: 4, filter: "wipe(down)" }, // reveals bottom-to-top
  zoom: { id: 53, sub: 16 },
  floatIn: { id: 42, sub: 0 }, // rises into place
  descend: { id: 47, sub: 0 }, // drops into place
  // Motion path: item.from / item.to are [x, y] offsets in inches from the shape's own position.
  motion: { id: 0, sub: 0, cls: "path" },
  fadeOut: { id: 10, sub: 0, cls: "exit" },
};
const SLIDE_W = 13.333, SLIDE_H = 7.5;
const r4 = (n) => Number(n.toFixed(4));

function effectXml(ids, spid, item, nodeType) {
  const fx = EFFECTS[item.effect];
  if (!fx) throw new Error(`Unknown effect "${item.effect}"`);
  const dur = item.dur ?? 500;
  const id = () => ids.next++;
  const tgt = `<p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl>`;
  const show = `<p:set><p:cBhvr><p:cTn id="${id()}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>${tgt}<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>`;
  const anim = (attr, from, to) =>
    `<p:anim calcmode="lin" valueType="num"><p:cBhvr additive="base"><p:cTn id="${id()}" dur="${dur}" fill="hold"/>${tgt}<p:attrNameLst><p:attrName>${attr}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="${from}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="${to}"/></p:val></p:tav></p:tavLst></p:anim>`;
  const filt = (f) => `<p:animEffect transition="in" filter="${f}"><p:cBhvr><p:cTn id="${id()}" dur="${dur}"/>${tgt}</p:cBhvr></p:animEffect>`;

  const ctnId = id();
  let body = show;
  if (item.effect === "fade") body += filt("fade");
  else if (fx.filter) body += filt(fx.filter);
  else if (item.effect === "zoom") body += anim("ppt_w", "0", "#ppt_w") + anim("ppt_h", "0", "#ppt_h") + filt("fade");
  else if (item.effect === "floatIn") body += filt("fade") + anim("ppt_x", "#ppt_x", "#ppt_x") + anim("ppt_y", "#ppt_y+.1", "#ppt_y");
  else if (item.effect === "descend") body += filt("fade") + anim("ppt_x", "#ppt_x", "#ppt_x") + anim("ppt_y", "#ppt_y-.1", "#ppt_y");
  else if (item.effect === "motion") {
    const [fx0, fy0] = item.from ?? [0, 0], [fx1, fy1] = item.to;
    const path = `M ${r4(fx0 / SLIDE_W)} ${r4(fy0 / SLIDE_H)} L ${r4(fx1 / SLIDE_W)} ${r4(fy1 / SLIDE_H)} E`;
    body = `<p:animMotion origin="layout" path="${path}" pathEditMode="relative" ptsTypes="AA"><p:cBhvr><p:cTn id="${id()}" dur="${dur}" fill="hold"/>${tgt}<p:attrNameLst><p:attrName>ppt_x</p:attrName><p:attrName>ppt_y</p:attrName></p:attrNameLst></p:cBhvr></p:animMotion>`;
  } else if (item.effect === "fadeOut") {
    body = `<p:animEffect transition="out" filter="fade"><p:cBhvr><p:cTn id="${id()}" dur="${dur}"/>${tgt}</p:cBhvr></p:animEffect><p:set><p:cBhvr><p:cTn id="${id()}" dur="1" fill="hold"><p:stCondLst><p:cond delay="${dur - 1}"/></p:stCondLst></p:cTn>${tgt}<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="hidden"/></p:to></p:set>`;
  }

  const accel = item.effect === "motion" ? ` accel="40000" decel="40000"` : "";
  return `<p:par><p:cTn id="${ctnId}" presetID="${fx.id}" presetClass="${fx.cls ?? "entr"}" presetSubtype="${fx.sub}"${accel} fill="hold" grpId="${item.grp ?? 0}" nodeType="${nodeType}"><p:stCondLst><p:cond delay="${item.delay ?? 0}"/></p:stCondLst><p:childTnLst>${body}</p:childTnLst></p:cTn></p:par>`;
}

function timingXml(spec, shapeIds) {
  const ids = { next: 3 };
  // Split steps into click groups; group 0 starts with the slide.
  const groups = [[]];
  for (const step of spec.steps) {
    if (step.trigger === "click") groups.push([]);
    else groups[groups.length - 1].push(step);
  }
  const built = new Set();
  const clickPars = groups
    .filter((g, gi) => g.length || gi === 0)
    .map((steps, gi) => {
      let t = 0;
      const stepPars = steps.map((step, si) => {
        const start = t;
        let end = 0;
        const effects = step.items.map((item, ii) => {
          const spid = shapeIds[item.name];
          if (!spid) throw new Error(`No shape named "${item.name}" on slide`);
          built.add(`${spid}:${item.grp ?? 0}`);
          end = Math.max(end, (item.delay ?? 0) + (item.dur ?? 500));
          const nodeType = ii === 0 ? (si === 0 && gi > 0 ? "clickEffect" : "afterEffect") : "withEffect";
          return effectXml(ids, spid, item, nodeType);
        });
        t = start + end + (step.gap ?? 0);
        return `<p:par><p:cTn id="${ids.next++}" fill="hold"><p:stCondLst><p:cond delay="${start}"/></p:stCondLst><p:childTnLst>${effects.join("")}</p:childTnLst></p:cTn></p:par>`;
      });
      const cond = gi === 0
        ? `<p:cond delay="indefinite"/><p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond>`
        : `<p:cond delay="indefinite"/>`;
      return `<p:par><p:cTn id="${ids.next++}" fill="hold"><p:stCondLst>${cond}</p:stCondLst><p:childTnLst>${stepPars.join("")}</p:childTnLst></p:cTn></p:par>`;
    });

  const bld = [...built].map((k) => { const [spid, grp] = k.split(":"); return `<p:bldP spid="${spid}" grpId="${grp}" animBg="1"/>`; }).join("");
  return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${clickPars.join("")}</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst>${bld ? `<p:bldLst>${bld}</p:bldLst>` : ""}</p:timing>`;
}

const TRANSITIONS = {
  fade: `<p:transition spd="med"><p:fade/></p:transition>`,
  push: `<p:transition spd="med"><p:push dir="u"/></p:transition>`,
  none: "",
};

// specs: array indexed by slide number - 1 (null for slides without animation).
async function applyAnimations(file, specs) {
  const JSZip = loadJSZip();
  const zip = await JSZip.loadAsync(fs.readFileSync(file), { createFolders: false });
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    if (!spec) continue;
    const part = `ppt/slides/slide${i + 1}.xml`;
    let xml = await zip.file(part).async("string");

    // Map objectName -> shape id. Only p:sp shapes get bldP; pictures are fine either way.
    const shapeIds = {};
    for (const m of xml.matchAll(/<p:cNvPr id="(\d+)" name="([^"]*)"/g)) shapeIds[m[2]] = m[1];
    // Placeholders ignore objectName; address them as "ph:title", "ph:body", ...
    for (const m of xml.matchAll(/<p:cNvPr id="(\d+)"[^>]*>(?:(?!<\/p:nvSpPr>|<p:cNvPr )[\s\S])*?<p:ph[^>]*?type="(\w+)"/g)) shapeIds[`ph:${m[2]}`] = m[1];

    let insert = TRANSITIONS[spec.transition ?? "fade"];
    if (spec.steps?.length) insert += timingXml(spec, shapeIds);
    xml = xml.replace(/<p:transition[\s\S]*?<\/p:transition>|<p:timing>[\s\S]*?<\/p:timing>/g, "");
    xml = xml.includes("<p:extLst>") && xml.lastIndexOf("<p:extLst>") > xml.lastIndexOf("</p:cSld>")
      ? xml.replace(/(<p:extLst>(?![\s\S]*<p:extLst>))/, insert + "$1")
      : xml.replace("</p:sld>", insert + "</p:sld>");
    // Pictures must not be listed in bldLst as bldP; drop those entries.
    const picIds = new Set([...xml.matchAll(/<p:pic>[\s\S]*?<p:cNvPr id="(\d+)"/g)].map((m) => m[1]));
    xml = xml.replace(/<p:bldP spid="(\d+)"[^>]*\/>/g, (m, id) => (picIds.has(id) ? "" : m)).replace("<p:bldLst></p:bldLst>", "");
    zip.file(part, xml);
  }
  for (const k of Object.keys(zip.files)) if (zip.files[k].dir) delete zip.files[k]; // no folder entries
  fs.writeFileSync(file, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
}

module.exports = { applyAnimations };
