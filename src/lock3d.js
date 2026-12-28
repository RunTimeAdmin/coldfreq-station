// Draws the lock: a steel cylinder with five numbered rings, on one shader and no library, since this page holds people's keys.
// ringAt(i) gives where ring i sits, as fractions of the canvas width.
const RADIUS = 1, RING = 0.62, GAP = 0.04, CAP = 0.46, PITCH = 0.1;
const DISTANCE = 7, FOCAL = 5.2;
export const ASPECT = 2.1;
const ringX = (i) => (i - 2) * (RING + GAP);
const toScreen = (x) => 0.5 + (x * FOCAL) / (DISTANCE - RADIUS) / ASPECT / 2;
export const ringAt = (i) => ({ left: toScreen(ringX(i) - (RING + GAP) / 2), width: toScreen(ringX(i) + (RING + GAP) / 2) - toScreen(ringX(i) - (RING + GAP) / 2) });

const VERTEX = `#version 300 es
in vec2 at; out vec2 uv;
void main() { uv = at; gl_Position = vec4(at, 0., 1.); }`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 uv; out vec4 color;
uniform float turn[5]; uniform float open; uniform float pixel; uniform float hot;
uniform sampler2D digits;
const float TAU = 6.2831853;

float drum(vec3 p, float x, float width, float radius, float round) {
  vec2 d = abs(vec2(p.x - x, length(p.yz))) - vec2(width * .5, radius) + round;
  return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - round;
}
float capShift() { return open * .5; }
// Returns distance and which part: 0 to 4 rings, 5 left cap, 6 right cap, 7 core.
vec2 scene(vec3 p) {
  vec2 best = vec2(1e3, 0.);
  for (int i = 0; i < 5; i++) {
    float d = drum(p, (float(i) - 2.) * ${(RING + GAP).toFixed(3)}, ${RING.toFixed(3)}, ${RADIUS.toFixed(3)}, .045);
    if (d < best.x) best = vec2(d, float(i));
  }
  float edge = ${(2.5 * (RING + GAP) + CAP / 2).toFixed(3)};
  float left = drum(p, -edge, ${CAP.toFixed(3)}, 1.09, .1);
  float right = drum(p, edge + capShift(), ${CAP.toFixed(3)}, 1.09, .1);
  float core = drum(p, capShift() * .5, 2. * edge + capShift(), .8, .02);
  if (left < best.x) best = vec2(left, 5.);
  if (right < best.x) best = vec2(right, 6.);
  if (core < best.x) best = vec2(core, 7.);
  return best;
}
vec3 normalAt(vec3 p) {
  vec2 e = vec2(.0015, -.0015);
  return normalize(e.xyy * scene(p + e.xyy).x + e.yyx * scene(p + e.yyx).x + e.yxy * scene(p + e.yxy).x + e.xxx * scene(p + e.xxx).x);
}
// A dark room with a wide lamp above, a thin one behind the viewer and pale paper below.
vec3 room(vec3 d) {
  vec3 c = mix(vec3(.10, .14, .20), vec3(.34, .43, .52), smoothstep(-.9, .8, d.y));
  c += vec3(1.25, 1.22, 1.15) * smoothstep(.42, .62, d.y) * smoothstep(1., .82, d.y) * smoothstep(1., .3, abs(d.x));
  c += vec3(.55, .62, .70) * smoothstep(.10, .0, abs(d.y - .08)) * smoothstep(.2, .9, d.z);
  c += vec3(.30, .36, .42) * smoothstep(-.45, -.8, d.y);
  return c;
}
float grain(float n) { return fract(sin(n * 91.17) * 43758.55); }

