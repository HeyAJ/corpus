import { describe, expect, it } from 'vitest';
import {
  BACK_FROM,
  DISPLACED_ORGANS,
  DISPLAY_MARGIN_M,
  PREGNANCY_FIELD_GLSL,
  REACH_SIDE,
  REACH_UP,
  SOURCE_BACK,
  SOURCE_LOW,
  displaceArray,
  displaceWith,
  fieldMayTouch,
  isDisplacedOrgan,
  prepareField,
  pregnancyDisplacement,
  pushFraction,
  uterusFieldBody,
  type PreparedField,
  type UterusBody,
} from '../../src/render/anatomy/pregnancyDisplacement';
import { gravidShape, lowerSegment, fundalHeight, NONPREG_CENTRE, NONPREG_RADII, BLADDER_TOP_Y } from '../../src/render/anatomy/models';

/**
 * The displacement is a pure function of the week. These tests pin the properties its header
 * claims (clearance, no folding on a three-dimensional grid, order along every ray, no push into
 * the back, a smooth die-off, one map for every structure) and the shape rules of the uterus it
 * is measured from, without building any mesh.
 */

const WEEKS = [12, 20, 28, 36, 40] as const;

function fieldOf(weeks: number): { body: UterusBody; f: PreparedField } {
  const body = uterusFieldBody(weeks);
  if (!body) throw new Error(`no push body at week ${weeks}`);
  const f = prepareField(weeks, body);
  if (!f) throw new Error(`no field at week ${weeks}`);
  return { body, f };
}

