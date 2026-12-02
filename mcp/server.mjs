#!/usr/bin/env node
/**
 * Box Art MCP server. It builds Box Art Studio projects and renders them by driving the app itself
 * in headless Chrome (WebGPU), through the `window.boxartAutomation` interface in src/automation.ts.
 * The app is served from the repository's dist/ folder, which is rebuilt whenever src/ is newer.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { dirname, extname, join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(REPO, 'dist');
const CHROME = process.env.BOXART_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT_DIR = process.env.BOXART_OUTPUT ?? join(homedir(), 'Desktop', 'Box Art');
const log = (...a) => console.error('[boxart]', ...a);

// ---------------------------------------------------------------------------------------------
// Building and serving the app

function newestMtime(p) {
  const s = statSync(p);
  if (!s.isDirectory()) return s.mtimeMs;
  return Math.max(s.mtimeMs, ...readdirSync(p).map((f) => newestMtime(join(p, f))));
}

function ensureBuild() {
  const index = join(DIST, 'index.html');
  const sources = Math.max(newestMtime(join(REPO, 'src')), newestMtime(join(REPO, 'index.html')), newestMtime(join(REPO, 'vite.config.ts')));
  if (existsSync(index) && statSync(index).mtimeMs >= sources) return;
  log('Building the app…');
  execFileSync(join(REPO, 'node_modules', '.bin', 'vite'), ['build', '--logLevel', 'error'], { cwd: REPO, stdio: ['ignore', 'pipe', 'inherit'] });
}

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.hdr': 'application/octet-stream', '.exr': 'application/octet-stream', '.wasm': 'application/wasm', '.woff2': 'font/woff2',
};

function serve() {
  return new Promise((ok) => {
    const server = http.createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      let file = resolve(DIST, '.' + path);
      if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');
      res.setHeader('content-type', MIME[extname(file).toLowerCase()] ?? 'application/octet-stream');
      res.end(readFileSync(file));
    });
    server.listen(0, '127.0.0.1', () => ok(server));
  });
}

// ---------------------------------------------------------------------------------------------
// The headless browser

let session = null;

async function start() {
  ensureBuild();
  const server = await serve();
  const profile = mkdtempSync(join(tmpdir(), 'boxart-chrome-'));
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    userDataDir: profile,
    protocolTimeout: 0,
    defaultViewport: { width: 1600, height: 1000 },
    args: ['--enable-unsafe-webgpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars'],
  });
  const page = await browser.newPage();
  page.on('dialog', (d) => d.dismiss().catch(() => undefined));
  page.on('console', (m) => m.type() === 'error' && log('page:', m.text()));
  page.on('pageerror', (e) => log('page error:', e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?automation`, { waitUntil: 'load' });
  await page.waitForFunction(() => 'boxartAutomation' in window, { timeout: 60000 });
  await page.evaluate(() => window.boxartAutomation.ready());
  const cleanup = () => {
    browser.close().catch(() => undefined);
    server.close();
    rmSync(profile, { recursive: true, force: true });
  };
  browser.on('disconnected', () => {
    if (session?.browser === browser) session = null;
  });
  return { browser, page, server, cleanup, file: null };
}

async function getSession() {
  if (!session) session = start().catch((e) => ((session = null), Promise.reject(e)));
  return session;
}

async function call(name, ...args) {
  const s = await getSession();
  return s.page.evaluate((n, a) => window.boxartAutomation[n](...a), name, args);
}

for (const sig of ['SIGINT', 'SIGTERM', 'exit']) process.on(sig, () => {
  session?.then?.((s) => s.cleanup());
  if (sig !== 'exit') process.exit(0);
});

// ---------------------------------------------------------------------------------------------
// Helpers

const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' };
const FONT_TYPES = { '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2' };

function expand(p) {
  return resolve(p.replace(/^~(?=$|\/)/, homedir()));
}

function dataUrl(path, types) {
  const file = expand(path);
  const type = types[extname(file).toLowerCase()];
  if (!type) throw new Error(`${basename(file)} is not a supported file type (${Object.keys(types).join(', ')}).`);
  return `data:${type};base64,${readFileSync(file).toString('base64')}`;
}

function writeDataUrl(url, path) {
  const file = expand(path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
  return file;
}

function slug(s) {
  return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'box';
}

const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
const image = (url) => ({ type: 'image', data: url.slice(url.indexOf(',') + 1), mimeType: url.slice(5, url.indexOf(';')) });

/** Wraps a tool so that errors come back as tool errors rather than protocol failures. */
const tool = (fn) => async (args) => {
  try {
    return await fn(args);
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: String(e?.message ?? e) }] };
  }
};

