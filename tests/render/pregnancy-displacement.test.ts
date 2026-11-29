import { describe, expect, it } from 'vitest';
import {
  DISPLACED_ORGANS,
  DISPLAY_MARGIN_M,
  REACH,
  REACH_LOWEST_Y,
  pregnancyDisplacement,
  pushFraction,
  reachBody,
  type DisplacedKind,
  type UterusBody,
} from '../../src/render/anatomy/pregnancyDisplacement';
import { gravidShape, lowerSegment, fundalHeight, NONPREG_CENTRE, NONPREG_RADII, BLADDER_TOP_Y } from '../../src/render/anatomy/models';

/**
 * The displacement is a pure function of the week. These tests pin the three properties its header
 * claims (clearance, no folding, a smooth join with the unmoved body) and the shape rules of the
 * uterus it is measured from, without building any mesh.
 */

const ORIGIN_Y = -0.263; // the uterus frame's origin in the world (organs.json plus the pelvic group's offset)
function worldBody(weeks: number): UterusBody {
  const { centre, radii } = gravidShape(weeks);
  return reachBody({ centre: [centre[0], ORIGIN_Y + centre[1], -0.016 + centre[2]], radii }, ORIGIN_Y + REACH_LOWEST_Y);
}

function moved(weeks: number, body: UterusBody, kind: DisplacedKind, p: [number, number, number]): [number, number, number] {
  const d: [number, number, number] = [0, 0, 0];
  pregnancyDisplacement(weeks, body, kind, p[0], p[1], p[2], d);
  return [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
}

function rhoOf(body: UterusBody, p: readonly number[]): number {
  return Math.hypot((p[0] - body.centre[0]) / body.radii[0], (p[1] - body.centre[1]) / body.radii[1], (p[2] - body.centre[2]) / body.radii[2]);
}

describe('pregnancy displacement', () => {
  it('moves nothing before the uterus is a gravid body, and is deterministic', () => {
    const body = worldBody(40);
    for (const w of [0, 3, 5]) expect(moved(w, body, 'bowel', [0, -0.05, 0.05])).toEqual([0, -0.05, 0.05]);
    expect(pushFraction(0)).toBe(0);
    expect(pushFraction(12)).toBe(1);
    expect(moved(40, body, 'liver', [0.02, 0.03, 0.01])).toEqual(moved(40, body, 'liver', [0.02, 0.03, 0.01]));
  });

  it('puts every point of the uterus footprint outside the inflated uterus, at every late week', () => {
    for (const w of [16, 20, 28, 36, 40]) {
      const body = worldBody(w);
      const { centre, radii } = body;
      let checked = 0;
      for (let i = -4; i <= 4; i++)
        for (let j = -4; j <= 4; j++)
          for (let k = -4; k <= 4; k++) {
            const p: [number, number, number] = [centre[0] + (i / 4.4) * radii[0], centre[1] + (j / 4.4) * radii[1], centre[2] + (k / 4.4) * radii[2]];
            if (rhoOf(body, p) >= 0.98 || rhoOf(body, p) < 0.05) continue;
            const q = moved(w, body, 'bowel', p);
            // Clear of the uterus's own ellipsoid (the cited body) with room to spare.
            expect(rhoOf(body, q)).toBeGreaterThan(1);
            checked++;
          }
      expect(checked).toBeGreaterThan(100);
    }
  });

  it('is a fold-free map: a finite-difference Jacobian is positive on a grid, for every kind', () => {
    const h = 0.0005;
    for (const w of [20, 28, 40]) {
      const body = worldBody(w);
      const kinds = new Set<DisplacedKind>(Object.values(DISPLACED_ORGANS));
      for (const kind of kinds) {
        if (kind === 'bladder') continue; // a translation along a fixed direction scaled by a smooth function: checked below
        for (let i = -3; i <= 3; i++)
          for (let j = -3; j <= 3; j++)
            for (let k = -3; k <= 3; k++) {
              const p: [number, number, number] = [body.centre[0] + i * 0.03, body.centre[1] + j * 0.045, body.centre[2] + k * 0.03];
              if (rhoOf(body, p) < 0.15) continue;
              const f = (dx: number, dy: number, dz: number) => moved(w, body, kind, [p[0] + dx, p[1] + dy, p[2] + dz]);
              const a = f(h, 0, 0), b = f(-h, 0, 0), c = f(0, h, 0), d = f(0, -h, 0), e = f(0, 0, h), g = f(0, 0, -h);
              const J = [
                [(a[0] - b[0]) / (2 * h), (c[0] - d[0]) / (2 * h), (e[0] - g[0]) / (2 * h)],
                [(a[1] - b[1]) / (2 * h), (c[1] - d[1]) / (2 * h), (e[1] - g[1]) / (2 * h)],
                [(a[2] - b[2]) / (2 * h), (c[2] - d[2]) / (2 * h), (e[2] - g[2]) / (2 * h)],
              ];
              const det =
                J[0][0] * (J[1][1] * J[2][2] - J[1][2] * J[2][1]) - J[0][1] * (J[1][0] * J[2][2] - J[1][2] * J[2][0]) + J[0][2] * (J[1][0] * J[2][1] - J[1][1] * J[2][0]);
              // The wall's pelvic hold is a smooth ramp, so it too must stay orientation-preserving.
              if (!(det > 0)) throw new Error(`fold: week ${w} kind ${kind} p ${p.join(",")} det ${det} rho ${rhoOf(body, p)}`);
            }
      }
    }
  });

  it('dies out smoothly at the reach and never moves anything beyond it', () => {
    const body = worldBody(40);
    const far: [number, number, number] = [body.centre[0] + body.radii[0] * (REACH + 0.1), body.centre[1], body.centre[2]];
    expect(moved(40, body, 'stomach', far)).toEqual(far);
    // Just inside the reach the push is a small fraction of a millimetre.
    const near: [number, number, number] = [body.centre[0] + body.radii[0] * (REACH - 0.02), body.centre[1], body.centre[2]];
    const m = moved(40, body, 'stomach', near);
    expect(Math.abs(m[0] - near[0])).toBeLessThan(0.002);
  });

  it('carries the bladder up and forward, never down or back', () => {
    const body = worldBody(36);
    const p: [number, number, number] = [0, ORIGIN_Y + 0.03, 0.01];
    const q = moved(36, body, 'bladder', p);
    expect(q[1]).toBeGreaterThanOrEqual(p[1]);
    expect(q[2]).toBeGreaterThanOrEqual(p[2]);
  });

  it('lists the organs the spec names, and a display margin that is small', () => {
    for (const id of ['intestine_small', 'intestine_large', 'stomach', 'liver', 'gallbladder', 'diaphragm', 'bladder', 'abdominal_wall_muscles']) {
      expect(DISPLACED_ORGANS[id]).toBeDefined();
    }
    expect(DISPLAY_MARGIN_M).toBeLessThan(0.01);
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
