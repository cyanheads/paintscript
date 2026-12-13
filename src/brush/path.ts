/**
 * @fileoverview A stroke's path: a centripetal Catmull-Rom spline (or a polyline with
 * `corners`) through the control points, resampled at 1 px arc-length steps with the
 * pressure and unit tangent at each sample.
 * @module brush/path
 */

/** One resampled point: position, pressure, unit tangent, arc length from the start. */
export interface PathSample {
  p: number;
  s: number;
  tx: number;
  ty: number;
  x: number;
  y: number;
}

/** A control point: `[x, y]` or `[x, y, pressure]`. */
export type PathPoint = readonly number[];

interface ControlPoint {
  p: number;
  x: number;
  y: number;
}

/**
 * Length of a bounded canvas vector. Math.hypot rounds differently across engines,
 * enough to move a sample across a pixel boundary. Preserve the original journals'
 * rounding: square the larger component, then add the smaller square with one
 * rounding (as in a fused multiply-add) before taking the square root.
 */
export function length2D(x: number, y: number): number {
  const a = Math.max(Math.abs(x), Math.abs(y));
  const b = Math.min(Math.abs(x), Math.abs(y));
  if (b === 0) return a;
  // Subpixel deltas can be arbitrarily small. Scale by a power of two before squaring.
  if (a < 2 ** -500) return length2D(a * 2 ** 600, b * 2 ** 600) * 2 ** -600;

  const aa = a * a;
  const bb = b * b;
  const sum = aa + bb;
  const sumError = bb - (sum - aa);
  // Dekker split (2^27 + 1 for binary64) recovers the low bits lost in b * b.
  const split = (2 ** 27 + 1) * b;
  const hi = split - (split - b);
  const lo = b - hi;
  const squareError = hi * hi - bb + 2 * hi * lo + lo * lo;
  return Math.sqrt(sum + (sumError + squareError));
}

/** Linear interpolation of a coordinate from `a` at `ta` to `b` at `tb`, evaluated at `u`. */
function interp(a: number, b: number, ta: number, tb: number, u: number): number {
  return ((tb - u) * a + (u - ta) * b) / (tb - ta);
}

/** Centripetal knot interval (α = 0.5) between two points, floored so knots stay strictly increasing. */
function knotStep(a: ControlPoint, b: ControlPoint): number {
  return Math.max(1e-4, Math.sqrt(length2D(b.x - a.x, b.y - a.y)));
}

/** Resample a path at 1 px steps. Fewer than 2 samples come back for a path with no length. */
export function resamplePath(
  path: readonly PathPoint[],
  basePressure: number,
  corners: boolean,
): PathSample[] {
  const P: ControlPoint[] = [];
  for (const q of path) {
    const pt: ControlPoint = { x: q[0]!, y: q[1]!, p: q[2] ?? basePressure };
    const prev = P[P.length - 1];
    if (prev && prev.x === pt.x && prev.y === pt.y) {
      prev.p = pt.p;
      continue;
    }
    P.push(pt);
  }
  if (P.length < 2) return [];
  const dense: ControlPoint[] = [];
  for (let i = 0; i < P.length - 1; i++) {
    const p1 = P[i]!;
    const p2 = P[i + 1]!;
    const p0: ControlPoint =
      i > 0 ? P[i - 1]! : { x: 2 * p1.x - p2.x, y: 2 * p1.y - p2.y, p: p1.p };
    const p3: ControlPoint =
      i + 2 < P.length ? P[i + 2]! : { x: 2 * p2.x - p1.x, y: 2 * p2.y - p1.y, p: p2.p };
    const n = Math.max(2, Math.ceil(length2D(p2.x - p1.x, p2.y - p1.y) * 2));
    if (corners) {
      for (let j = 0; j < n; j++) {
        const t = j / n;
        dense.push({
          x: p1.x + (p2.x - p1.x) * t,
          y: p1.y + (p2.y - p1.y) * t,
          p: p1.p + (p2.p - p1.p) * t,
        });
      }
      continue;
    }
    const t0 = 0;
    const t1 = t0 + knotStep(p0, p1);
    const t2 = t1 + knotStep(p1, p2);
    const t3 = t2 + knotStep(p2, p3);
    for (let j = 0; j < n; j++) {
      const f = j / n;
      const u = t1 + (t2 - t1) * f;
      const a1x = interp(p0.x, p1.x, t0, t1, u);
      const a1y = interp(p0.y, p1.y, t0, t1, u);
      const a2x = interp(p1.x, p2.x, t1, t2, u);
      const a2y = interp(p1.y, p2.y, t1, t2, u);
      const a3x = interp(p2.x, p3.x, t2, t3, u);
      const a3y = interp(p2.y, p3.y, t2, t3, u);
      const b1x = interp(a1x, a2x, t0, t2, u);
      const b1y = interp(a1y, a2y, t0, t2, u);
      const b2x = interp(a2x, a3x, t1, t3, u);
      const b2y = interp(a2y, a3y, t1, t3, u);
      dense.push({
        x: interp(b1x, b2x, t1, t2, u),
        y: interp(b1y, b2y, t1, t2, u),
        p: p1.p + (p2.p - p1.p) * f,
      });
    }
  }
  dense.push(P[P.length - 1]!);
  const out: PathSample[] = [];
  let acc = 0;
  let next = 0;
  for (let i = 0; i < dense.length - 1; i++) {
    const a = dense[i]!;
    const b = dense[i + 1]!;
    const d = length2D(b.x - a.x, b.y - a.y);
    if (d === 0) continue;
    const tx = (b.x - a.x) / d;
    const ty = (b.y - a.y) / d;
    while (next <= acc + d) {
      const t = (next - acc) / d;
      out.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        p: a.p + (b.p - a.p) * t,
        tx,
        ty,
        s: next,
      });
      next += 1;
    }
    acc += d;
  }
  return out;
}
