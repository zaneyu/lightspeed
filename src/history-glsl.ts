/** Shared legacy solver. Do not substitute the parked first-root search. */
export const HISTORY_GLSL = `
uniform sampler2DArray uDepths;
uniform int uHead;
uniform int uCount;
uniform int uLayers;
uniform float uDt;
uniform float uInvC;
uniform float uDepthScale;
uniform float uDepthLagFrames;
uniform float uFreezeFrames;
float gMaxK;

float layerOf(float k) {
  int i = uHead - int(k + 0.5);
  if (i < 0) i += uLayers;
  return float(i);
}
float depthAt(vec2 uv, float k) {
  return texture(uDepths, vec3(uv.x, 1.0 - uv.y, layerOf(max(k - uDepthLagFrames, 0.0)))).r * uDepthScale;
}
vec3 retardedAt(vec2 uv, float invC) {
  float framesPerMetre = invC / uDt;
  float z = depthAt(uv, 0.0);
  float k = 0.0;
  for (int i = 0; i < 3; i++) {
    k = clamp(z * framesPerMetre - uFreezeFrames, 0.0, gMaxK);
    z = depthAt(uv, k);
  }
  float wanted = z * framesPerMetre - uFreezeFrames;
  return vec3(clamp(wanted, 0.0, gMaxK), wanted, z);
}`;
