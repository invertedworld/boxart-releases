# Box Art MCP server

`server.mjs` is a Model Context Protocol server that lets an AI client such as Claude Code design box artwork and render it. It does not reimplement the renderer: it runs Box Art Studio itself in headless Chrome with WebGPU and drives it through the interface in [`src/automation.ts`](../src/automation.ts). Renders, print files and saved projects are therefore identical to those the app produces.

## How it works

1. On the first tool call, the server builds the app into `dist/` with Vite if any file in `src/`, `index.html` or `vite.config.ts` is newer than `dist/index.html`.
2. It serves `dist/` on a random port on `127.0.0.1` and opens `/?automation` in headless Chrome, using a temporary profile with `--enable-unsafe-webgpu`.
3. With `?automation` in the URL, `src/main.tsx` installs `window.boxartAutomation`, and the app skips the IndexedDB autosave, so automated sessions never overwrite the project open in a normal browser.
4. Each tool calls one method of `boxartAutomation` through Puppeteer. Images and fonts pass into the page as data URLs; rendered images come back as data URLs and are written to disk by the server.

The browser stays open between calls, so the current project persists for the life of the server process. The browser and its temporary profile are removed when the server exits.

## Requirements

- Node.js 20 or later.
- Google Chrome. The server looks for `/Applications/Google Chrome.app`; set `BOXART_CHROME` to use another Chrome or Chromium binary.
- The app's dependencies installed at the repository root (`npm install`), since the server runs the repository's own Vite to build the app.
- A GPU that Chrome exposes through WebGPU, for the path tracer. Without WebGPU the raster engine and the print file still work.

## Installation

```sh
npm install                 # at the repository root
cd mcp && npm install
claude mcp add --scope user boxart -- node "$PWD/server.mjs"
```

Any other MCP client can run the server over stdio with `node /path/to/boxart/mcp/server.mjs`.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `BOXART_OUTPUT` | `~/Desktop/Box Art` | Folder for renders, print files and projects saved without a path |
| `BOXART_CHROME` | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` | Chrome executable |

Diagnostic messages, including errors logged by the page, are written to standard error with the prefix `[boxart]`.

## Units and coordinates

- Box dimensions, layer positions and layer sizes are in millimetres.
- A layer's position is the position of its centre, measured from the top-left corner of the face it sits on, as the rulers in the app measure it. When `x` or `y` is omitted, the layer is centred on the face in that direction.
- The faces are `front`, `right`, `back`, `left`, `top` and `bottom`. The front is `width` × `height`; the sides are `depth` × `height`; the top and bottom are `width` × `depth`.
- Camera positions and light distances are in metres; angles are in degrees.
- Colours are CSS colour strings, such as `#1d1d1f`.
- Layers are found by id or by name wherever a tool takes `id`.

## Tools

### Projects

| Tool | Description |
| --- | --- |
| `boxart_options` | Lists the accepted values: faces, built-in fonts, board stocks, finishes, foils, lighting presets, bundled HDRIs and tabletop textures. |
| `boxart_new_project` | Starts a blank white 120 × 160 × 60 mm box with studio lighting, or the coffee box example with `example: true`. Replaces the current project. |
| `boxart_open_project` | Opens a `.boxart.json` file saved by the app or by this server. |
| `boxart_save_project` | Saves the project as `.boxart.json` with images and fonts embedded. Without a path, it saves over the last file opened or saved, or else to the output folder. |
| `boxart_get_project` | Returns the box, each face's size and colour, every layer with its face, face-relative position, size and bounds, and the lights, camera and render settings. |

### The box and its artwork

| Tool | Description |
| --- | --- |
| `boxart_set_box` | Sets the name, `width`, `height`, `depth`, `bevel`, board `stock`, `finish`, `shine`, `grain`, `wear` and `bulge`. Resizing uses the editor's own resize, so artwork stays on its faces. |
| `boxart_set_face_colours` | Sets face background colours individually, or with `all` for every face not given separately. |
| `boxart_add_text` | Adds a text layer: text, font, size in points, weight, italic, colour, alignment, line height, tracking and wrap width. |
| `boxart_add_shape` | Adds a rectangle or ellipse with a fill, an optional gradient (`fill2`, `gradientAngle`), an outline and rounded corners. |
| `boxart_add_image` | Adds a PNG, JPEG, WebP, GIF or SVG file. Giving `w` or `h` sizes it in proportion; with neither, it fits within 60% of the face. |
| `boxart_add_font` | Adds a TTF, OTF, WOFF or WOFF2 file under a family name for use by text layers. The font is embedded in saved projects. |
| `boxart_update_layer` | Changes any property of a layer through `props`, and moves it with `face`, `x` and `y`. |
| `boxart_remove_layer` | Removes a layer. |
| `boxart_arrange_layer` | Moves a layer to the `front` or `back` of the stacking order, or one step `forward` or `backward`. |

Every layer also accepts `name`, `rotation`, `opacity`, `visible`, `clip` (the face that clips it, or `null` to let it wrap across folds), `finish` (`ink`, `gloss`, `matte` or `foil`), `foil` and `foilRoughness`, and `relief` (`none`, `emboss` or `deboss`) with `reliefDepth`.

### Scene and camera

| Tool | Description |
| --- | --- |
| `boxart_set_scene` | Merges settings into the scene: `camera`, `pose`, `look`, `environment`, `backdrop`, `surface`, `background`, `render`, `lights` and `boxTexture`. The shortcuts `lightingPreset`, `hdri`, `surfaceTexture` and `backgroundPhotoPath` choose a preset or bundled asset by name, or a background photograph from a file. |
| `boxart_set_camera_view` | Aims the camera at the middle of the box by `azimuth` (0 faces the front; about 35 shows the front and right side), `elevation`, `distance`, `focal` length and `fStop`. Values not given keep the current view. |

### Output

| Tool | Description |
| --- | --- |
| `boxart_preview` | Returns a small image without saving a file: the folded box from the raster engine, or the flat net with `view: "net"`. The project's render settings are restored afterwards. |
| `boxart_render` | Renders the folded box to a PNG or JPEG file and returns a preview. `engine: "path"` uses the path tracer and takes minutes at full size; `"raster"` takes seconds. `samples` of 128, 512, 1024 and 2048 give draft, good, high and final quality. Settings given are kept in the project. |
| `boxart_render_net` | Exports the print file: the six-face net with 3 mm bleed as a PNG at the given `dpi` (default 300), with a preview. |

Errors, such as an unknown layer name or a missing file, are returned as tool errors with a message that names the problem.

## Typical session

1. `boxart_new_project` with a name, then `boxart_set_box` with the real carton dimensions, stock and finish.
2. `boxart_set_face_colours`, then `boxart_add_text`, `boxart_add_shape` and `boxart_add_image` for each face.
3. `boxart_preview` with `view: "net"` to check the layout, and with the default view to check the folded box.
4. `boxart_set_scene` and `boxart_set_camera_view` to set the lighting and composition.
5. `boxart_render` with the raster engine for a quick check, then with the path tracer for the final image.
6. `boxart_render_net` for the printer, and `boxart_save_project` to keep a copy that opens in the app.

## Extending the server

A new capability needs a method on the `api` object in `src/automation.ts` and a tool in `server.mjs` that calls it with `call('methodName', ...args)`. Arguments and return values must survive Puppeteer's serialisation, so they must be plain JSON, with files passed as data URLs. `dist/` is rebuilt automatically on the next server start after `src/` changes; an MCP client must restart the server to pick up changes to `server.mjs`.
