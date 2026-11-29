import { expect, it } from 'vitest';
import { OutsideOrbit, outsideCamera, pinhole, backProject, shellRadius } from './outside';

const dot = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i], 0);

it('aims an orthonormal orbit camera at the median depth, with the source camera still in front', () => {
  for (const yaw of [-0.4, 0, 0.4]) {
    const pose = outsideCamera(3, yaw, 8 * Math.PI / 180);
    const centre = [0, 0, 3].map((value, i) => value - pose.eye[i]);
    expect(dot(centre, pose.right)).toBeCloseTo(0);
    expect(dot(centre, pose.up)).toBeCloseTo(0);
    expect(dot(centre, pose.forward)).toBeGreaterThan(0);
    for (const axis of [pose.right, pose.up, pose.forward]) expect(dot(axis, axis)).toBeCloseTo(1);
    expect(dot(pose.right, pose.up)).toBeCloseTo(0); expect(dot(pose.up, pose.forward)).toBeCloseTo(0);
    expect(dot(pose.eye.map(value => -value), pose.forward)).toBeGreaterThan(0);
  }
});

it('uses the source pinhole aspect, with a 90 degree horizontal FOV spanning x=+-z', () => {
  const [x, y] = pinhole(90, 2);
  expect(x).toBeCloseTo(1); expect(y).toBeCloseTo(0.5);
  expect(3 * x).toBeCloseTo(3); expect(3 * y).toBeCloseTo(1.5);
});

it('back-projects a synthetic wall to one plane within 1cm across the frame', () => {
  const tan = pinhole(72, 16 / 9), wallZ = 8;
  for (let y = 0; y <= 8; y++) for (let x = 0; x <= 16; x++) {
    const uv = [x / 16, y / 8];
    // SyntheticScene normalizes this ray, then ray/plane intersection gives t.
    const length = Math.hypot((2 * uv[0] - 1) * tan[0], (2 * uv[1] - 1) * tan[1], 1);
    const range = wallZ * length;
    expect(Math.abs(backProject(uv, range, tan, true)[2] - wallZ)).toBeLessThan(0.01);
    expect(backProject(uv, wallZ, tan, false)[2]).toBe(wallZ); // axial camera/video path
  }
  expect(backProject([0, 0], wallZ * Math.hypot(tan[0], tan[1], 1), tan, false)[2]).toBeGreaterThan(wallZ + 0.01);
});

it('holds a dragged view for five seconds then eases back to the twelve-second swing', () => {
  const orbit = new OutsideOrbit();
  expect(orbit.angles(0).yaw).toBeCloseTo(0);
  expect(orbit.angles(3000).yaw).toBeCloseTo(25 * Math.PI / 180);
  orbit.begin(3000); orbit.drag(40, -20, 3000);
  const manual = orbit.angles(3000);
  expect(orbit.angles(7999)).toEqual(manual);
  expect(orbit.angles(9000).yaw).toBeCloseTo(-25 * Math.PI / 180);
  expect(orbit.angles(9000).pitch).toBeCloseTo(8 * Math.PI / 180);
});

it('places the outgoing shell at c times its age, and hides it for real light/no flash', () => {
  expect(shellRadius(1 / 1.4, 2)).toBeCloseTo(2.8);
  expect(shellRadius(0, 2)).toBe(0); expect(shellRadius(1 / 1.4, Infinity)).toBe(0);
  expect(shellRadius(1 / 1.4, -1)).toBe(0); expect(shellRadius(1 / 1.4, 60)).toBe(0);
});
