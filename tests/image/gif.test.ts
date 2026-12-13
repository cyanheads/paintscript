import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encodeGif } from '../../src/image/gif.js';

describe('encodeGif', () => {
  it('keeps the full playback time when a still exceeds the GIF delay field', async () => {
    const gif = await encodeGif(async (emit) => {
      const rgb = new Uint8Array(12);
      for (let i = 0; i < 656; i++) emit(rgb, 100, i === 655);
      return { width: 2, height: 2 };
    });
    const bytes = Buffer.from(gif.bytes);
    const control = Buffer.from([0x21, 0xf9, 4]);
    const first = bytes.indexOf(control);
    const second = bytes.indexOf(control, first + 1);
    expect(gif.frames).toBe(2);
    expect(bytes.readUInt16LE(first + 4)).toBe(65_500);
    expect(bytes.readUInt16LE(second + 4)).toBe(100);
    expect(gif.durationMs).toBe(656_000);
  });

  it('writes a looping GIF89a and merges identical consecutive frames', async () => {
    const gif = await encodeGif(async (emit) => {
      const rgb = new Uint8Array(16 * 8 * 3).fill(40);
      emit(rgb, 10, false);
      emit(rgb, 10, false);
      rgb.fill(220, 0, 8 * 3);
      emit(rgb, 10, true);
      return { width: 16, height: 8 };
    });
    expect(String.fromCharCode(...gif.bytes.subarray(0, 6))).toBe('GIF89a');
    expect(gif.bytes[gif.bytes.length - 1]).toBe(0x3b);
    expect(new TextDecoder().decode(gif.bytes).includes('NETSCAPE2.0')).toBe(true);
    expect(gif.frames).toBe(2);
    expect(gif.durationMs).toBe(300);
    // Original three-frame fixture, including the first frame's merged 20 cs delay.
    expect(createHash('sha256').update(gif.bytes).digest('hex')).toBe(
      'a97b37c494c58156abac9fa4e36470c21f492d45698b97ee2ddcfb121b1fc051',
    );
  });
});
