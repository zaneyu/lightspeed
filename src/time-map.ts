export interface ViewRect {
  width: number;
  height: number;
}

/** Map a pointer in the displayed, cover-cropped image to the source depth map. */
export function screenToUv(x: number, y: number, rect: ViewRect, imageAspect: number, mirror: boolean): { u: number; v: number } {
  const screenAspect = rect.width / rect.height;
  const scaleX = screenAspect > imageAspect ? 1 : screenAspect / imageAspect;
  const scaleY = screenAspect > imageAspect ? imageAspect / screenAspect : 1;
  const u = (x / rect.width - 0.5) * scaleX + 0.5;
  const v = (y / rect.height - 0.5) * scaleY + 0.5;
  return { u: mirror ? 1 - u : u, v };
}

/** Turbo polynomial copied from the time-map shader, returning 0–255 RGB. */
export function turboRgb(value: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, value));
  const x2 = x * x;
  const x3 = x2 * x;
  const x4 = x2 * x2;
  const x5 = x4 * x;
  const channel = (c: [number, number, number, number, number, number]) =>
    c[0] + c[1] * x + c[2] * x2 + c[3] * x3 + c[4] * x4 + c[5] * x5;
  return [
    channel([0.13572138, 4.61539260, -42.66032258, 132.13108234, -152.94239396, 59.28637943]),
    channel([0.09140261, 2.19418839, 4.84296658, -14.18503333, 4.27729857, 2.82956604]),
    channel([0.10667330, 12.64194608, -60.58204836, 110.36276771, -89.90310912, 27.34824973]),
  ].map(c => Math.round(Math.min(1, Math.max(0, c)) * 255)) as [number, number, number];
}

export function turboCss(value: number): string {
  return `rgb(${turboRgb(value).join(' ')})`;
}
