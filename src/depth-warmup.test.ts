import { describe, expect, it, vi } from 'vitest';
import { DepthWarmup } from './depth-warmup';
import { Renderer } from './renderer';

describe('startup dead zone', () => {
  it('requires two seconds as well as fifteen maps, then eases for one second', () => {
    const guard = new DepthWarmup();
    expect(guard.deadZone(0, 0.12)).toBe(0.6);
    for (let i = 0; i < 15; i++) guard.note(i * 50);
    expect(guard.deadZone(1999, 0.12)).toBe(0.6);
    expect(guard.deadZone(2000, 0.12)).toBe(0.6);
    expect(guard.deadZone(2500, 0.12)).toBeCloseTo(0.36);
    expect(guard.deadZone(3000, 0.12)).toBeCloseTo(0.12);
    expect(guard.deadZone(5000, 0.3)).toBeCloseTo(0.3);
  });

  it('waits for a slow fifteenth map, and resets completely on a new source epoch', () => {
    const guard = new DepthWarmup();
    for (let i = 0; i < 14; i++) guard.note(i * 100);
    expect(guard.deadZone(6000, 0.12)).toBe(0.6);
    guard.note(6000);
    expect(guard.deadZone(6000, 0.12)).toBe(0.6);
    expect(guard.deadZone(6500, 0.12)).toBeCloseTo(0.36);
    expect(guard.deadZone(7000, 0.12)).toBeCloseTo(0.12);
    guard.reset();
    expect(guard.deadZone(20_000, 0.12)).toBe(0.6);
    guard.note(20_000);
    expect(guard.deadZone(30_000, 0.12)).toBe(0.6);
  });
});

// GL command recorder: checks history-layer coverage/ownership, not real GPU output.
function recorder(upsampled: boolean, count = 3) {
  const gl = {
    TEXTURE0: 0, TEXTURE1: 1, TEXTURE_2D: 2, TEXTURE_2D_ARRAY: 3,
    RED: 4, HALF_FLOAT: 5, FRAMEBUFFER: 6, COLOR_ATTACHMENT0: 7,
    TRIANGLES: 8, RGBA: 9, UNSIGNED_BYTE: 10, UNPACK_FLIP_Y_WEBGL: 11,
    activeTexture: vi.fn(), bindTexture: vi.fn(), texSubImage3D: vi.fn(),
    texSubImage2D: vi.fn(), bindFramebuffer: vi.fn(), framebufferTextureLayer: vi.fn(),
    viewport: vi.fn(), useProgram: vi.fn(), uniform1i: vi.fn(), drawArrays: vi.fn(),
    getUniformLocation: vi.fn(), pixelStorei: vi.fn(), texImage2D: vi.fn(),
  };
  const renderer = Object.assign(Object.create(Renderer.prototype), {
    gl, upsampled, count, head: count - 1, pendingDepth: null,
    spec: { frameWidth: 4, frameHeight: 2, depthWidth: 2, depthHeight: 2, layers: 4 },
    depths: 'depths', frames: 'frames', src: 'colour', lowDepth: 'low', fbo: 'fbo',
  }) as Renderer;
  return { renderer, gl };
}

describe('first-map depth history fill', () => {
  it('uploads identical top-row-first maps to every raw depth layer, keeping colour history', () => {
    const { renderer, gl } = recorder(false);
    const depth = new Uint16Array([1, 2, 3, 4]);
    renderer.fillDepth(depth);
    expect(gl.texSubImage3D.mock.calls.map(call => call[4])).toEqual([0, 1, 2, 3]);
    for (const call of gl.texSubImage3D.mock.calls) expect(call.at(-1)).toBe(depth);
    expect(renderer.count).toBe(3);
    expect(renderer.bufferSeconds(1 / 30)).toBeCloseTo(2 / 30);
    expect(gl.texImage2D).not.toHaveBeenCalled();
    expect(gl.pixelStorei).not.toHaveBeenCalled();
  });

  it('upsamples the same first map into every depth layer with the current colour guide', () => {
    const { renderer, gl } = recorder(true);
    const depth = new Uint16Array([1, 2, 3, 4]);
    renderer.fillDepth(depth);
    expect(gl.texSubImage2D).toHaveBeenCalledOnce();
    expect(gl.texSubImage2D.mock.calls[0].at(-1)).toBe(depth);
    expect(gl.framebufferTextureLayer.mock.calls.map(call => [call[2], call[4]]))
      .toEqual([['depths', 0], ['depths', 1], ['depths', 2], ['depths', 3]]);
    expect(gl.drawArrays).toHaveBeenCalledTimes(4);
    expect(renderer.count).toBe(3);
  });

  it('defers a restored/empty renderer fill until a colour guide exists, and owns its copy', () => {
    const { renderer, gl } = recorder(true, 0);
    const first = new Uint16Array([1, 2, 3, 4]);
    renderer.fillDepth(first);
    first.fill(0);
    expect(gl.drawArrays).not.toHaveBeenCalled();
    renderer.pushFrame({} as TexImageSource, first);
    expect(gl.texImage2D).toHaveBeenCalledOnce();
    expect(gl.texSubImage2D.mock.calls[0].at(-1)).toEqual(new Uint16Array([1, 2, 3, 4]));
    expect(gl.drawArrays).toHaveBeenCalledTimes(6); // colour, four history layers, newest depth
    expect(renderer.count).toBe(1);
    expect(() => renderer.fillDepth(new Uint16Array(3))).toThrow('Wrong depth map size');
  });
});