function mapped(f: PreparedField, p: readonly [number, number, number]): [number, number, number] {
  const d: [number, number, number] = [0, 0, 0];
  displaceWith(f, p[0], p[1], p[2], d);
  return [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
}

function rhoOf(body: UterusBody, p: readonly number[]): number {
  return Math.hypot((p[0] - body.centre[0]) / body.radii[0], (p[1] - body.centre[1]) / body.radii[1], (p[2] - body.centre[2]) / body.radii[2]);
}

function insideNeck(body: UterusBody, p: readonly number[]): boolean {
  if (!body.neck) return false;
  return Math.hypot(p[0] - body.neck.centre[0], p[1] - body.neck.centre[1], p[2] - body.neck.centre[2]) < body.neck.radius;
}

describe('pregnancy displacement', () => {
  it('moves nothing before the uterus is a gravid body, and is deterministic', () => {
    for (const w of [0, 3, 5, 6]) {
      expect(uterusFieldBody(w) === null || prepareField(w, uterusFieldBody(w) as UterusBody) === null).toBe(true);
    }
    expect(pushFraction(0)).toBe(0);
    expect(pushFraction(12)).toBe(1);
    const { body } = fieldOf(40);
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [0, 0, 0];
    pregnancyDisplacement(5, body, 'soft', 0, -0.05, 0.05, a);
    expect(a).toEqual([0, 0, 0]);
    pregnancyDisplacement(40, body, 'soft', 0.02, 0.03, 0.01, a);
    pregnancyDisplacement(40, body, 'soft', 0.02, 0.03, 0.01, b);
    expect(a).toEqual(b);
  });

  it('puts every point of the uterus footprint outside the inflated uterus, at every late week', () => {
    for (const w of WEEKS) {
      const { body, f } = fieldOf(w);
      const { centre, radii } = body;
      let checked = 0;
      for (let i = -4; i <= 4; i++)
        for (let j = -4; j <= 4; j++)
          for (let k = -4; k <= 4; k++) {
            const p: [number, number, number] = [centre[0] + (i / 4.4) * radii[0], centre[1] + (j / 4.4) * radii[1], centre[2] + (k / 4.4) * radii[2]];
            if (rhoOf(body, p) >= 0.98 || rhoOf(body, p) < 0.05) continue;
            const q = mapped(f, p);
            // Clear of the push ellipsoid, and of the neck sphere where the source is inside it.
            expect(rhoOf(body, q)).toBeGreaterThan(1);
            if (f.neck) expect(insideNeck(body, q)).toBe(false);
            checked++;
          }
      expect(checked).toBeGreaterThan(100);
    }
  });

  it('is a fold-free map: the finite-difference Jacobian is positive on a three-dimensional grid', () => {
    const h = 0.0004;
    for (const w of [16, 28, 40]) {
      const { body, f } = fieldOf(w);
      let checked = 0;
      let touched = 0;
      // A box much larger than the reach in every direction, so that the join with the unmoved body is included.
      for (let i = -6; i <= 6; i++)
        for (let j = -8; j <= 10; j++)
          for (let k = -6; k <= 6; k++) {
            const p: [number, number, number] = [body.centre[0] + i * 0.03, body.centre[1] + j * 0.04, body.centre[2] + k * 0.03];
            if (rhoOf(body, p) < 0.1) continue;
            const m = (dx: number, dy: number, dz: number) => mapped(f, [p[0] + dx, p[1] + dy, p[2] + dz]);
            const a = m(h, 0, 0), b = m(-h, 0, 0), c = m(0, h, 0), d = m(0, -h, 0), e = m(0, 0, h), g = m(0, 0, -h);
            const J = [
              [(a[0] - b[0]) / (2 * h), (c[0] - d[0]) / (2 * h), (e[0] - g[0]) / (2 * h)],
              [(a[1] - b[1]) / (2 * h), (c[1] - d[1]) / (2 * h), (e[1] - g[1]) / (2 * h)],
              [(a[2] - b[2]) / (2 * h), (c[2] - d[2]) / (2 * h), (e[2] - g[2]) / (2 * h)],
            ];
            const det =
              J[0][0] * (J[1][1] * J[2][2] - J[1][2] * J[2][1]) - J[0][1] * (J[1][0] * J[2][2] - J[1][2] * J[2][0]) + J[0][2] * (J[1][0] * J[2][1] - J[1][1] * J[2][0]);
            if (!(det > 0)) throw new Error(`fold: week ${w} p ${p.join(',')} det ${det} rho ${rhoOf(body, p)}`);
            checked++;
            if (Math.abs(J[0][0] - 1) + Math.abs(J[1][1] - 1) + Math.abs(J[2][2] - 1) > 1e-3) touched++;
          }
      expect(checked).toBeGreaterThan(1000);
      // The grid must have found the push, or the test proves nothing.
      expect(touched).toBeGreaterThan(50);
    }
  });

  it('is one-to-one: along every ray from the source the mapped distance keeps its order, and nothing lands on a neighbour', () => {
    // The map moves a point along its own ray from the source, so it is one-to-one exactly when it
    // is increasing along each ray. This samples directions and distances densely, and also checks
    // that two points a millimetre apart never swap order across a thin shell (the case that turns
    // an organ inside out).
    for (const w of [20, 28, 40]) {
      const { body, f } = fieldOf(w);
      const s = f.source;
      let rays = 0;
      for (let a = 0; a < 24; a++)
        for (let b = 0; b < 12; b++) {
          const theta = (a / 24) * 2 * Math.PI;
          const phi = ((b + 0.5) / 12) * Math.PI;
          const u = [Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta)];
          let last = -Infinity;
          for (let d = 0.003; d < 0.9; d += 0.004) {
            const q = mapped(f, [s[0] + u[0] * d, s[1] + u[1] * d, s[2] + u[2] * d]);
            const along = (q[0] - s[0]) * u[0] + (q[1] - s[1]) * u[1] + (q[2] - s[2]) * u[2];
            // Never decreasing everywhere; strictly increasing wherever the point is outside the uterus
            // (deep inside it the squeeze is so strong that two neighbours can coincide in double precision,
            // which is the compression the header describes, not an overlap of two shells).
            expect(along).toBeGreaterThanOrEqual(last - 1e-12);
            if (rhoOf(body, [s[0] + u[0] * d, s[1] + u[1] * d, s[2] + u[2] * d]) > 1.02) expect(along).toBeGreaterThan(last);
            last = along;
          }
          rays++;
        }
      expect(rays).toBe(288);
    }
  });

  it('pushes forward, up and sideways and leaves the structures behind the uterus where they are', () => {
    // The vertebral column, the aorta, the kidneys and the pancreas lie behind the uterus. Nothing
    // there may be driven backward, which would drive it into the spine (the bone does not give).
    for (const w of [28, 40]) {
      const { body, f } = fieldOf(w);
      const backPlane = body.centre[2] - body.radii[2];
      let worstBack = 0;
      let movedBehind = 0;
      let checked = 0;
      const d: [number, number, number] = [0, 0, 0];
      for (let i = -8; i <= 8; i++)
        for (let j = -10; j <= 12; j++)
          for (let k = 1; k <= 8; k++) {
            // Points at least a centimetre behind the uterus's back surface, at every height and across its width.
            const p: [number, number, number] = [body.centre[0] + i * 0.02, body.centre[1] + j * 0.035, backPlane - 0.01 - k * 0.01];
            displaceWith(f, p[0], p[1], p[2], d);
            checked++;
            if (d[2] < worstBack) worstBack = d[2];
            if (Math.hypot(d[0], d[1], d[2]) > 0.0005) movedBehind++;
          }
      expect(checked).toBeGreaterThan(1000);
      // No backward push of more than a millimetre anywhere behind the uterus.
      expect(worstBack).toBeGreaterThan(-0.001);
      // And almost nothing there moves at all: well under a tenth of the points move half a millimetre.
      expect(movedBehind / checked).toBeLessThan(0.1);
    }
  });

  it('never drives the pelvic floor down and keeps the thorax well below the upper abdomen', () => {
    const { body, f } = fieldOf(40);
    const d: [number, number, number] = [0, 0, 0];
    // Below the bottom of the push ellipsoid (the pelvic floor, the bladder base, the vagina).
    let worstDown = 0;
    for (let i = -4; i <= 4; i++)
      for (let k = -4; k <= 4; k++)
        for (let j = 1; j <= 6; j++) {
          displaceWith(f, body.centre[0] + i * 0.015, body.centre[1] - body.radii[1] - j * 0.01, body.centre[2] + k * 0.015, d);
          worstDown = Math.min(worstDown, d[1]);
        }
    expect(worstDown).toBeGreaterThan(-0.001);
    // Straight above the fundus the push dies out with height, and has all but gone by the top of the heart.
    const above = (dy: number): number => {
      displaceWith(f, 0, body.centre[1] + body.radii[1] + dy, body.centre[2], d);
      return d[1];
    };
    expect(above(0.02)).toBeGreaterThan(above(0.1));
    expect(above(0.1)).toBeGreaterThan(above(0.2));
    expect(above(0.2)).toBeLessThan(0.01);
  });

  it('dies out smoothly at the reach and never moves anything beyond it', () => {
    const { f } = fieldOf(40);
    const far: [number, number, number] = [0.5, f.source[1] + f.maxReach + 0.01, f.source[2]];
    expect(mapped(f, far)).toEqual(far);
    // Just inside the reach, along the ray that goes forward, the push is a small fraction of a millimetre.
    const d: [number, number, number] = [0, 0, 0];
    for (const u of [[0, 0, 1], [0, 0.7, 0.7], [0.7, 0, 0.7]] as const) {
      const n = Math.hypot(u[0], u[1], u[2]);
      // Bisect for the largest distance at which the point still moves, then look 1 mm inside it.
      let lo = 0.05, hi = f.maxReach;
      for (let it = 0; it < 40; it++) {
        const mid = (lo + hi) / 2;
        displaceWith(f, f.source[0] + (u[0] / n) * mid, f.source[1] + (u[1] / n) * mid, f.source[2] + (u[2] / n) * mid, d);
        if (d[0] !== 0 || d[1] !== 0 || d[2] !== 0) lo = mid; else hi = mid;
      }
      displaceWith(f, f.source[0] + (u[0] / n) * (lo - 0.001), f.source[1] + (u[1] / n) * (lo - 0.001), f.source[2] + (u[2] / n) * (lo - 0.001), d);
      expect(Math.hypot(d[0], d[1], d[2])).toBeLessThan(0.0005);
    }
  });

  it('applies one map to every soft structure and none to the skeleton or the pregnancy itself', () => {
    for (const id of ['heart', 'lung_l', 'lung_r', 'liver', 'stomach', 'diaphragm', 'kidney_r', 'spleen', 'intestine_small', 'bladder', 'brain']) {
      expect(isDisplacedOrgan(id, undefined)).toBe(true);
      expect(DISPLACED_ORGANS[id]).toBeDefined();
    }
    for (const id of ['abdominal_wall_muscles', 'chest_wall_muscles', 'back_muscles', 'hip_thigh_muscles', 'pelvic_floor_muscles_female']) {
      expect(isDisplacedOrgan(id, 'muscles')).toBe(true);
      expect(DISPLACED_ORGANS[id]).toBeDefined();
    }
    for (const id of ['skull', 'vertebral_column', 'thoracic_cage', 'upper_limb_bones', 'lower_limb_bones']) {
      expect(isDisplacedOrgan(id, 'bones')).toBe(false);
      expect(DISPLACED_ORGANS[id]).toBeUndefined();
    }
    expect(isDisplacedOrgan('uterus', undefined)).toBe(false);
    expect(isDisplacedOrgan('fetus', undefined)).toBe(false);
    expect(DISPLAY_MARGIN_M).toBeLessThan(0.01);
  });

  it('displaceArray equals the pointwise field, with and without a rotation, and skips what is out of reach', () => {
    const { f } = fieldOf(36);
    const base = new Float32Array(3 * 200);
    for (let i = 0; i < 200; i++) {
      base[i * 3] = -0.1 + 0.001 * i;
      base[i * 3 + 1] = -0.2 + 0.0016 * i;
      base[i * 3 + 2] = 0.04 - 0.0003 * i;
    }
    const origin: [number, number, number] = [0.01, -0.02, 0.005];
    const live = new Float32Array(base.length);
    const moved = displaceArray(f, base, live, origin, null);
    expect(moved).toBeGreaterThan(50);
    const d: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 200; i++) {
      displaceWith(f, base[i * 3] + origin[0], base[i * 3 + 1] + origin[1], base[i * 3 + 2] + origin[2], d);
      expect(live[i * 3]).toBeCloseTo(base[i * 3] + d[0], 6);
      expect(live[i * 3 + 1]).toBeCloseTo(base[i * 3 + 1] + d[1], 6);
      expect(live[i * 3 + 2]).toBeCloseTo(base[i * 3 + 2] + d[2], 6);
    }
    // A rotation of 90 degrees about x (three.js column-major): local (x, y, z) is world (x, -z, y).
    const rot = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
    const liveR = new Float32Array(base.length);
    displaceArray(f, base, liveR, origin, rot);
    for (let i = 0; i < 200; i++) {
      const x = base[i * 3], y = base[i * 3 + 1], z = base[i * 3 + 2];
      const wx = x, wy = -z, wz = y;
      displaceWith(f, wx + origin[0], wy + origin[1], wz + origin[2], d);
      // The world displacement is carried back to the local frame by the inverse rotation: local (dx, dz, -dy).
      expect(liveR[i * 3]).toBeCloseTo(x + d[0], 6);
      expect(liveR[i * 3 + 1]).toBeCloseTo(y + d[2], 6);
      expect(liveR[i * 3 + 2]).toBeCloseTo(z - d[1], 6);
    }
    expect(fieldMayTouch(f, 0, 5, 0, 0.1)).toBe(false);
    expect(fieldMayTouch(f, f.source[0], f.source[1], f.source[2], 0.01)).toBe(true);
  });

  it('writes the same constants into the shader as the code uses', () => {
    for (const v of [REACH_SIDE, REACH_UP - REACH_SIDE, BACK_FROM]) expect(PREGNANCY_FIELD_GLSL).toContain(String(Number(v.toPrecision(9))));
    expect(PREGNANCY_FIELD_GLSL).toContain('uPregFraction');
    expect(PREGNANCY_FIELD_GLSL).toContain('pregnancyShift');
    expect(SOURCE_BACK * SOURCE_BACK + SOURCE_LOW * SOURCE_LOW).toBeLessThan(1);
  });
});

describe('the uterus rises out of the pelvis', () => {
  it('keeps the cited fundal heights and lifts the bottom clear of the pubis by 16 weeks', () => {
    for (const w of [8, 12, 20, 28, 36, 40]) {
      const s = gravidShape(w);
      // The top of the body is the cited fundal height, as before the reshape.
      expect(s.centre[1] + s.radii[1]).toBeCloseTo(fundalHeight(w), 6);
    }
    expect(gravidShape(12).bottom).toBeCloseTo(0.02, 6);
    expect(gravidShape(16).bottom).toBeGreaterThanOrEqual(0.09 - 1e-9);
    expect(gravidShape(28).bottom).toBeGreaterThan(BLADDER_TOP_Y);
    expect(lowerSegment(gravidShape(12))).toEqual([]);
    expect(lowerSegment(gravidShape(28)).length).toBe(2);
  });

  it('rests the non-pregnant body on the bladder, not in it', () => {
    expect(NONPREG_CENTRE[1] - NONPREG_RADII[1]).toBeGreaterThan(BLADDER_TOP_Y);
  });
});
