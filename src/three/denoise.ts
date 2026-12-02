/**
 * Edge-preserving noise reduction for finished renders: a bilateral filter run on the GPU with
 * WebGL2. Each pixel is averaged with its neighbours, weighted both by distance and by how
 * similar their colours are, so flat areas are smoothed while edges, type and print detail keep
 * their contrast. It is a fixed mathematical filter; no learned model is involved.
 */

const VERT = `#version 300 es
in vec2 p;
out vec2 uv;
void main() {
  uv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D src;
uniform float sigma;      // spatial spread in pixels
uniform float threshold;  // colour difference treated as an edge
uniform int radius;
in vec2 uv;
out vec4 outColor;
void main() {
  ivec2 size = textureSize(src, 0);
  ivec2 c = ivec2(uv * vec2(size));
  vec4 centre = texelFetch(src, c, 0);
  float invS = 0.5 / (sigma * sigma);
  float invT = 0.5 / (threshold * threshold);
  vec4 sum = vec4(0.0);
  float wsum = 0.0;
  for (int y = -radius; y <= radius; y++) {
    for (int x = -radius; x <= radius; x++) {
      float d2 = float(x * x + y * y);
      if (d2 > float(radius * radius)) continue;
      ivec2 q = clamp(c + ivec2(x, y), ivec2(0), size - 1);
      vec4 s = texelFetch(src, q, 0);
      vec3 dc = s.rgb - centre.rgb;
      // alpha differences count as edges too, so transparent backgrounds stay clean
      float da = s.a - centre.a;
      float w = exp(-d2 * invS) * exp(-(dot(dc, dc) + da * da) * invT);
      sum += s * w;
      wsum += w;
    }
  }
  outColor = sum / wsum;
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? 'Shader error');
  return sh;
}

/**
 * Returns a filtered copy of `src`. `strength` runs from 0 (unchanged) to 1 (strong); the filter
 * radius and the colour difference it smooths across both grow with it.
 */
export function denoise(src: HTMLCanvasElement, strength: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = src.width;
  out.height = src.height;
  if (strength <= 0) {
    out.getContext('2d')!.drawImage(src, 0, 0);
    return out;
  }
  const glCanvas = document.createElement('canvas');
  glCanvas.width = src.width;
  glCanvas.height = src.height;
  const gl = glCanvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error('WebGL2 is not available for noise reduction.');

  const prog = gl.createProgram()!;
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'Link error');
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

  const sigma = 0.8 + strength * 2.7;
  gl.uniform1f(gl.getUniformLocation(prog, 'sigma'), sigma);
  gl.uniform1f(gl.getUniformLocation(prog, 'threshold'), 0.03 + strength * 0.27);
  gl.uniform1i(gl.getUniformLocation(prog, 'radius'), Math.ceil(sigma * 2));
  gl.uniform1i(gl.getUniformLocation(prog, 'src'), 0);
  gl.viewport(0, 0, src.width, src.height);
  // Draw in tiles so very large renders do not trip the GPU watchdog.
  gl.enable(gl.SCISSOR_TEST);
  const T = 1024;
  for (let y = 0; y < src.height; y += T) {
    for (let x = 0; x < src.width; x += T) {
      gl.scissor(x, y, T, T);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.finish();
    }
  }

  out.getContext('2d')!.drawImage(glCanvas, 0, 0);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return out;
}

/**
 * Darkens the image towards its corners, as the fall-off of a real lens does. Only colour is
 * affected, so transparent backgrounds stay transparent.
 */
export function vignette(src: HTMLCanvasElement, amount: number): HTMLCanvasElement {
  if (amount <= 0) return src;
  const w = src.width;
  const h = src.height;
  const ctx = src.getContext('2d', { willReadFrequently: true })!;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const cx = w / 2;
  const cy = h / 2;
  const inv = 1 / Math.hypot(cx, cy);
  const k = 0.55 * amount;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const r = Math.hypot(x - cx, y - cy) * inv; // 0 at the centre, 1 in the corners
      const f = 1 - k * Math.pow(Math.max(0, (r - 0.35) / 0.65), 2);
      const i = (y * w + x) * 4;
      d[i] *= f;
      d[i + 1] *= f;
      d[i + 2] *= f;
    }
  }
  ctx.putImageData(img, 0, 0);
  return src;
}

// Holds GPU state that cannot be swapped in place, so a change to this module reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