void main() {
  float s = sin(${PITCH.toFixed(3)}), k = cos(${PITCH.toFixed(3)});
  mat3 tilt = mat3(1., 0., 0., 0., k, -s, 0., s, k);
  vec3 from = tilt * vec3(open * .22, 0., ${DISTANCE.toFixed(1)});
  vec3 ray = tilt * normalize(vec3(uv.x * ${ASPECT.toFixed(2)}, uv.y, -${FOCAL.toFixed(2)}));
  float t = ${(DISTANCE - 1.6).toFixed(1)}, near = 1.; vec2 hit = vec2(1.);
  for (int i = 0; i < 70; i++) {
    hit = scene(from + ray * t);
    near = min(near, hit.x / t);
    if (hit.x < .0008 || t > 9.) break;
    t += hit.x * .95;
  }
  // Soft edges: a ray that just missed still counts for part of the pixel.
  float cover = 1. - smoothstep(0., pixel, near);
  if (cover <= 0.) { color = vec4(0.); return; }
  vec3 p = from + ray * t, n = normalAt(p);
  float part = hit.y, angle = atan(p.y, p.z), out_ = length(p.yz);
  vec3 radial = vec3(0., normalize(p.yz));
  vec3 metal = vec3(.80, .84, .88); float ink = 0., red = 0., shade = 1., paint = 0.;

  if (part < 4.5) {
    int i = int(part + .5);
    float x = (p.x - (part - 2.) * ${(RING + GAP).toFixed(3)}) / ${RING.toFixed(3)};
    float value = turn[i] - angle / (TAU / 10.);
    float cell = floor(value + .5), down = value - cell;
    float face = smoothstep(.93, .975, out_) * step(abs(x), .46);
    // The numbers are cut into the steel, so their edges catch the light.
    vec2 q = vec2((mod(cell, 10.) + clamp(x + .5, .01, .99)) / 10., down + .5);
    vec2 qx = dFdx(vec2(x, down)), qy = dFdy(vec2(x, down));
    vec2 gx = vec2(qx.x / 10., qx.y), gy = vec2(qy.x / 10., qy.y);
    if (abs(qx.y) + abs(qy.y) > .5) { gx = gy = vec2(0.); }
    ink = textureGrad(digits, q, gx, gy).r * face;
    float above = textureGrad(digits, q + vec2(0., -.018), gx, gy).r * face;
    float cut = smoothstep(.035, .0, abs(abs(down) - .5)) * step(.33, abs(x)) * face;
    n = normalize(n + vec3(0., 1., 0.) * (above - ink) * .9);
    ink = max(ink, cut * .75);
    // Turned on a lathe: fine lines around the ring.
    metal *= .95 + .08 * grain(floor(x * 60.));
    shade = mix(.62, 1., smoothstep(.5, .40, abs(x)));
  } else if (part < 6.5) {
    float ridge = sin(angle * 46.);
    float grip = smoothstep(1.03, 1.08, out_);
    n = normalize(n + cross(vec3(1., 0., 0.), radial) * ridge * .55 * grip);
    metal = vec3(.30, .38, .50);
    shade = 1. - .25 * grip * smoothstep(0., -1., ridge);
    red = smoothstep(.05, .035, abs(angle)) * grip;
  } else {
    metal = vec3(.75, .16, .09); paint = 1.;
  }
  vec3 back = reflect(ray, n);
  // Brushed metal smears reflections around the cylinder.
  vec3 light = (room(back) * 2. + room(normalize(back + vec3(.0, .16, .0))) + room(normalize(back - vec3(.0, .16, .0)))) * .25;
  float facing = max(dot(n, -ray), 0.);
  vec3 c = metal * light * (1. + .5 * pow(1. - facing, 4.)) * shade;
  c += metal * .16 * max(dot(n, normalize(vec3(-.3, .8, .6))), 0.);
  if (paint > .5) c = metal * (.35 + .75 * max(dot(n, normalize(vec3(-.2, .7, .7))), 0.)) + light * .08;
  c = mix(c, vec3(.035, .06, .12), ink * .94);
  c = mix(c, vec3(.86, .16, .08), red);
  // The row that counts stays bright and the rest falls away.
  if (part < 4.5) c *= mix(1., .55, smoothstep(.30, 1.05, abs(angle)));
  if (hot > -.5 && abs(part - hot) < .1) c *= 1.12;
  c = c / (c + .55) * 1.42;
  color = vec4(pow(clamp(c, 0., 1.), vec3(.88)) * cover, cover);
}`;

function digitSheet() {
  const size = 160;
  const canvas = Object.assign(document.createElement('canvas'), { width: size * 10, height: size });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, size);
  Object.assign(ctx, { fillStyle: '#fff', textAlign: 'center', textBaseline: 'alphabetic', font: `${size * 0.8}px Mono, monospace` });
  for (let i = 0; i < 10; i++) {
    const { actualBoundingBoxAscent: up, actualBoundingBoxDescent: down } = ctx.measureText(String(i));
    ctx.fillText(String(i), size * (i + 0.5), size / 2 + (up - down) / 2);
  }
  return canvas;
}

// Returns { draw({ turn, open, hot }) }, or null when this browser can't do it. lost() is called if the graphics card gives up later.
export async function lock3d(canvas, lost) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, 'at');
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  await document.fonts.load('100px Mono', '0123456789').catch(() => {});
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, digitSheet());
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const at = Object.fromEntries(['turn', 'open', 'pixel', 'hot'].map((name) => [name, gl.getUniformLocation(program, name)]));
  canvas.addEventListener('webglcontextlost', lost);
  return {
    draw({ turn, open, hot }) {
      // Two dots for each of the page's, whatever the screen, so edges stay smooth.
      const width = Math.round(canvas.clientWidth * 2);
      if (!width) return;
      const height = Math.round(width / ASPECT);
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
      gl.viewport(0, 0, width, height);
      gl.uniform1fv(at.turn, turn);
      gl.uniform1f(at.open, open);
      gl.uniform1f(at.hot, hot);
      gl.uniform1f(at.pixel, 2 / height / FOCAL);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
