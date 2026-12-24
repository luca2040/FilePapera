// The shaders of the smoke in the background, see simulation.js.
// Positions and speeds are measured in heights of the page, so that a circle stays a circle.
// The smoke has two colors: its amount of green is in x, of purple in y. The one made by what
// happens to the files is in z and w, because it's much more visible and disappears earlier

const SMOKE_PUFFS = 8;

const SMOKE_VERTEX_SHADER = `#version 300 es
out vec2 uv;
void main() {
  // One triangle that covers everything
  vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

const SMOKE_HEADER = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 uv;
out vec4 result;
uniform vec2 texel; // Size of a cell
uniform float aspect;
uniform float dt;
uniform float time;

vec2 toPosition(vec2 point) {
  return vec2(point.x * aspect, point.y);
}

float random(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(
    mix(random(cell), random(cell + vec2(1.0, 0.0)), f.x),
    mix(random(cell + vec2(0.0, 1.0)), random(cell + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float layeredNoise(vec2 p) {
  return noise(p) * 0.55 + noise(p * 2.1 + 7.3) * 0.3 + noise(p * 4.3 + 3.1) * 0.15;
}

// Thin lines that bend, like the smoke of a candle
float threads(vec2 p) {
  vec2 bend = vec2(layeredNoise(p * 0.9 + 4.7), layeredNoise(p * 0.9 + 13.1));
  float ridge = 1.0 - abs(2.0 * layeredNoise(p + bend * 2.2) - 1.0);
  return pow(ridge, 7.0);
}

// Distance from the line that the pointer covered in this frame
float lineDistance(vec2 p, vec4 line) {
  vec2 direction = line.zw - line.xy;
  float along = dot(p - line.xy, direction) / max(dot(direction, direction), 1e-8);
  return distance(p, line.xy + direction * clamp(along, 0.0, 1.0));
}
`;

// The clouds that come out of the elements of the page. puffs: x, y, radius, strength.
// puffShapes: 1 if it's purple, half of the width
const SMOKE_PUFF_UNIFORMS = `
uniform vec4 puffs[${SMOKE_PUFFS}];
uniform vec4 puffShapes[${SMOKE_PUFFS}];

float getPuff(int i, vec2 p) {
  vec2 away = p - puffs[i].xy;
  away.x -= clamp(away.x, -puffShapes[i].y, puffShapes[i].y);
  return puffs[i].w * exp(-dot(away, away) / (puffs[i].z * puffs[i].z));
}
`;

// The files that are being dragged are in the middle of a vortex. The point is relative to it
const SMOKE_VORTEX = `
float getVortexArea(vec2 point) {
  return exp(-dot(point, point) / 0.045);
}
`;

// The figure that the smoke takes, see figure.js. figure: x, y, size, and how visible it is
const SMOKE_FIGURE = `
uniform sampler2D figureShape;
uniform vec4 figure;

vec2 getFigurePoint(vec2 p) {
  return (p - figure.xy) / figure.z + 0.5;
}

float getFigureArea(vec2 p) {
  return smoothstep(0.62, 0.38, distance(p, figure.xy) / figure.z) * figure.w;
}
`;

