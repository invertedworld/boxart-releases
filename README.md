# Box Art Studio

A browser tool for designing carton artwork on a flat six-face net and producing photorealistic renders of the folded box. Everything runs locally on the GPU; no machine-learning models are used at any stage, including denoising.

**Box Art Studio runs in the browser at [invertedworld.github.io/boxart-releases](https://invertedworld.github.io/boxart-releases/).** It needs no installation, and projects are kept in the browser. The [user guide](https://invertedworld.github.io/boxart-releases/help/) contains a tutorial and a reference to every control.

## Running

```sh
npm install
npm run dev      # http://localhost:5173
npm run build    # static build in dist/
```

The hosted version is published on GitHub Pages by `.github/workflows/pages.yml` whenever `main` changes in the public repository, `invertedworld/boxart-releases`.

Path tracing requires WebGPU (current Chrome, Edge or Safari). Without WebGPU, the real-time view still works, but final rendering is unavailable.

## Structure

- `src/net.ts` lays out the six faces as a net (top above the front, bottom below the back) in millimetres.
- `src/editor/` contains the net editor: layer drawing, hit testing, snapping, guides, and alignment and distribution.
- `src/compose.ts` composites the layers into physically based texture maps: colour, roughness and metalness, clear coat, iridescence, and a normal map built from emboss/deboss layers, paper fibre and corrugation.
- `src/three/` holds the 3D scene: a rounded box whose UVs address the net texture, the studio sweep, surfaces and area lights.
  - `hifi.ts` is the real-time renderer: shadow-casting stand-ins for the area lights, screen-space bounce light, ambient occlusion and reflections, and frame accumulation that converges to soft area shadows while the view is still.
  - `viewport.ts` composites a progressive path trace over the output frame once the view is still.
  - `finalRender.ts` path traces the output image with `three-gpu-pathtracer` on its own canvas; `denoise.ts` and `lensBlur.ts` provide the non-AI noise filter, vignette and background-photo lens blur.
- `src/animation.ts` and `src/three/animationRender.ts` hold the camera animation: keyframes with move times, easing and pauses, rendered to MP4 (or WebM) with Mediabunny or to an animated GIF with gifenc, by the raster renderer or the path tracer.
- `src/editor/boxTexture.ts` lays a Poly Haven texture over the whole net, at its real-world size, with size, offset and rotation.
- `src/ui/` holds the React interface.

Projects are autosaved to IndexedDB, and can be saved to and opened from `.boxart.json` files, with images embedded.

The user guide is a static page in `public/help/`, opened by the Help button. `scripts/help-screenshots.mjs` retakes its screenshots from the built app in headless Chrome (`npm run build`, then `node scripts/help-screenshots.mjs`).

## MCP server

`mcp/server.mjs` is an MCP server that builds projects and renders them by running the app in headless Chrome with WebGPU, through the interface in `src/automation.ts` (installed when the page is opened with `?automation`). It serves `dist/`, rebuilding it when `src/` is newer. To install it:

```sh
npm install
cd mcp && npm install
claude mcp add --scope user boxart -- node "$PWD/server.mjs"
```

Images, print files and projects are written to `~/Desktop/Box Art/` unless a path is given (`BOXART_OUTPUT` changes the default; `BOXART_CHROME` points at another Chrome). [`mcp/README.md`](mcp/README.md) describes the tools, units and coordinates, and how to extend the server.

## Third-party assets

The wood surfaces in `public/textures/wood/` and the studio HDRIs in `public/hdri/` are 2K assets from [Poly Haven](https://polyhaven.com), released under CC0. Any other Poly Haven HDRI or texture can be chosen in the app's Poly Haven browser (`src/lib/polyhaven.ts`); it is downloaded from Poly Haven's public API on first use and kept in IndexedDB, and a project stores only its id and resolution. Textures tile at the real-world size Poly Haven records for each scan.

## Licence

Box Art Studio is released under the MIT licence; see [LICENSE](LICENSE).
