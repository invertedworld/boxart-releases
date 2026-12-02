/**
 * Lens blur for background photographs, run on the GPU with WebGL2.
 *
 * Out-of-focus light spreads over the shape of the lens aperture, so each output pixel gathers
 * from a disc (or a polygon, for a bladed aperture) rather than a Gaussian. Bright highlights are
 * weighted up before averaging, as they would be in linear light from a real scene, which turns
 * them into the distinct bokeh discs that a gentle blur alone does not produce.
 */

const VERT = `#version 300 es
in vec2 p;
out vec2 uv;
void main() {
  uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D src;
uniform float radius;     // in pixels
uniform float highlight;  // 0..1 bokeh highlight strength
uniform int blades;       // 0 = round aperture
uniform float rotation;
in vec2 uv;
out vec4 outColor;

const int SAMPLES = 400;
const float GOLDEN = 2.39996323;

vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }
vec3 toGamma(vec3 c) { return pow(max(c, 0.0), vec3(1.0 / 2.2)); }

// Distance scale that maps a circle onto a regular polygon with the given number of sides.
float polygon(float angle) {
  if (blades < 3) return 1.0;
  float seg = 6.2831853 / float(blades);
  float a = mod(angle - rotation, seg) - seg * 0.5;
  return cos(seg * 0.5) / cos(a);
}

void main() {
  vec2 size = vec2(textureSize(src, 0));
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  for (int i = 0; i < SAMPLES; i++) {
    float r = sqrt((float(i) + 0.5) / float(SAMPLES));
    float a = float(i) * GOLDEN;
    float d = r * radius * polygon(a);
    vec2 offset = vec2(cos(a), sin(a)) * d / size;
    vec3 c = toLinear(texture(src, uv + offset).rgb);
    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
    // Highlights dominate the average, as they do in the real, unclipped scene.
    float w = 1.0 + highlight * 40.0 * pow(lum, 4.0);
    sum += c * w;
    wsum += w;
  }
  outColor = vec4(toGamma(sum / wsum), 1.0);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? 'Shader error');
  return sh;
}

export interface LensBlurOptions {
  /** Blur radius as a fraction of the output width. */
  amount: number;
  /** 0..1 strength of bokeh highlights. */
  highlights: number;
  /** Aperture blades; 0 gives round bokeh. */
  blades: number;
}

/**
 * Scales `img` to cover a `width` x `height` frame (cropping as needed) and applies lens blur.
 */
export function lensBlur(img: CanvasImageSource & { width: number; height: number }, outWidth: number, outHeight: number, o: LensBlurOptions): HTMLCanvasElement {
  // Defocused light has no fine detail, so the blur runs at a reduced size that keeps the
  // radius near 24 pixels; this stays smooth at any amount and is quick even for 4K output.
  const radiusOut = o.amount * outWidth;
  const work = o.amount > 0 ? Math.min(1, 24 / Math.max(1, radiusOut)) : 1;
  const width = Math.max(1, Math.round(outWidth * work));
  const height = Math.max(1, Math.round(outHeight * work));
  const fitted = document.createElement('canvas');
  fitted.width = width;
  fitted.height = height;
  const fx = fitted.getContext('2d')!;
  const iw = (img as HTMLImageElement).naturalWidth || img.width;
  const ih = (img as HTMLImageElement).naturalHeight || img.height;
  const scale = Math.max(width / iw, height / ih);
  fx.imageSmoothingQuality = 'high';
  fx.drawImage(img, (width - iw * scale) / 2, (height - ih * scale) / 2, iw * scale, ih * scale);
  if (o.amount <= 0) return fitted; // work is 1 here, so this is already full size

  const glCanvas = document.createElement('canvas');
  glCanvas.width = width;
  glCanvas.height = height;
  const gl = glCanvas.getContext('webgl2', { preserveDrawingBuffer: true });
  if (!gl) return fitted;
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
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, fitted);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(gl.getUniformLocation(prog, 'src'), 0);
  gl.uniform1f(gl.getUniformLocation(prog, 'radius'), radiusOut * work);
  gl.uniform1f(gl.getUniformLocation(prog, 'highlight'), o.highlights);
  gl.uniform1i(gl.getUniformLocation(prog, 'blades'), o.blades);
  gl.uniform1f(gl.getUniformLocation(prog, 'rotation'), 0.3);
  gl.viewport(0, 0, width, height);
  // Tiles keep large renders within the GPU watchdog.
  gl.enable(gl.SCISSOR_TEST);
  const T = 1024;
  for (let y = 0; y < height; y += T)
    for (let x = 0; x < width; x += T) {
      gl.scissor(x, y, T, T);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.finish();
    }
  const out = document.createElement('canvas');
  out.width = outWidth;
  out.height = outHeight;
  const ox = out.getContext('2d')!;
  ox.imageSmoothingQuality = 'high';
  ox.drawImage(glCanvas, 0, 0, outWidth, outHeight);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return out;
}

// Holds GPU state that cannot be swapped in place, so a change to this module reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