const SMOKE_SHADERS = {
  copy: `
uniform sampler2D source;
void main() {
  result = texture(source, uv);
}`,

  curl: `
uniform sampler2D velocity;
void main() {
  float left = texture(velocity, uv - vec2(texel.x, 0.0)).y;
  float right = texture(velocity, uv + vec2(texel.x, 0.0)).y;
  float bottom = texture(velocity, uv - vec2(0.0, texel.y)).x;
  float top = texture(velocity, uv + vec2(0.0, texel.y)).x;
  result = vec4(0.5 * (right - left - top + bottom), 0.0, 0.0, 1.0);
}`,

  // Everything that moves the air
  forces: `${SMOKE_FIGURE}${SMOKE_PUFF_UNIFORMS}${SMOKE_VORTEX}
uniform sampler2D velocity;
uniform sampler2D curl;
uniform sampler2D dye;
uniform vec4 pointer;
uniform float pointerSize;
uniform vec2 pointerSpeed;
uniform float pull;
uniform float wind;
uniform float upload;

void main() {
  vec2 p = toPosition(uv);
  vec2 v = texture(velocity, uv).xy;

  // The small whirls are lost by a simulation with few cells: this makes them stronger
  float left = abs(texture(curl, uv - vec2(texel.x, 0.0)).x);
  float right = abs(texture(curl, uv + vec2(texel.x, 0.0)).x);
  float bottom = abs(texture(curl, uv - vec2(0.0, texel.y)).x);
  float top = abs(texture(curl, uv + vec2(0.0, texel.y)).x);
  vec2 slope = vec2(right - left, top - bottom);
  slope /= length(slope) + 1e-4;
  float still = getFigureArea(p);
  v += dt * 1.8 * (1.0 - still) * texture(curl, uv).x * vec2(slope.y, -slope.x);

  // A slow breeze, that never stops
  vec2 q = p * 2.3 + vec2(0.0, time * 0.05);
  float e = 0.05;
  float n = noise(q);
  vec2 breeze = vec2(noise(q + vec2(0.0, e)) - n, n - noise(q + vec2(e, 0.0))) / e;
  v += (breeze * 0.055 - v) * (1.0 - exp(-dt * 0.55));

  // The smoke is warm
  vec4 smoke = texture(dye, uv);
  v.y += dt * (0.05 * min(smoke.x + smoke.y, 2.0) + 0.05 * min(smoke.z + smoke.w, 2.0));
  v.y += dt * wind;

  float distanceToPointer = lineDistance(p, pointer) / pointerSize;
  float touched = exp(-distanceToPointer * distanceToPointer / 0.0022);
  v += pointerSpeed * touched * (1.0 - exp(-dt * 14.0)) * (1.0 - 0.7 * pull);

  // Around the files that are being dragged. It's a speed and not a force, or it would turn
  // faster and faster
  vec2 fromPointer = p - pointer.zw;
  float vortex = getVortexArea(fromPointer);
  vec2 turning = vec2(-fromPointer.y, fromPointer.x) * 1.9 * vortex;
  v += (turning - v) * (1.0 - exp(-dt * 5.0 * pull * vortex));

  // The uploads go up
  float flames = smoothstep(0.35, 0.75, noise(vec2(p.x * 5.0, time * 0.6)));
  float sway = noise(vec2(p.x * 4.0 + 9.0, p.y * 5.0 - time * 0.9)) - 0.5;
  v += dt * upload * exp(-uv.y * 6.0) * vec2(sway * 0.5, flames * 0.13);

  // Whirls, that open the puffs
  float puffed = 0.0;
  for (int i = 0; i < ${SMOKE_PUFFS}; i++) puffed += getPuff(i, p);
  vec2 whirls = vec2(noise(p * 13.0 + time), noise(p * 13.0 + 40.0 - time)) - 0.5;
  v += min(puffed, 2.0) * (whirls * 1.1 + vec2(0.0, 0.12));

  // The figure floats in still air
  v *= exp(-dt * 3.0 * still);

  float speed = length(v);
  result = vec4(v * min(1.0, 3.0 / max(speed, 1e-4)), 0.0, 1.0);
}`,

  divergence: `
uniform sampler2D velocity;
void main() {
  float left = texture(velocity, uv - vec2(texel.x, 0.0)).x;
  float right = texture(velocity, uv + vec2(texel.x, 0.0)).x;
  float bottom = texture(velocity, uv - vec2(0.0, texel.y)).y;
  float top = texture(velocity, uv + vec2(0.0, texel.y)).y;
  result = vec4(0.5 * (right - left + top - bottom), 0.0, 0.0, 1.0);
}`,

  pressure: `
uniform sampler2D pressure;
uniform sampler2D divergence;
void main() {
  float left = texture(pressure, uv - vec2(texel.x, 0.0)).x;
  float right = texture(pressure, uv + vec2(texel.x, 0.0)).x;
  float bottom = texture(pressure, uv - vec2(0.0, texel.y)).x;
  float top = texture(pressure, uv + vec2(0.0, texel.y)).x;
  result = vec4((left + right + bottom + top - texture(divergence, uv).x) * 0.25, 0.0, 0.0, 1.0);
}`,

  // Air can't be compressed: this is what makes it turn around things
  project: `
uniform sampler2D velocity;
uniform sampler2D pressure;
void main() {
  float left = texture(pressure, uv - vec2(texel.x, 0.0)).x;
  float right = texture(pressure, uv + vec2(texel.x, 0.0)).x;
  float bottom = texture(pressure, uv - vec2(0.0, texel.y)).x;
  float top = texture(pressure, uv + vec2(0.0, texel.y)).x;
  vec2 v = texture(velocity, uv).xy - 0.5 * vec2(right - left, top - bottom);
  result = vec4(v, 0.0, 1.0);
}`,

  moveVelocity: `
uniform sampler2D velocity;
void main() {
  vec2 v = texture(velocity, uv).xy;
  result = vec4(texture(velocity, uv - dt * v / vec2(aspect, 1.0)).xy, 0.0, 1.0);
}`,

  // Moves the smoke with the air, and adds the new one
  moveDye: `${SMOKE_FIGURE}${SMOKE_PUFF_UNIFORMS}${SMOKE_VORTEX}
uniform sampler2D velocity;
uniform sampler2D dye;
uniform vec4 pointer;
uniform float pointerSize;
uniform float pointerSmoke;
uniform float pull;
uniform float upload;

void main() {
  vec2 p = toPosition(uv);
  vec2 v = texture(velocity, uv).xy;
  vec2 origin = uv - dt * v / vec2(aspect, 1.0);
  vec4 all = texture(dye, origin);
  // Outside of the page the texture repeats its border, which would be an endless source. It
  // fades with the distance, because without any smoke the border would be a visible line
  all.zw *= exp(-25.0 * max(0.0, abs(origin.y - 0.5) - 0.5));
  vec2 smoke = all.xy * exp(-dt * (0.23 + 0.1 * uv.y));
  vec2 events = all.zw * exp(-dt * (0.7 + 0.9 * uv.y));

  // Thin clouds, more of them at the bottom
  float low = mix(0.3, 1.0, exp(-uv.y * 1.8));
  vec2 slow = vec2(time * 0.02, -time * 0.035);
  float side = layeredNoise(p * 0.8 + vec2(9.0, time * 0.02));
  float green = threads(p * 2.2 + slow) * smoothstep(0.42, 0.6, side);
  float purple = threads(p * 2.2 - slow.yx + 31.0) * smoothstep(0.58, 0.4, side);
  smoke += dt * low * 0.6 * vec2(green, purple * 1.2);

  float distanceToPointer = lineDistance(p, pointer) / pointerSize;
  float tint = 0.5 + 0.5 * sin(time * 0.45);
  smoke += dt * pointerSmoke * exp(-distanceToPointer * distanceToPointer / 0.0009) * vec2(1.0 - tint, tint);

  // The arms of the vortex around the files that are being dragged
  vec2 fromPointer = p - pointer.zw;
  float turn = atan(fromPointer.y, fromPointer.x) * 2.0 + length(fromPointer) * 26.0;
  float arms = smoothstep(-0.2, 1.0, cos(turn - time * 1.6)) * (0.4 + 1.2 * noise(p * 14.0));
  events.y += dt * pull * 4.5 * getVortexArea(fromPointer * 1.25) * arms;

  // While something is being uploaded, green smoke rises from the bottom
  float flames = threads(vec2(p.x * 3.2, p.y * 1.4 - time * 0.35));
  events.x += dt * upload * 3.0 * exp(-uv.y * 14.0) * (0.3 + flames);

  for (int i = 0; i < ${SMOKE_PUFFS}; i++) {
    float uneven = 0.4 + 1.2 * noise(p * 18.0 + float(i) * 7.0);
    events += getPuff(i, p) * uneven * vec2(1.0 - puffShapes[i].x, puffShapes[i].x);
  }

  // The borders of the figure move a little, like the ones of a cloud
  vec2 wave = vec2(noise(p * 9.0 + time * 0.35), noise(p * 9.0 + 20.0 - time * 0.3)) - 0.5;
  vec2 shape = texture(figureShape, getFigurePoint(p) + wave * 0.036).xy;
  float inside = layeredNoise(p * 7.0 + wave + vec2(0.0, -time * 0.12));
  vec2 target = shape * (0.25 + 1.5 * inside);
  smoke = mix(smoke, target, getFigureArea(p) * (1.0 - exp(-dt * 1.1)));

  result = min(vec4(smoke, events), 4.0);
}`,

  show: `
uniform sampler2D dye;
uniform vec3 background;
uniform float strength;
uniform float eventStrength;
const vec3 GREEN = vec3(0.36, 0.85, 0.12);
const vec3 PURPLE = vec3(0.64, 0.3, 1.0);

float getAmount(vec2 point) {
  return dot(texture(dye, point), vec4(1.0));
}

// Where the two colors meet, their average would be grey
vec3 getColor(vec2 smoke) {
  return mix(GREEN, PURPLE, smoothstep(0.3, 0.7, smoke.y / max(smoke.x + smoke.y, 1e-4)));
}

void main() {
  vec4 smoke = texture(dye, uv);

  // A light from above, to see the shape of the smoke
  vec2 slope = vec2(
    getAmount(uv + vec2(texel.x, 0.0)) - getAmount(uv - vec2(texel.x, 0.0)),
    getAmount(uv + vec2(0.0, texel.y)) - getAmount(uv - vec2(0.0, texel.y))
  );
  float light = 1.0 + clamp(dot(slope, vec2(0.35, -0.94)) * 3.0, -0.35, 0.5);

  vec3 color = getColor(smoke.xy) * (1.0 - exp(-(smoke.x + smoke.y) * 0.75)) * strength;
  color += getColor(smoke.zw) * (1.0 - exp(-(smoke.z + smoke.w) * 0.9)) * eventStrength;
  // Without some noise, on such dark colors the steps between them are visible
  float grain = (random(gl_FragCoord.xy + fract(time)) - 0.5) / 255.0;
  result = vec4(background + color * light + grain, 1.0);
}`,
};
