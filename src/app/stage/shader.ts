// The light itself: beams through haze, colour flooding in from the sides, a glow on the floor. Drawn
// as one picture that is laid over the stage and adds to what is under it.

import { FIXTURES } from '../../core/rig'

/** One triangle that covers the whole canvas. */
export const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

export const FRAGMENT = `#version 300 es
precision highp float;

uniform vec2 uRes;
// Seconds the haze has drifted.
uniform float uTime;
// Height of the lamps and of the front edge of the floor, 0 at the top .. 1 at the bottom.
uniform float uTruss;
uniform float uFloor;
// Left, top, right, bottom of the screen behind the stage and of the picture on it, 0..1.
uniform vec4 uWall;
uniform vec4 uPicture;
// Per lamp: place on the truss -1..1, angle from straight down, width, brightness.
uniform vec4 uBeam[${FIXTURES}];
uniform vec3 uColor[${FIXTURES}];
uniform float uWash;
uniform float uFloorGlow;
uniform float uHouse;

out vec4 outColor;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

// Haze is what makes a beam visible at all; where it is thin, the beam is too.
float haze(vec2 p) {
  float sum = 0.0;
  float weight = 0.5;
  for (int i = 0; i < 3; i++) {
    sum += weight * noise(p);
    p = p * 2.03 + vec2(17.0, 9.0);
    weight *= 0.5;
  }
  return sum;
}

// 1 inside the rectangle, 0 outside, with a soft edge.
float inside(vec2 uv, vec4 rect, float soft) {
  vec2 a = smoothstep(rect.xy - soft, rect.xy + soft, uv);
  vec2 b = 1.0 - smoothstep(rect.zw - soft, rect.zw + soft, uv);
  return a.x * a.y * b.x * b.y;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  uv.y = 1.0 - uv.y;
  float aspect = uRes.x / uRes.y;
  vec2 p = vec2(uv.x * aspect, uv.y);
  float fog = 0.4 + 1.1 * haze(p * vec2(2.2, 3.0) + vec2(uTime * 0.05, -uTime * 0.03));

  vec3 light = vec3(0.0);
  for (int i = 0; i < ${FIXTURES}; i++) {
    vec4 beam = uBeam[i];
    if (beam.w < 0.003) continue;
    vec2 origin = vec2((beam.x * 0.5 + 0.5) * aspect, uTruss);
    vec2 dir = vec2(sin(beam.y), cos(beam.y));
    vec2 v = p - origin;
    float along = dot(v, dir);
    float across = abs(v.x * dir.y - v.y * dir.x);
    // A cone: narrow and bright at the lamp, wider and fainter with distance.
    float width = 0.006 + beam.z * max(along, 0.0);
    float spread = (across * across) / (width * width);
    // The bright core of the beam, and round it the haze it lights up.
    float cone = (exp(-spread) + 0.2 * exp(-spread / 9.0)) * smoothstep(-0.005, 0.03, along) * exp(-along * 0.85) * min(0.06 / (width + 0.02), 1.8);
    float lens = exp(-dot(v, v) / 0.00035) * 1.6;
    light += uColor[i] * beam.w * (cone * fog + lens);
  }

  // Colour flooding in from the upper corners, in the colours of the outermost lamps.
  vec2 left = p - vec2(0.0, uTruss);
  vec2 right = p - vec2(aspect, uTruss);
  light += (uColor[0] * exp(-length(left) * 1.7) + uColor[${FIXTURES - 1}] * exp(-length(right) * 1.7)) * uWash * 0.6 * fog;

  // Where the beams land: a glow along the front of the floor.
  float floorBand = smoothstep(uFloor - 0.1, uFloor + 0.04, uv.y) * (1.0 - smoothstep(uFloor + 0.04, 1.05, uv.y) * 0.7);
  light += mix(uColor[2], uColor[${FIXTURES - 3}], uv.x) * floorBand * uFloorGlow * 0.4 * fog;

  // The plain light of the hall between songs.
  light += vec3(1.0, 0.93, 0.82) * uHouse * 0.09 * exp(-uv.y * 2.4);

  // In front of the screen the light is held back, so that the picture and the words stay clear.
  light *= mix(1.0, 0.64, inside(uv, uWall, 0.012)) * mix(1.0, 0.5, inside(uv, uPicture, 0.02));

  light = 1.0 - exp(-light * 1.6);
  // A little noise hides the steps a smooth gradient would otherwise show.
  light += (hash(gl_FragCoord.xy + fract(uTime)) - 0.5) / 255.0;
  light = max(light, 0.0);
  // Almost no opacity of its own: the canvas adds its light to the stage instead of covering it.
  outColor = vec4(light, max(light.r, max(light.g, light.b)) * 0.25);
}`
