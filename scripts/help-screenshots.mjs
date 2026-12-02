#!/usr/bin/env node
/**
 * Takes the screenshots for the user guide (public/help/) by running the built app in headless
 * Chrome. Run `npm run build` first, then `node scripts/help-screenshots.mjs`. The images are
 * written to public/help/images/. BOXART_CHROME points at another Chrome.
 */
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(REPO, 'dist');
const OUT = join(REPO, 'public', 'help', 'images');
const CHROME = process.env.BOXART_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ONLY = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.hdr': 'application/octet-stream', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  let file = resolve(DIST, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');
  res.setHeader('content-type', MIME[extname(file)] ?? 'application/octet-stream');
  res.end(readFileSync(file));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  protocolTimeout: 0,
  args: ['--enable-unsafe-webgpu', '--hide-scrollbars', '--force-color-profile=srgb'],
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.error('page error:', e.message));
page.on('dialog', (d) => d.dismiss());
const W = 1600;
const H = 1000;
await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
await page.goto(`http://127.0.0.1:${server.address().port}/?automation`, { waitUntil: 'load' });
await page.waitForFunction(() => 'boxartAutomation' in window, { timeout: 60000 });
await page.evaluate(() => window.boxartAutomation.ready());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (name, ...args) => page.evaluate((n, a) => window.boxartAutomation[n](...a), name, args);

/** Clicks the first visible element matching `selector` whose text is exactly `text`. */
async function click(text, selector = 'button') {
  const ok = await page.evaluate(
    (t, s) => {
      const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim() === t && e.offsetParent !== null);
      el?.click();
      return !!el;
    },
    text,
    selector,
  );
  if (!ok) throw new Error(`Nothing to click with the text "${text}" (${selector}).`);
  await sleep(300);
}
const clickTitle = async (title) => {
  await page.click(`[title="${title}"]`);
  await sleep(300);
};
const tab = (name) => click(name, '.tabs button');
/** Clicks a layer in the Layers list by the first line of its name, ignoring the note beneath it. */
async function selectLayer(name, add = false) {
  const ok = await page.evaluate((t, metaKey) => {
    const el = [...document.querySelectorAll('.layer-name')].find((e) => e.firstChild?.textContent.trim() === t);
    el?.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey }));
    return !!el;
  }, name, add);
  if (!ok) throw new Error(`No layer named "${name}".`);
  await sleep(300);
}
const deselect = async () => {
  await page.keyboard.press('Escape');
  await sleep(200);
};
/** Waits for the 3D view to settle: fonts, textures and the soft-shadow accumulation. */
const settle = (ms = 2500) => sleep(ms);

async function shot(name, target, opts = {}) {
  if (ONLY.length && !ONLY.includes(name)) return;
  // Whole-window shots, with the 3D view in them, are kept as JPEG; panels stay PNG for sharp text.
  const jpeg = opts.jpeg ?? !target;
  delete opts.jpeg;
  const path = join(OUT, `${name}.${jpeg ? 'jpg' : 'png'}`);
  if (jpeg) Object.assign(opts, { type: 'jpeg', quality: 88 });
  if (!target) await page.screenshot({ path, ...opts });
  else {
    const el = typeof target === 'string' ? await page.$(target) : target;
    if (!el) throw new Error(`No element for ${name}`);
    await el.screenshot({ path, ...opts });
  }
  console.log('wrote', name);
}

/** Shows a whole side panel by making the window tall enough for it, then restores the size. */
async function panelShot(name, selector) {
  const h = await page.evaluate((s) => {
    const el = document.querySelector(s);
    return el ? el.scrollHeight + 140 : 0;
  }, selector);
  await page.setViewport({ width: W, height: Math.max(H, h), deviceScaleFactor: 1 });
  await sleep(600);
  // Clip to the bottom of the last section, so a panel that fills the window has no empty tail.
  const clip = await page.evaluate((s) => {
    const el = document.querySelector(s);
    const r = el.getBoundingClientRect();
    const kids = [...el.querySelectorAll(':scope > *')];
    const bottom = Math.max(...kids.map((k) => k.getBoundingClientRect().bottom));
    return { x: r.x, y: r.y, width: r.width, height: Math.min(r.height, bottom - r.y + 4) };
  }, selector);
  await shot(name, undefined, { clip, jpeg: false });
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  await sleep(400);
}

