#!/usr/bin/env node
/**
 * Generate white-labeled Android launcher icons, adaptive foregrounds,
 * adaptive background color XML, and portrait/landscape splash screens
 * from a single brand icon/logo using `sharp`.
 *
 * Usage:
 *   node scripts/generate-android-brand-assets.mjs \
 *     --res-dir android/app/src/main/res \
 *     --icon path/to/logo.png \
 *     [--splash path/to/splash.png] \
 *     [--theme-color #0F766E] \
 *     [--icon-bg-color #FFFFFF] \
 *     [--bg-color #0F172A]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';

const HEX_RE = /^#?[0-9a-fA-F]{6}$/;

export function normalizeHexColor(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  const trimmed = raw.trim();
  if (!HEX_RE.test(trimmed)) {
    throw new Error(`Invalid hex color "${raw}". Expected 6-digit hex like #2563EB.`);
  }
  const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  return `#${hex.toUpperCase()}`;
}

function hexToRgbObject(hex) {
  const clean = normalizeHexColor(hex, '#2563EB');
  return {
    r: parseInt(clean.slice(1, 3), 16),
    g: parseInt(clean.slice(3, 5), 16),
    b: parseInt(clean.slice(5, 7), 16),
    alpha: 1,
  };
}

export const MIPMAP_SPECS = [
  { dir: 'mipmap-mdpi', legacy: 48, foreground: 108 },
  { dir: 'mipmap-hdpi', legacy: 72, foreground: 162 },
  { dir: 'mipmap-xhdpi', legacy: 96, foreground: 216 },
  { dir: 'mipmap-xxhdpi', legacy: 144, foreground: 324 },
  { dir: 'mipmap-xxxhdpi', legacy: 192, foreground: 432 },
];

export const SPLASH_SPECS = [
  { dir: 'drawable', width: 480, height: 800 },
  { dir: 'drawable-port-mdpi', width: 320, height: 480 },
  { dir: 'drawable-port-hdpi', width: 480, height: 800 },
  { dir: 'drawable-port-xhdpi', width: 720, height: 1280 },
  { dir: 'drawable-port-xxhdpi', width: 960, height: 1600 },
  { dir: 'drawable-port-xxxhdpi', width: 1280, height: 1920 },
  { dir: 'drawable-land-mdpi', width: 480, height: 320 },
  { dir: 'drawable-land-hdpi', width: 800, height: 480 },
  { dir: 'drawable-land-xhdpi', width: 1280, height: 720 },
  { dir: 'drawable-land-xxhdpi', width: 1600, height: 960 },
  { dir: 'drawable-land-xxxhdpi', width: 1920, height: 1280 },
];

async function renderSquareIcon(iconBuffer, size, bgColor) {
  const inner = Math.max(16, Math.round(size * 0.78));
  const resized = await sharp(iconBuffer)
    .resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();

  return sharp({
    create: { width: size, height: size, channels: 4, background: hexToRgbObject(bgColor) },
  })
    .composite([{ input: resized, gravity: 'centre' }])
    .png()
    .toBuffer();
}

async function renderRoundIcon(squareBuffer, size) {
  const circleSvg = Buffer.from(
    `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`,
  );
  return sharp(squareBuffer)
    .composite([{ input: circleSvg, blend: 'dest-in' }])
    .png()
    .toBuffer();
}

async function renderAdaptiveForeground(iconBuffer, size) {
  // Android adaptive icon safe zone is the center 66/108 (~61%) circle.
  const safeSize = Math.max(24, Math.round(size * 0.6));
  const resized = await sharp(iconBuffer)
    .resize(safeSize, safeSize, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();

  return sharp({
    create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{ input: resized, gravity: 'centre' }])
    .png()
    .toBuffer();
}

async function renderSplash(sourceBuffer, width, height, bgColor, isCustomSplash) {
  if (isCustomSplash) {
    return sharp(sourceBuffer)
      .resize(width, height, { fit: 'cover', position: 'centre' })
      .png()
      .toBuffer();
  }
  const logoSize = Math.max(64, Math.round(Math.min(width, height) * 0.34));
  const resized = await sharp(sourceBuffer)
    .resize(logoSize, logoSize, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();

  return sharp({
    create: { width, height, channels: 4, background: hexToRgbObject(bgColor) },
  })
    .composite([{ input: resized, gravity: 'centre' }])
    .png()
    .toBuffer();
}

/**
 * Write branded Android icon/splash/color resources into `resDir`.
 * Returns a summary of written file paths.
 *
 * @param {{
 *   resDir: string,
 *   iconPath?: string | null,
 *   splashPath?: string | null,
 *   themeColor?: string,
 *   iconBgColor?: string | null,
 *   bgColor?: string,
 * }} options
 */