// ---------------------------------------------------------------------------------------------
// Schemas

const Face = z.enum(['front', 'right', 'back', 'left', 'top', 'bottom']);
const Colour = z.string().describe('CSS colour, e.g. #1d1d1f');
const Position = {
  face: Face.optional().describe('Face the layer sits on; positions are measured from its top-left corner. Defaults to front when adding.'),
  x: z.number().optional().describe('Horizontal position of the layer centre, mm from the face\'s left edge (default: face centre)'),
  y: z.number().optional().describe('Vertical position of the layer centre, mm from the face\'s top edge (default: face centre)'),
};
const Common = {
  name: z.string().optional(),
  rotation: z.number().optional().describe('Degrees, clockwise'),
  opacity: z.number().min(0).max(1).optional(),
  clip: Face.nullable().optional().describe('Clip the layer to this face so it cannot spill over a fold; null to allow wrapping across folds'),
  finish: z.enum(['ink', 'gloss', 'matte', 'foil']).optional().describe('Print finish of the layer; foil uses the foil metal'),
  foil: z.enum(['gold', 'silver', 'copper', 'rose', 'holo']).optional(),
  foilRoughness: z.number().min(0).max(1).optional(),
  relief: z.enum(['none', 'emboss', 'deboss']).optional(),
  reliefDepth: z.number().min(0).max(1).optional(),
  visible: z.boolean().optional(),
};
const TextProps = {
  text: z.string().describe('The text; \\n starts a new line'),
  font: z.string().optional().describe('Font family; see boxart_options for the built-in fonts, or add one with boxart_add_font'),
  size: z.number().optional().describe('Point size (default 28)'),
  weight: z.number().optional().describe('100–900 (default 700)'),
  italic: z.boolean().optional(),
  color: Colour.optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  lineHeight: z.number().optional().describe('Multiple of the size (default 1.15)'),
  tracking: z.number().optional().describe('Letter spacing in 1/1000 em'),
  wrap: z.number().nullable().optional().describe('Wrap width in mm; null for no wrapping'),
};
const ShapeProps = {
  type: z.enum(['rect', 'ellipse']),
  w: z.number().optional().describe('Width, mm (default 40)'),
  h: z.number().optional().describe('Height, mm (default 40)'),
  fill: Colour.optional(),
  fill2: Colour.nullable().optional().describe('Gradient end colour; null for a flat fill'),
  gradientAngle: z.number().optional().describe('Degrees'),
  stroke: Colour.optional(),
  strokeWidth: z.number().optional().describe('mm; 0 for no outline'),
  radius: z.number().optional().describe('Corner radius, mm (rect only)'),
};

// ---------------------------------------------------------------------------------------------
// Tools

const mcp = new McpServer({ name: 'boxart', version: '0.1.0' });

mcp.registerTool('boxart_options', {
  description: 'Lists the values Box Art settings accept: faces, fonts, board stocks, finishes, foils, lighting presets, bundled HDRIs and tabletop textures.',
  inputSchema: {},
}, tool(async () => text(await call('options'))));

mcp.registerTool('boxart_new_project', {
  description: 'Starts a new project: a blank white 120 × 160 × 60 mm box with studio lighting, or the coffee box example. Replaces the current project.',
  inputSchema: { name: z.string().optional(), example: z.boolean().optional().describe('Start from the coffee box example instead of a blank box') },
}, tool(async ({ name, example }) => {
  const s = await getSession();
  s.file = null;
  return text(await call('newProject', example ?? false, name));
}));

