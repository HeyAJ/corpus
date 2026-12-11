import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildCentrelines } from '../../src/render/vascular/centrelines';
import { CISTERNA_SIZE, cisternaCentre, columnFront, lymphFlowPaths, nodeGroups, thoracicDuctPath, rightDuctPath, unwarpPoint, venousAngle } from '../../src/render/anatomy/shells/lymphatics';
import { COLUMN_LEVELS } from '../../src/render/anatomy/shells/vertebral_column';
import { warpPoint } from '../../src/render/anatomy/layout';
import { ANATOMY } from '../../src/data/anatomy';
import { parts } from '../../src/render/anatomy/atlas/lymphatics.parts';
import { buildModel } from '../../src/render/anatomy/models';

/**
 * THE LYMPHATIC SYSTEM'S OWN FACTS, which no other test holds: where the ducts end, where the cisterna chyli lies, that the atlas and the geometry name the same parts, and
 * that the droplets run the right way. The clearance of the structures from every organ, bone and muscle is measured by tests/qa/geometry.ts (a probe, not a test).
 */

/** Distance from a point to the nearest point of a vessel's centreline, as the sampled polyline the overlay draws. */
function distanceToLine(id: string, p: readonly [number, number, number]): number {
  const c = buildCentrelines().find((l) => l.id === id)!;
  let best = Infinity;
  for (let i = 0; i < c.positions.length - 1; i++) {
    const a = c.positions[i];
    const b = c.positions[i + 1];
    const ab = new THREE.Vector3().subVectors(b, a);
    const t = Math.max(0, Math.min(1, new THREE.Vector3(p[0], p[1], p[2]).sub(a).dot(ab) / ab.lengthSq()));
    best = Math.min(best, new THREE.Vector3(p[0], p[1], p[2]).distanceTo(a.clone().addScaledVector(ab, t)));
  }
  return best;
}

describe('the ducts end on the venous angles', () => {
  it('the thoracic duct ends on the left internal jugular centreline, and the right duct on the right, within 1 mm', () => {
    const left = thoracicDuctPath().arch.slice(-1)[0];
    const right = rightDuctPath().slice(-1)[0];
    expect(distanceToLine('jugular_l', left)).toBeLessThan(0.001);
    expect(distanceToLine('jugular_r', right)).toBeLessThan(0.001);
    // And on the correct sides of the body: left is -x, right is +x.
    expect(left[0]).toBeLessThan(0);
    expect(right[0]).toBeGreaterThan(0);
  });

  it('the angle lies lateral to the trachea, not in it', () => {
    expect(Math.abs(venousAngle(-1)[0])).toBeGreaterThanOrEqual(0.015);
    expect(Math.abs(venousAngle(1)[0])).toBeGreaterThanOrEqual(0.015);
  });

  it('the thoracic duct crosses from the right of the midline to the left between T4 and T5', () => {
    const d = thoracicDuctPath();
    const all = [...d.ascending, ...d.arch];
    const t4 = COLUMN_LEVELS.find((l) => l.id === 't4')!;
    const t5 = COLUMN_LEVELS.find((l) => l.id === 't5')!;
    const below = all.filter((p) => p[1] < t5.y - 0.02 && p[1] > 0.06);
    const above = all.filter((p) => p[1] > t4.y + 0.02 && p[1] < 0.29);
    expect(below.every((p) => p[0] > 0)).toBe(true);
    expect(above.every((p) => p[0] < 0)).toBe(true);
  });
});

describe('the cisterna chyli', () => {
  it('lies between the middle of L1 and the middle of L2, against the front of the column, to the right of the midline', () => {
    const c = cisternaCentre();
    const l1 = COLUMN_LEVELS.find((l) => l.id === 'l1')!;
    const l2 = COLUMN_LEVELS.find((l) => l.id === 'l2')!;
    expect(c[1] + CISTERNA_SIZE.halfLength).toBeLessThanOrEqual(l1.y + l1.h / 2);
    expect(c[1] - CISTERNA_SIZE.halfLength).toBeGreaterThanOrEqual(l2.y - l2.h / 2);
    // Its back surface is within 1 mm of the front face of the vertebral bodies.
    const back = c[2] - CISTERNA_SIZE.radius;
    expect(Math.abs(back - columnFront(c[1]))).toBeLessThan(0.001);
    expect(c[0]).toBeGreaterThan(0);
  });
});

