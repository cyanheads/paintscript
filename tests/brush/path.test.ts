import { expect, it } from 'vitest';
import { length2D } from '../../src/brush/path.js';

it('preserves the original brush sampling distance on both runtimes', () => {
  // Both V8 Math.hypot and separately rounded squares give 0.5385164807134505.
  expect(length2D(0.5, 0.2)).toBe(0.5385164807134504);
  expect(length2D(-0.2, 0.5)).toBe(0.5385164807134504);
});

it('distinguishes coincident points from deltas whose squares underflow', () => {
  const unit = 2 ** -700;
  expect(length2D(0, 0)).toBe(0);
  expect(length2D(3 * unit, 4 * unit)).toBe(5 * unit);
});
