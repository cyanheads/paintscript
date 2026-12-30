import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PaintscriptError } from '../../src/errors.js';
import { decodePng, encodePng } from '../../src/image/png.js';

/** A one-row PNG from its raw bytes, with any chunks that go before the image data. Its CRCs are zero, which `decodePng` does not read. */
function oneRow(
  width: number,
  depth: number,
  colorType: number,
  row: number[],
  extra: Record<string, number[]> = {},
): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length);
    out.write(type, 4, 'latin1');
    out.set(data, 8);
    return out;
  };
  return Buffer.concat([
    Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', Uint8Array.from([0, 0, 0, width, 0, 0, 0, 1, depth, colorType, 0, 0, 0])),
    ...Object.entries(extra).map(([type, data]) => chunk(type, Uint8Array.from(data))),
    chunk('IDAT', deflateSync(Uint8Array.from([0, ...row]))),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

describe('PNG', () => {
  it('round-trips an RGB image', () => {
    const rgb = Uint8Array.from({ length: 7 * 5 * 3 }, (_, i) => (i * 37) & 0xff);
    const back = decodePng(encodePng({ width: 7, height: 5, rgb }));
    expect(back.width).toBe(7);
    expect(back.height).toBe(5);
    expect(Array.from(back.rgb)).toEqual(Array.from(rgb));
  });

  it('rejects bytes that are not a PNG', () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toThrow(PaintscriptError);
  });

  /** A PNG with its header's width and height (bytes 16–23) overwritten. */
  function withSize(png: Uint8Array, width: number, height: number): Uint8Array {
    const out = png.slice();
    const dv = new DataView(out.buffer);
    dv.setUint32(16, width);
    dv.setUint32(20, height);
    return out;
  }

  it('refuses an image larger than it reads', () => {
    const png = encodePng({ width: 2, height: 2, rgb: new Uint8Array(12) });
    expect(() => decodePng(withSize(png, 9000, 9000))).toThrow(
      expect.objectContaining({
        code: 'invalid_image',
        message: expect.stringMatching(/9000×9000 px, and at most 67108864 px/),
      }),
    );
  });

  it('rejects malformed IHDR chunks and invalid encodePng inputs with invalid_image', () => {
    const zeroIhdr = Uint8Array.from([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 73, 72, 68, 82, 0, 0, 0, 0,
    ]);
    expect(() => decodePng(zeroIhdr)).toThrow(expect.objectContaining({ code: 'invalid_image' }));
    const shortIhdr = Uint8Array.from([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 4, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 0,
    ]);
    expect(() => decodePng(shortIhdr)).toThrow(
      expect.objectContaining({
        code: 'invalid_image',
        message: expect.stringMatching(/malformed IHDR/),
      }),
    );
    expect(() => encodePng({ width: 10, height: 10, rgb: new Uint8Array(5) })).toThrow(
      expect.objectContaining({ code: 'invalid_image' }),
    );
    expect(() => encodePng({ width: 0, height: 10, rgb: new Uint8Array(0) })).toThrow(
      expect.objectContaining({ code: 'invalid_image' }),
    );
  });

  const PALETTE = { PLTE: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] };
  it.each([
    ['1-bit gray', oneRow(3, 1, 0, [0b01000000]), [0, 255, 0]],
    ['2-bit gray', oneRow(3, 2, 0, [0b00011100]), [0, 85, 255]],
    ['4-bit gray', oneRow(3, 4, 0, [0x0f, 0x10]), [0, 255, 17]],
    ['8-bit gray', oneRow(3, 8, 0, [0, 9, 255]), [0, 9, 255]],
    ['16-bit gray', oneRow(3, 16, 0, [0, 255, 9, 0, 255, 255]), [0, 9, 255]],
  ])('reads %s', (_, png, grays) => {
    expect(Array.from(decodePng(png).rgb)).toEqual(grays.flatMap((v) => [v, v, v]));
  });

  it.each([
    ['1-bit', oneRow(3, 1, 3, [0b01000000], PALETTE), [1, 2, 3, 4, 5, 6, 1, 2, 3]],
    ['2-bit', oneRow(3, 2, 3, [0b11000100], PALETTE), [10, 11, 12, 1, 2, 3, 4, 5, 6]],
    ['4-bit', oneRow(3, 4, 3, [0x20, 0x30], PALETTE), [7, 8, 9, 1, 2, 3, 10, 11, 12]],
    ['8-bit', oneRow(3, 8, 3, [2, 0, 3], PALETTE), [7, 8, 9, 1, 2, 3, 10, 11, 12]],
  ])('reads a %s palette', (_, png, rgb) => {
    expect(Array.from(decodePng(png).rgb)).toEqual(rgb);
  });

  it.each([
    ['gray', oneRow(2, 8, 0, [7, 200], { tRNS: [0, 7] }), [255, 255, 255, 200, 200, 200]],
    ['2-bit gray', oneRow(2, 2, 0, [0b01100000], { tRNS: [0, 1] }), [255, 255, 255, 170, 170, 170]],
    [
      'RGB',
      oneRow(2, 8, 2, [10, 20, 30, 10, 20, 31], { tRNS: [0, 10, 0, 20, 0, 30] }),
      [255, 255, 255, 10, 20, 31],
    ],
    [
      // the same high bytes, so only the full 16-bit sample tells the two pixels apart
      '16-bit RGB',
      oneRow(2, 16, 2, [1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 7], { tRNS: [1, 2, 3, 4, 5, 6] }),
      [255, 255, 255, 1, 3, 5],
    ],
  ])('shows the one color a %s image marks transparent as white', (_, png, rgb) => {
    expect(Array.from(decodePng(png).rgb)).toEqual(rgb);
  });

  it('rejects a bit depth its color type does not have', () => {
    expect(() => decodePng(oneRow(2, 4, 2, [0, 0, 0]))).toThrow(
      expect.objectContaining({
        code: 'invalid_image',
        message: expect.stringMatching(/bit depth 4 is not valid with color type 2/),
      }),
    );
  });

  it('never inflates past what the header describes', () => {
    const png = encodePng({ width: 400, height: 400, rgb: new Uint8Array(400 * 400 * 3) });
    expect(() => decodePng(withSize(png, 2, 2))).toThrow(
      expect.objectContaining({ code: 'invalid_image' }),
    );
  });
});