mcp.registerTool('boxart_open_project', {
  description: 'Opens a .boxart.json project file, as saved by Box Art Studio or boxart_save_project.',
  inputSchema: { path: z.string() },
}, tool(async ({ path }) => {
  const file = expand(path);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  const summary = await call('open', saved);
  (await getSession()).file = file;
  return text(summary);
}));

mcp.registerTool('boxart_save_project', {
  description: `Saves the project as a .boxart.json file (images and fonts embedded), which Box Art Studio opens with Open. Without a path it saves over the file last opened or saved, else to ${OUT_DIR}.`,
  inputSchema: { path: z.string().optional() },
}, tool(async ({ path }) => {
  const s = await getSession();
  const saved = await call('save');
  const file = path ? expand(path) : s.file ?? join(OUT_DIR, `${slug(saved.project.name)}.boxart.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(saved));
  s.file = file;
  return text(`Saved ${file}`);
}));

mcp.registerTool('boxart_get_project', {
  description: 'Returns the current project: box, face sizes and colours, every layer (with its face, face-relative position, size and bounds), lights, camera and render settings.',
  inputSchema: {},
}, tool(async () => text(await call('summary'))));

mcp.registerTool('boxart_set_box', {
  description: 'Sets the box dimensions, board and finish. Changing width, height or depth keeps artwork on its faces, and artwork centred on or aligned to a face or fold follows it.',
  inputSchema: {
    name: z.string().optional().describe('Project name'),
    width: z.number().optional().describe('Front face width, mm'),
    height: z.number().optional().describe('Front face height, mm'),
    depth: z.number().optional().describe('Side face width, mm'),
    bevel: z.number().optional().describe('Edge radius of the folds, mm (0–6)'),
    stock: z.enum(['sbs', 'kraft', 'black', 'corrugated-white', 'corrugated-kraft']).optional(),
    finish: z.enum(['matte-varnish', 'gloss-varnish', 'gloss-lam', 'matte-lam', 'soft-touch', 'uncoated']).optional(),
    shine: z.number().min(0).max(1).optional().describe('Gloss of the coating; set from the finish unless given'),
    grain: z.number().min(0).max(1).optional().describe('Paper texture'),
    wear: z.number().min(0).max(1).optional().describe('Edge wear'),
    bulge: z.number().min(0).max(3).optional().describe('Outward bowing of the faces, mm'),
  },
}, tool(async ({ name, ...box }) => {
  if (name) await call('setName', name);
  return text(await call('setBox', box));
}));

mcp.registerTool('boxart_set_face_colours', {
  description: 'Sets the background colour of faces. "all" applies to every face not given separately.',
  inputSchema: { all: Colour.optional(), front: Colour.optional(), right: Colour.optional(), back: Colour.optional(), left: Colour.optional(), top: Colour.optional(), bottom: Colour.optional() },
}, tool(async (c) => (await call('setFaceColours', c), text('Face colours set.'))));

mcp.registerTool('boxart_add_text', {
  description: 'Adds a text layer to a face. Returns the layer with its id and measured size.',
  inputSchema: { ...Position, ...TextProps, ...Common },
}, tool(async (a) => text(await call('addLayer', { type: 'text', ...a }))));

mcp.registerTool('boxart_add_shape', {
  description: 'Adds a rectangle or ellipse to a face, optionally with a gradient, outline or rounded corners.',
  inputSchema: { ...Position, ...ShapeProps, ...Common },
}, tool(async (a) => text(await call('addLayer', a))));

mcp.registerTool('boxart_add_image', {
  description: 'Adds an image file (PNG, JPEG, WebP, GIF or SVG) to a face. Give w or h to size it, keeping its proportions; with neither, it fits within 60% of the face.',
  inputSchema: { ...Position, path: z.string().describe('Image file path'), w: z.number().optional(), h: z.number().optional(), ...Common },
}, tool(async ({ path, ...a }) => text(await call('addLayer', { type: 'image', dataUrl: dataUrl(path, IMAGE_TYPES), fileName: basename(path), ...a }))));

mcp.registerTool('boxart_update_layer', {
  description: 'Changes a layer, found by id or name. Any text, shape or common property may be set in props; face, x and y move it.',
  inputSchema: {
    id: z.string().describe('Layer id or name'),
    ...Position,
    props: z.record(z.string(), z.any()).optional().describe('Properties to change, e.g. {"text": "New", "color": "#c00", "size": 32}'),
  },
}, tool(async ({ id, props, ...pos }) => text(await call('updateLayer', id, { ...props, ...pos }))));

mcp.registerTool('boxart_remove_layer', {
  description: 'Removes a layer, found by id or name.',
  inputSchema: { id: z.string() },
}, tool(async ({ id }) => (await call('removeLayer', id), text(`Removed ${id}.`))));

mcp.registerTool('boxart_arrange_layer', {
  description: 'Moves a layer in the stacking order. Later layers are drawn over earlier ones.',
  inputSchema: { id: z.string(), to: z.enum(['front', 'back', 'forward', 'backward']) },
}, tool(async ({ id, to }) => (await call('arrangeLayer', id, to), text(`Moved ${id} ${to}.`))));

mcp.registerTool('boxart_add_font', {
  description: 'Adds a font file (TTF, OTF, WOFF or WOFF2) to the project under a family name, for use as a text layer\'s font. The font is embedded in saved projects.',
  inputSchema: { path: z.string(), family: z.string() },
}, tool(async ({ path, family }) => text(`Font "${await call('addFont', dataUrl(path, FONT_TYPES), family, basename(path))}" added.`)));

mcp.registerTool('boxart_set_scene', {
  description: [
    'Changes the scene: lighting, environment, backdrop, tabletop, background, pose, look and render settings. Objects are merged into the current settings.',
    'camera: {position:[x,y,z] m, target:[x,y,z] m, focal mm, fStop (0 = no depth of field), blades}. Prefer boxart_set_camera_view.',
    'pose: {orientation: upright|lying, yaw deg}. look: {exposure EV, toneMapping: agx|aces|neutral, vignette 0–1, whiteBalance K, tint −100–100}.',
    'environment: {mode: polyhaven|studio|none, intensity, rotation deg}. backdrop: {type: sweep|floor|none, color, roughness}. surface: {type: none|texture}.',
    'background: {mode: color|environment|transparent|photo, color, blur, bokeh, envBlur}. render: {width, height, samples, bounces, format: png|jpeg, denoise 0–1, engine: path|raster}.',
    'lights: full array of {name, enabled, azimuth, elevation, distance m, width m, height m, intensity, kelvin}; or use lightingPreset.',
    'boxTexture: a Poly Haven texture over the whole box, or null.',
  ].join(' '),
  inputSchema: {
    lightingPreset: z.string().optional().describe('softbox, catalogue, contrast, overhead, daylight, window, hard or lowkey'),
    hdri: z.string().optional().describe('Bundled studio HDRI id, e.g. studio_small_09; see boxart_options'),
    surfaceTexture: z.string().optional().describe('Bundled tabletop texture id, e.g. oak_veneer_01; sets the surface to that texture'),
    backgroundPhotoPath: z.string().optional().describe('Image file to use as a lens-blurred background photograph'),
    camera: z.record(z.string(), z.any()).optional(),
    pose: z.record(z.string(), z.any()).optional(),
    look: z.record(z.string(), z.any()).optional(),
    environment: z.record(z.string(), z.any()).optional(),
    backdrop: z.record(z.string(), z.any()).optional(),
    surface: z.record(z.string(), z.any()).optional(),
    background: z.record(z.string(), z.any()).optional(),
    render: z.record(z.string(), z.any()).optional(),
    lights: z.array(z.record(z.string(), z.any())).optional(),
    boxTexture: z.record(z.string(), z.any()).nullable().optional(),
  },
}, tool(async ({ backgroundPhotoPath, lights, ...patch }) => {
  if (backgroundPhotoPath) patch.backgroundPhoto = dataUrl(backgroundPhotoPath, IMAGE_TYPES);
  if (lights) patch.lights = lights.map((l, i) => ({ id: `light_${i}_${Date.now().toString(36)}`, name: `Light ${i + 1}`, enabled: true, azimuth: -45, elevation: 35, distance: 0.9, width: 0.6, height: 0.8, intensity: 10, kelvin: 5600, ...l }));
  const s = await call('setScene', patch);
  return text({ lights: s.lights, environment: s.environment, backdrop: s.backdrop, surface: s.surface, background: s.background, camera: s.camera, pose: s.pose, look: s.look, render: s.render });
}));

mcp.registerTool('boxart_set_camera_view', {
  description: 'Aims the camera at the middle of the box from a direction. Azimuth 0 faces the front; positive values move round to the right side (about 35 shows the front and right side). Values not given keep the current view.',
  inputSchema: {
    azimuth: z.number().optional().describe('Degrees round from the front'),
    elevation: z.number().optional().describe('Degrees above the centre of the box'),
    distance: z.number().optional().describe('Metres from the centre of the box (default view is about 0.7)'),
    focal: z.number().optional().describe('Lens focal length, mm full-frame equivalent'),
    fStop: z.number().optional().describe('Aperture for depth of field; 0 turns it off'),
  },
}, tool(async (o) => text(await call('setCameraView', o))));

mcp.registerTool('boxart_preview', {
  description: 'Shows a quick look at the design without saving a file: the folded box rendered by the real-time engine at a small size, or the flat net.',
  inputSchema: {
    view: z.enum(['box', 'net']).optional().describe('box (default) or net'),
    size: z.number().optional().describe('Longest side in pixels (default 900)'),
  },
}, tool(async ({ view = 'box', size = 900 }) => {
  if (view === 'net') {
    const r = await call('print', 72, size);
    return { content: [image(r.preview)] };
  }
  const { render } = await call('summary');
  const k = size / Math.max(render.width, render.height);
  try {
    const r = await call('render', { engine: 'raster', width: Math.round(render.width * k), height: Math.round(render.height * k), format: 'jpeg', previewSize: size });
    return { content: [image(r.preview), { type: 'text', text: `Rendered in ${r.seconds} s.` }] };
  } finally {
    await call('setScene', { render });
  }
}));

mcp.registerTool('boxart_render', {
  description: `Renders the folded box to an image file and shows a preview. The path tracer (engine "path") is photorealistic but slow: minutes at full size and 1024 samples; "raster" takes seconds. Settings given here are kept in the project. Without a path the image goes to ${OUT_DIR}.`,
  inputSchema: {
    path: z.string().optional().describe('Output file (.png or .jpg)'),
    engine: z.enum(['path', 'raster']).optional(),
    width: z.number().int().optional(),
    height: z.number().int().optional(),
    samples: z.number().int().optional().describe('Path tracer samples per pixel: 128 draft, 512 good, 1024 high, 2048 final'),
    bounces: z.number().int().optional(),
    denoise: z.number().min(0).max(1).optional(),
  },
}, tool(async ({ path, ...o }) => {
  const ext = path ? extname(path).toLowerCase() : '';
  const format = ext === '.jpg' || ext === '.jpeg' ? 'jpeg' : ext === '.png' ? 'png' : undefined;
  const r = await call('render', { ...o, ...(format && { format }), previewSize: 1024 });
  const { name, render } = await call('summary');
  const file = writeDataUrl(r.image, path ?? join(OUT_DIR, `${slug(name)}-${r.width}x${r.height}.${render.format === 'jpeg' ? 'jpg' : 'png'}`));
  return { content: [image(r.preview), { type: 'text', text: `Saved ${file} (${r.width} × ${r.height}, ${r.engine}, ${r.seconds} s).` }] };
}));

mcp.registerTool('boxart_render_net', {
  description: `Exports the flat print file: the six-face net with 3 mm bleed, as a PNG at the given resolution, and shows a preview. Without a path it goes to ${OUT_DIR}.`,
  inputSchema: { path: z.string().optional(), dpi: z.number().optional().describe('Default 300') },
}, tool(async ({ path, dpi = 300 }) => {
  const r = await call('print', dpi, 1200);
  const { name } = await call('summary');
  const file = writeDataUrl(r.image, path ?? join(OUT_DIR, `${slug(name)}-print-${dpi}dpi.png`));
  return { content: [image(r.preview), { type: 'text', text: `Saved ${file} (${r.width} × ${r.height} px at ${dpi} dpi).` }] };
}));

await mcp.connect(new StdioServerTransport());
log('ready');