describe('the atlas and the geometry agree', () => {
  it('names the same parts, and every node group has nodes', () => {
    const geometry = new Set(parts({ organ: 'lymphatics' } as never).map((p) => p.id));
    const data = new Set(ANATOMY.lymphatics.parts.map((p) => p.id));
    expect([...geometry].filter((i) => !data.has(i))).toEqual([]);
    expect([...data].filter((i) => !geometry.has(i))).toEqual([]);
    for (const [id, nodes] of Object.entries(nodeGroups())) expect(nodes.length, id).toBeGreaterThan(0);
  });

  it('builds a finite shell', () => {
    const g = buildModel('lymphatics', {});
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) expect(Number.isFinite(pos.getX(i) + pos.getY(i) + pos.getZ(i))).toBe(true);
  });
});

describe('the droplets run the right way', () => {
  it('the thoracic duct runs up from the cisterna, and every path ends higher than the groups it drains from, or at the sac', () => {
    const paths = lymphFlowPaths();
    const duct = paths.find((p) => p.id === 'thoracic_duct')!;
    expect(duct.points[0][1]).toBeLessThan(duct.points[duct.points.length - 1][1]);
    // The duct starts at the cisterna's top, in the scene frame.
    const c = cisternaCentre();
    const top = warpPoint([c[0], c[1] + CISTERNA_SIZE.halfLength, c[2]]);
    expect(Math.hypot(duct.points[0][0] - top[0], duct.points[0][1] - top[1], duct.points[0][2] - top[2])).toBeLessThan(1e-9);
    for (const p of paths.filter((q) => q.kind === 'collector')) expect(p.points[p.points.length - 1][1]).toBeGreaterThan(p.points[0][1]);
  });
});

describe('the nodes that follow a vessel appear beside the vessel as DRAWN', () => {
  // The vessel overlay is drawn in the scene frame WITHOUT the exploded stack's warp and this organ is warped, so a node strung on a centreline used to stand 25 to 45 mm below it.
  it('the warp and its inverse round-trip over the whole body, outside the fold in the diaphragm band', () => {
    for (let y = -0.4; y <= 0.5; y += 0.0137) {
      if (y > 0.105 && y < 0.14) continue;
      const w = warpPoint([0.01, y, -0.02]);
      const back = unwarpPoint([w[0], w[1], w[2]]);
      expect(Math.abs(back[1] - y)).toBeLessThan(1e-6);
    }
  });

  it('every abdominal, pelvic and groin group that follows a vessel is within 20 mm of that vessel on screen', () => {
    // The offsets are the free cells beside each drawn vessel (7 to 18 mm); before the fix the same groups were 25 to 45 mm out, as the distance below includes the 25 mm warp.
    const follows: Record<string, string[]> = {
      inferior_mesenteric_nodes: ['ima'],
      common_iliac_nodes: ['iliac_l', 'iliac_r'],
      external_iliac_nodes: ['iliac_l', 'iliac_r'],
      internal_iliac_nodes: ['iliac_vein_l', 'iliac_vein_r'],
      deep_inguinal_nodes: ['femoral_l', 'femoral_r'],
      left_lateral_aortic_nodes: ['aorta_abdominal'],
      right_lateral_aortic_nodes: ['aorta_abdominal', 'ivc'],
    };
    const groups = nodeGroups();
    for (const [id, vessels] of Object.entries(follows)) {
      for (const n of groups[id]) {
        const scene = warpPoint(n.c);
        expect(Math.min(...vessels.map((v) => distanceToLine(v, scene))), id).toBeLessThan(0.02);
      }
    }
  });
});