export async function generateAndroidBrandAssets({
  resDir,
  iconPath = null,
  splashPath = null,
  themeColor = '#2563EB',
  iconBgColor = null,
  bgColor = '#0F172A',
}) {
  if (!resDir) throw new Error('resDir is required');
  const resolvedTheme = normalizeHexColor(themeColor, '#2563EB');
  const resolvedIconBg = normalizeHexColor(iconBgColor || resolvedTheme, resolvedTheme);
  const resolvedBg = normalizeHexColor(bgColor, '#0F172A');

  const written = [];

  // Always update adaptive icon background color XML.
  const valuesDir = path.join(resDir, 'values');
  fs.mkdirSync(valuesDir, { recursive: true });
  const bgXmlPath = path.join(valuesDir, 'ic_launcher_background.xml');
  const bgXml = `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${resolvedIconBg}</color>\n</resources>\n`;
  fs.writeFileSync(bgXmlPath, bgXml, 'utf8');
  written.push(bgXmlPath);

  let iconBuffer = null;
  if (iconPath) {
    if (!fs.existsSync(iconPath)) {
      throw new Error(`Icon file not found: ${iconPath}`);
    }
    iconBuffer = fs.readFileSync(iconPath);

    for (const spec of MIPMAP_SPECS) {
      const dir = path.join(resDir, spec.dir);
      fs.mkdirSync(dir, { recursive: true });

      const square = await renderSquareIcon(iconBuffer, spec.legacy, resolvedIconBg);
      const round = await renderRoundIcon(square, spec.legacy);
      const fg = await renderAdaptiveForeground(iconBuffer, spec.foreground);

      const sqPath = path.join(dir, 'ic_launcher.png');
      const rdPath = path.join(dir, 'ic_launcher_round.png');
      const fgPath = path.join(dir, 'ic_launcher_foreground.png');

      fs.writeFileSync(sqPath, square);
      fs.writeFileSync(rdPath, round);
      fs.writeFileSync(fgPath, fg);
      written.push(sqPath, rdPath, fgPath);
    }
  }

  let splashSource = null;
  let isCustomSplash = false;
  if (splashPath) {
    if (!fs.existsSync(splashPath)) {
      throw new Error(`Splash file not found: ${splashPath}`);
    }
    splashSource = fs.readFileSync(splashPath);
    isCustomSplash = true;
  } else if (iconBuffer) {
    splashSource = iconBuffer;
  }

  if (splashSource) {
    for (const spec of SPLASH_SPECS) {
      const dir = path.join(resDir, spec.dir);
      fs.mkdirSync(dir, { recursive: true });
      const outPath = path.join(dir, 'splash.png');
      const buf = await renderSplash(splashSource, spec.width, spec.height, resolvedBg, isCustomSplash);
      fs.writeFileSync(outPath, buf);
      written.push(outPath);
    }
  }

  return {
    themeColor: resolvedTheme,
    iconBgColor: resolvedIconBg,
    bgColor: resolvedBg,
    filesWritten: written.length,
    files: written,
  };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      out[key] = 'true';
    } else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  generateAndroidBrandAssets({
    resDir: args['res-dir'],
    iconPath: args.icon || null,
    splashPath: args.splash || null,
    themeColor: args['theme-color'] || '#2563EB',
    iconBgColor: args['icon-bg-color'] || null,
    bgColor: args['bg-color'] || '#0F172A',
  })
    .then((summary) => {
      console.log(
        `Generated ${summary.filesWritten} Android brand assets (theme=${summary.themeColor}, iconBg=${summary.iconBgColor}, splashBg=${summary.bgColor}).`,
      );
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