// A small logo, as an image file would provide: an anchor in a dark roundel.
const LOGO =
  'data:image/svg+xml;base64,' +
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">
      <circle cx="200" cy="200" r="190" fill="#1d1d1f"/>
      <g fill="none" stroke="#f3e9d2" stroke-width="16" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="200" cy="100" r="22"/>
        <path d="M200 122v198M150 155h100M112 238c6 52 44 82 88 82s82-30 88-82"/>
      </g>
      <path d="M90 252l22-36 22 36zM266 252l22-36 22 36z" fill="#f3e9d2"/>
    </svg>`,
  ).toString('base64');

// ---------------------------------------------------------------------------------------------
// Tutorial: a blank box, built up step by step

await api('newProject', false, 'Harbour Tea');
await settle();
await shot('tutorial-blank');

await api('setBox', { width: 90, height: 140, depth: 60, stock: 'sbs', finish: 'soft-touch' });
await tab('Box');
await settle(1200);
await shot('tutorial-dimensions', '.sidebar');

await api('setFaceColours', { all: '#173f4f' });
await api('addLayer', { type: 'text', face: 'front', y: 40, text: 'HARBOUR\nTEA', font: 'Bebas Neue', size: 44, weight: 400, color: '#f3e9d2', align: 'center', lineHeight: 0.95, tracking: 40, name: 'Title' });
await api('addLayer', { type: 'text', face: 'front', y: 118, text: 'Earl Grey · 20 bags', font: 'Inter', size: 9, weight: 500, color: '#f3e9d2', name: 'Variety' });
await tab('Layers');
await selectLayer('HARBOUR');
await settle();
await shot('tutorial-text');

await api('addLayer', { type: 'ellipse', face: 'front', y: 84, w: 46, h: 46, fill: '#e4572e', fill2: '#f0a35e', gradientAngle: 90, name: 'Badge' });
await api('arrangeLayer', 'Badge', 'back');
await api('addLayer', { type: 'image', face: 'front', y: 84, w: 30, dataUrl: LOGO, fileName: 'logo.svg', name: 'Logo' });
await api('addLayer', { type: 'text', face: 'right', text: '## Ingredients\nBlack tea, *natural bergamot flavouring*.\n## Brewing\n- Use freshly boiled water\n- Brew for **3 to 5 minutes**', font: 'Inter', size: 7.5, weight: 400, color: '#f3e9d2', align: 'left', wrap: 48, name: 'Side panel copy' });
await api('addLayer', { type: 'text', face: 'top', text: 'HARBOUR TEA', font: 'Bebas Neue', size: 20, weight: 400, color: '#f3e9d2', tracking: 60, name: 'Lid' });
await deselect();
await settle();
await shot('tutorial-artwork');

await api('updateLayer', 'Title', { finish: 'foil', foil: 'gold', foilRoughness: 0.12, relief: 'emboss', reliefDepth: 0.6 });
await selectLayer('HARBOUR');
await settle(3500);
await shot('tutorial-foil');
await deselect();

await api('setScene', { lightingPreset: 'softbox', background: { mode: 'color', color: '#e9e4dc' }, backdrop: { type: 'sweep', color: '#e9e4dc', roughness: 0.75 } });
await api('setCameraView', { azimuth: 32, elevation: 16 });
await tab('Lighting');
await settle(3500);
await shot('tutorial-lighting');

await tab('Camera');
await settle(1500);
await shot('tutorial-camera');

// The finished render, with the Render dialog open.
await click('Render', '.topbar button');
await sleep(500);
await click('Raster', '.render-modal .segmented button, .render-modal button');
await click('Start render', '.render-modal button');
await page.waitForFunction(() => [...document.querySelectorAll('.render-modal button')].some((b) => b.textContent.trim() === 'Save image'), { timeout: 600000 });
await sleep(800);
await shot('render-dialog');
await click('Close', '.render-modal button');

if (!ONLY.length || ONLY.includes('tutorial-final')) {
  const r = await api('render', { engine: 'path', width: 1200, height: 1500, samples: 256, previewSize: 1200 });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(OUT, 'tutorial-final.jpg'), Buffer.from(r.preview.split(',')[1], 'base64'));
  console.log('wrote tutorial-final', r.seconds, 's');
  await api('setScene', { render: { engine: 'path', width: 2400, height: 3000, samples: 1024 } });
}

await click('File', '.topbar button');
await shot('file-menu', undefined, { clip: { x: 0, y: 0, width: 520, height: 300 } });
await click('File', '.topbar button');
if (await page.$('.menu')) throw new Error('The File menu did not close.');

// ---------------------------------------------------------------------------------------------
// Reference: the window and each panel

await tab('Layers');
await selectLayer('HARBOUR');
await settle();
await shot('window');
await shot('topbar', '.topbar');
await shot('net-toolbar', '.net-editor .toolbar');
await shot('viewport-toolbar', '.viewport .toolbar');
await shot('layers-panel', undefined, { clip: { x: 0, y: 46, width: 360, height: 360 }, jpeg: false });
await panelShot('inspector-text', '.inspector');

await selectLayer('Badge');
await panelShot('inspector-shape', '.inspector');
await selectLayer('Logo');
await panelShot('inspector-image', '.inspector');

// Several layers selected, with the selection handles and alignment tools in use.
await selectLayer('HARBOUR');
await selectLayer('Badge', true);
await selectLayer('Earl Grey · 20 bags', true);
await page.keyboard.down('Meta');
await page.keyboard.press('Digit0');
await page.keyboard.up('Meta');
await sleep(600);
await shot('net-editor', '.net-editor');
await panelShot('inspector-multi', '.inspector');
await deselect();

await tab('Box');
await panelShot('box-panel', '.sidebar .panel');
await tab('Scene');
await panelShot('scene-panel', '.sidebar .panel');
await tab('Lighting');
await panelShot('lighting-panel', '.sidebar .panel');
await tab('Camera');
await panelShot('camera-panel', '.sidebar .panel');

// Colours window, opened from the text colour of the title.
await tab('Layers');
await selectLayer('HARBOUR');
await page.evaluate(() => {
  const rows = [...document.querySelectorAll('.inspector .row')];
  const row = rows.find((r) => r.textContent.trim().startsWith('Colour'));
  row?.querySelector('[title="Choose a colour"]')?.click();
});
await sleep(600);
const cp = await page.$('.colour-panel');
if (cp) await shot('colour-panel', cp);
await page.keyboard.press('Escape');
await deselect();

// Poly Haven browser, which lists the library from Poly Haven's public API.
await tab('Scene');
await page.evaluate(() => {
  const b = [...document.querySelectorAll('.sidebar button')].find((x) => x.textContent.trim() === 'Texture');
  b?.click();
});
await sleep(300);
await click('Browse…');
await page.waitForSelector('.ph-item img', { timeout: 30000 }).catch(() => undefined);
await sleep(2500);
await shot('polyhaven-browser', '.ph-modal', { jpeg: true });
await page.keyboard.press('Escape');
await page.evaluate(() => document.querySelector('.ph-modal [aria-label="Close"]')?.click());
await sleep(300);
await api('setScene', { surface: { type: 'none' } });

// Animation: three keyframes round the box.
await tab('Animate');
for (const az of [-30, 20, 60]) {
  await api('setCameraView', { azimuth: az, elevation: 14 });
  await sleep(300);
  await click('Keyframe', '.sidebar button');
}
await api('setCameraView', { azimuth: 32, elevation: 16 });
await sleep(4000);
await panelShot('animate-panel', '.sidebar .panel');

await browser.close();
server.close();
