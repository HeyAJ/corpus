/**
 * ORGAN-AGAINST-ORGAN AND ORGAN-AGAINST-GLASS GEOMETRY, MEASURED ON THE SHELLS EXACTLY AS DRAWN.
 *
 *   BODY=<male|female|f12|f28|f40> [ONLY=id,id] [KINDS=default,bones,muscles] [OUT=file.json] [OPEN_AS_B=1]
 *     npx vite-node tests/qa/geometry.ts
 *
 * WHY THIS EXISTS. The 2026-11-27 audit found organs poking through each other (the colon on the
 * iliac bone, the gravid uterus tens of millimetres into the bowel) by measuring the model's own
 * meshes, and the script that did it lived only in a container that was then thrown away. This is
 * the same measurement rebuilt inside the repository so that the next person does not have to
 * re-derive it. It reads no browser, no GPU and no snapshot: it builds each shell with
 * `buildModel` at `organPosition`, as OrganSet does, and works on the vertices.
 *
 * WHAT "AS DRAWN" MEANS HERE, AND WHERE IT IS ONLY AN IMITATION.
 *   - The recipe name and the gestational week are those OrganSet.build passes (`recipe.model`;
 *     the week only for the uterus, because OrganSet builds every other organ at week 0).
 *   - The organ's authored rotation is applied the way three.js applies Object3D.rotation.
 *   - PREGNANCY DISPLACEMENT IS APPLIED. OrganSet.displace moves the organs listed in
 *     DISPLACED_ORGANS aside for the gravid uterus, and the glass outline is fitted to those
 *     moved vertices (BodyOutline reads the live geometry). `displacedShell` below repeats that
 *     arithmetic from the same exported functions; if OrganSet.uterusBody or OrganSet.displace
 *     changes, this copy must change with it, because nothing else notices that they drifted.
 *   - The renderer's mirror in x is NOT applied: every number here is in the unmirrored body
 *     frame (+x is the patient's right), which is the frame the glass test uses too.
 *   - The fetus is left out: it is fitted into the amniotic sac at draw time, so its raw model
 *     lies outside the sac before that fit and would report a false overlap with everything.
 *
 * WHAT IS REPORTED.
 *   (a) non-finite vertices per organ;
 *   (b) each organ's worst glass margin, mm, negative = inside, with the outline built the way
 *       tests/render/body-outline.test.ts builds it (default organs only, the fetus left out,
 *       the uterus left out from week 6 because the model draws its own gravid one);
 *   (c) pairwise penetration: for an organ A and another organ B whose shell is CLOSED, the
 *       deepest A vertex that lies inside B and how many of A's vertices do.
 *
 * HOW "INSIDE" IS DECIDED. By ray parity along each of the three axes, majority vote of the
 * three. A single axis is wrong whenever the ray grazes an edge or a thin sliver of the shell,
 * and the three axes fail at different vertices, so two out of three is a robust answer. The
 * rays are shifted by a sub-micrometre offset so that a ray hitting the exact shared edge of
 * two triangles (and being counted twice) is a measure-zero event on these meshes. Parity is
 * only meaningful on a watertight shell, so every shell is first tested for closure (every
 * welded edge shared by exactly two triangles); an open shell is never used as B and the table
 * says which they are and how many edges are open. Depth is the distance from the vertex to
 * the nearest triangle of B, found with a uniform grid, never by looking at every triangle.
 *
 * WHAT IT DOES NOT SEE. Only vertices are tested, so a long thin triangle of A can cut through
 * B between two vertices that are both outside it; the depth is the deepest of at most
 * MAX_DEPTH_SAMPLES evenly strided inside vertices, so it is a lower bound on the true
 * deepest; an organ that is contained by design (the brain inside the skull, a muscle inside the
 * skin) is reported as `contained` rather than ranked, because it is not a defect; and the
 * finer atlas parts are not shells and are not measured at all.
 */
import * as THREE from 'three';
import { writeFileSync } from 'node:fs';
import { ORGAN_DEFS, organPosition } from '../../src/render/anatomy/layout';
import { buildModel, gravidBody } from '../../src/render/anatomy/models';
import { organSamples } from '../../src/render/body/organSamples';
import { outlineModel, type OutlineBody, type OutlineModel } from '../../src/render/body/outlineModel';
import {
  DISPLACED_ORGANS,
  REACH_LOWEST_Y,
  pregnancyDisplacement,
  pushFraction,
  reachBody,
  type UterusBody,
} from '../../src/render/anatomy/pregnancyDisplacement';
import type { OrganDef } from '../../src/data/types';

/* ------------------------------------------------------------------ configuration */

/** The bodies this tool knows, by the short names the README uses. */
const BODIES: Record<string, OutlineBody> = {
  male: { sex: 'male', weeks: 0 },
  female: { sex: 'female', weeks: 0 },
  f12: { sex: 'female', weeks: 12 },
  f28: { sex: 'female', weeks: 28 },
  f40: { sex: 'female', weeks: 40 },
};

/** Inside vertices examined for depth per pair. A cost limit: the parity test still counts all of them. */
const MAX_DEPTH_SAMPLES = 1500;

/** Pairs listed in the printed table. */
const TABLE_ROWS = 40;

/** Pairs shallower than this are kept in the JSON but not printed: below it the shells merely touch. */
const PRINT_MIN_DEPTH_MM = 0.1;

/**
 * An A with at least this share of its vertices inside B is a nested organ (the brain in the
 * skull, the heart in the rib cage's shell), not an intrusion, and is listed apart.
 */
const CONTAINED_FRACTION = 0.97;

/**
 * Welding tolerance for the closure test, metres: one micrometre, a display-scale choice that is
 * far below the model's millimetre cells and above float round-off. Shells are indexed meshes, so
 * the weld only has to merge the duplicated seam vertices some builders emit. It must stay this
 * fine: a first version welded at 0.1 mm, fused vertices that are genuinely distinct on a thin
 * shell, produced hundreds of phantom edges shared by four triangles, and made every organ look
 * defective.
 */
const WELD_M = 1e-6;

/** Sub-micrometre shift of every parity ray so it does not run along a shared triangle edge. */
const RAY_JITTER_U = 1.3e-7;
const RAY_JITTER_V = 0.7e-7;

type Kind = 'default' | 'bones' | 'muscles';

/* ------------------------------------------------------------------ building the shells */

interface Shell {
  id: string;
  kind: Kind;
  /** Vertices in the body frame, x y z interleaved, float64 so that round-off does not matter. */
  pos: Float64Array;
  /** Triangle corner indices into `pos` / 3. */
  tri: Uint32Array;
  nonFinite: number;
  bbox: [number, number, number, number, number, number];
  closed: boolean;
  /** Edges used by exactly one triangle: the length of the shell's open rim, in edges. */
  boundaryEdges: number;
  /** Edges shared by three or more triangles. Reported, never used to reject a shell: parity survives them. */
  nonManifoldEdges: number;
  /** Local-frame geometry after displacement, kept only for the glass samples. */
  local: THREE.BufferGeometry;
  def: OrganDef;
}

function kindOf(def: OrganDef): Kind {
  return def.layer === 'bones' ? 'bones' : def.layer === 'muscles' ? 'muscles' : 'default';
}

/** The same rule as OrganSet.wants plus layerOrganInBody: which organs this body has at all. */
function organsOf(body: OutlineBody): OrganDef[] {
  return ORGAN_DEFS.filter((d) => {
    if (d.sex && d.sex !== body.sex) return false;
    if (d.layer) return true;
    if (d.pregnancyOnly) return body.weeks >= 8;
    return true;
  });
}

/** OrganSet.uterusBody, repeated: the ellipsoid the other organs are pushed out of. */
function uterusBodyOf(body: OutlineBody): UterusBody | null {
  if (body.weeks < 6 || body.sex !== 'female') return null;
  const { centre, radii } = gravidBody(body.weeks);
  const uterus = ORGAN_DEFS.find((d) => d.id === 'uterus');
  if (!uterus) throw new Error('organs.json has no uterus');
  const o = organPosition(uterus);
  return reachBody({ centre: [o.x + centre[0], o.y + centre[1], o.z + centre[2]], radii }, o.y + REACH_LOWEST_Y);
}

/**
 * Build one shell as the viewer holds it. Returns the local geometry (after pregnancy
 * displacement, before rotation and position, which is what organSamples expects) and the
 * world vertices.
 */
function buildShell(def: OrganDef, body: OutlineBody, ub: UterusBody | null): Shell {
  const recipe = def.placeholder;
  if (recipe.kind !== 'model') throw new Error(`organ "${def.id}" has a "${recipe.kind}" recipe`);
  const week = def.id === 'uterus' && body.weeks > 0 ? body.weeks : 0;
  const g = buildModel(recipe.model, { gestationWeeks: week });
  const position = g.getAttribute('position') as THREE.BufferAttribute;
  const origin = organPosition(def);

  const dKind = DISPLACED_ORGANS[def.id];
  if (dKind && ub && pushFraction(body.weeks) > 0) {
    // OrganSet.displace: base + displacement, evaluated at the world point (local + organ origin).
    const live = position.array as Float32Array;
    const d: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < live.length; i += 3) {
      const x = live[i], y = live[i + 1], z = live[i + 2];
      pregnancyDisplacement(body.weeks, ub, dKind, x + origin.x, y + origin.y, z + origin.z, d);
      live[i] = x + d[0];
      live[i + 1] = y + d[1];
      live[i + 2] = z + d[2];
    }
    position.needsUpdate = true;
  }

  const rot = def.rotation
    ? new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(def.rotation[0], def.rotation[1], def.rotation[2], 'XYZ'))
    : null;
  const n = position.count;
  const pos = new Float64Array(n * 3);
  const v = new THREE.Vector3();
  let nonFinite = 0;
  const bbox: Shell['bbox'] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(position, i);
    if (!Number.isFinite(v.x + v.y + v.z)) {
      nonFinite += 1;
      pos[i * 3] = pos[i * 3 + 1] = pos[i * 3 + 2] = NaN;
      continue;
    }
    if (rot) v.applyMatrix4(rot);
    v.add(origin);
    pos[i * 3] = v.x;
    pos[i * 3 + 1] = v.y;
    pos[i * 3 + 2] = v.z;
    for (let a = 0; a < 3; a++) {
      const c = pos[i * 3 + a];
      if (c < bbox[a]) bbox[a] = c;
      if (c > bbox[a + 3]) bbox[a + 3] = c;
    }
  }

  const idx = g.getIndex();
  const tri = new Uint32Array(idx ? idx.count : n);
  if (idx) for (let i = 0; i < idx.count; i++) tri[i] = idx.getX(i);
  else for (let i = 0; i < n; i++) tri[i] = i;

  const shell: Shell = {
    id: def.id, kind: kindOf(def), pos, tri, nonFinite, bbox,
    closed: false, boundaryEdges: 0, nonManifoldEdges: 0, local: g, def,
  };
  testClosure(shell);
  return shell;
}

/**
 * Weld by position and count edges. A shell is closed when no edge is used by exactly one
 * triangle: a hole or an open end shows up as a rim of such edges, and parity is meaningless
 * across one. Edges shared by three or more triangles (two surfaces touching along a line) do
 * not break parity for rays that cross transversally, so they are counted but not disqualifying.
 */
function testClosure(s: Shell): void {
  if (s.nonFinite > 0) return;
  const weld = new Map<string, number>();
  const ids = new Int32Array(s.pos.length / 3);
  for (let i = 0; i < ids.length; i++) {
    const key = `${Math.round(s.pos[i * 3] / WELD_M)},${Math.round(s.pos[i * 3 + 1] / WELD_M)},${Math.round(s.pos[i * 3 + 2] / WELD_M)}`;
    let id = weld.get(key);
    if (id === undefined) {
      id = weld.size;
      weld.set(key, id);
    }
    ids[i] = id;
  }
  const edges = new Map<number, number>();
  const nWeld = weld.size;
  const add = (a: number, b: number): void => {
    if (a === b) return;
    const k = a < b ? a * nWeld + b : b * nWeld + a;
    edges.set(k, (edges.get(k) ?? 0) + 1);
  };
  for (let t = 0; t < s.tri.length; t += 3) {
    const a = ids[s.tri[t]], b = ids[s.tri[t + 1]], c = ids[s.tri[t + 2]];
    add(a, b);
    add(b, c);
    add(c, a);
  }
  for (const c of edges.values()) {
    if (c === 1) s.boundaryEdges += 1;
    else if (c > 2) s.nonManifoldEdges += 1;
  }
  s.closed = edges.size > 0 && s.boundaryEdges === 0;
}

/* ------------------------------------------------------------------ ray parity and distance */

/**
 * For one axis, the shell's triangles projected onto the plane perpendicular to it and bucketed
 * in a uniform 2D grid, so that "how many triangles does the ray through (u, v) cross beyond
 * height a" looks at a handful of triangles instead of all of them.
 */
class RayGrid {
  private readonly n: number;
  private readonly u0: number;
  private readonly v0: number;
  private readonly inv: number;
  private readonly start: Uint32Array;
  private readonly items: Uint32Array;
  private readonly ax: number;
  private readonly au: number;
  private readonly av: number;

  constructor(private readonly s: Shell, axis: number) {
    this.ax = axis;
    this.au = (axis + 1) % 3;
    this.av = (axis + 2) % 3;
    const nTri = s.tri.length / 3;
    this.n = Math.max(8, Math.min(256, Math.ceil(Math.sqrt(nTri / 2))));
    this.u0 = s.bbox[this.au];
    this.v0 = s.bbox[this.av];
    const span = Math.max(s.bbox[this.au + 3] - this.u0, s.bbox[this.av + 3] - this.v0, 1e-9);
    this.inv = this.n / (span * 1.000001);
    const counts = new Uint32Array(this.n * this.n + 1);
    const visit = (fn: (cell: number, t: number) => void): void => {
      for (let t = 0; t < nTri; t++) {
        let umin = Infinity, umax = -Infinity, vmin = Infinity, vmax = -Infinity;
        for (let k = 0; k < 3; k++) {
          const p = s.tri[t * 3 + k] * 3;
          const u = s.pos[p + this.au], v = s.pos[p + this.av];
          if (u < umin) umin = u;
          if (u > umax) umax = u;
          if (v < vmin) vmin = v;
          if (v > vmax) vmax = v;
        }
        const i0 = this.cell(umin, this.u0), i1 = this.cell(umax, this.u0);
        const j0 = this.cell(vmin, this.v0), j1 = this.cell(vmax, this.v0);
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn(j * this.n + i, t);
      }
    };
    visit((c) => { counts[c + 1] += 1; });
    for (let i = 0; i < this.n * this.n; i++) counts[i + 1] += counts[i];
    this.start = counts;
    this.items = new Uint32Array(counts[this.n * this.n]);
    const fill = new Uint32Array(this.n * this.n);
    visit((c, t) => { this.items[this.start[c] + fill[c]++] = t; });
  }

  private cell(x: number, x0: number): number {
    const c = Math.floor((x - x0) * this.inv);
    return c < 0 ? 0 : c >= this.n ? this.n - 1 : c;
  }

  /** True when an odd number of triangles lie beyond `a` along the ray through (u, v). */
  odd(u: number, v: number, a: number): boolean {
    const { s } = this;
    u += RAY_JITTER_U;
    v += RAY_JITTER_V;
    if (u < this.u0 || v < this.v0) return false;
    const ci = Math.floor((u - this.u0) * this.inv);
    const cj = Math.floor((v - this.v0) * this.inv);
    if (ci >= this.n || cj >= this.n) return false;
    const c = cj * this.n + ci;
    let hits = 0;
    for (let k = this.start[c]; k < this.start[c + 1]; k++) {
      const t = this.items[k] * 3;
      const p0 = s.tri[t] * 3, p1 = s.tri[t + 1] * 3, p2 = s.tri[t + 2] * 3;
      const u0 = s.pos[p0 + this.au], v0 = s.pos[p0 + this.av];
      const u1 = s.pos[p1 + this.au], v1 = s.pos[p1 + this.av];
      const u2 = s.pos[p2 + this.au], v2 = s.pos[p2 + this.av];
      const d = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2);
      if (Math.abs(d) < 1e-20) continue;
      const l0 = ((v1 - v2) * (u - u2) + (u2 - u1) * (v - v2)) / d;
      const l1 = ((v2 - v0) * (u - u2) + (u0 - u2) * (v - v2)) / d;
      const l2 = 1 - l0 - l1;
      if (l0 < 0 || l1 < 0 || l2 < 0) continue;
      const h = l0 * s.pos[p0 + this.ax] + l1 * s.pos[p1 + this.ax] + l2 * s.pos[p2 + this.ax];
      if (h > a) hits += 1;
    }
    return (hits & 1) === 1;
  }
}

/** A uniform 3D grid of a shell's triangles, for nearest-surface distance. */
class DistGrid {
  private readonly dims: [number, number, number];
  private readonly origin: [number, number, number];
  readonly cell: number;
  private readonly start: Uint32Array;
  private readonly items: Uint32Array;

  constructor(private readonly s: Shell) {
    const nTri = s.tri.length / 3;
    const ext = [s.bbox[3] - s.bbox[0], s.bbox[4] - s.bbox[1], s.bbox[5] - s.bbox[2]];
    const per = Math.max(8, Math.min(64, Math.round(Math.cbrt(nTri) * 2)));
    this.cell = Math.max(ext[0], ext[1], ext[2], 1e-6) / per;
    this.origin = [s.bbox[0], s.bbox[1], s.bbox[2]];
    this.dims = [
      Math.max(1, Math.floor(ext[0] / this.cell) + 1),
      Math.max(1, Math.floor(ext[1] / this.cell) + 1),
      Math.max(1, Math.floor(ext[2] / this.cell) + 1),
    ];
    const total = this.dims[0] * this.dims[1] * this.dims[2];
    const counts = new Uint32Array(total + 1);
    const visit = (fn: (cell: number, t: number) => void): void => {
      for (let t = 0; t < nTri; t++) {
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (let k = 0; k < 3; k++) {
          const p = s.tri[t * 3 + k] * 3;
          for (let a = 0; a < 3; a++) {
            const c = s.pos[p + a];
            if (c < lo[a]) lo[a] = c;
            if (c > hi[a]) hi[a] = c;
          }
        }
        const i0 = this.ci(lo[0], 0), i1 = this.ci(hi[0], 0);
        const j0 = this.ci(lo[1], 1), j1 = this.ci(hi[1], 1);
        const k0 = this.ci(lo[2], 2), k1 = this.ci(hi[2], 2);
        for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn((k * this.dims[1] + j) * this.dims[0] + i, t);
      }
    };
    visit((c) => { counts[c + 1] += 1; });
    for (let i = 0; i < total; i++) counts[i + 1] += counts[i];
    this.start = counts;
    this.items = new Uint32Array(counts[total]);
    const fill = new Uint32Array(total);
    visit((c, t) => { this.items[this.start[c] + fill[c]++] = t; });
  }

  private ci(x: number, a: number): number {
    const c = Math.floor((x - this.origin[a]) / this.cell);
    return c < 0 ? 0 : c >= this.dims[a] ? this.dims[a] - 1 : c;
  }

  /** Distance from a point to the nearest triangle, by rings of cells around the point's own cell. */
  distance(x: number, y: number, z: number): number {
    const ci = this.ci(x, 0), cj = this.ci(y, 1), ck = this.ci(z, 2);
    const maxR = Math.max(this.dims[0], this.dims[1], this.dims[2]);
    let best = Infinity;
    for (let r = 0; r <= maxR; r++) {
      for (let k = Math.max(0, ck - r); k <= Math.min(this.dims[2] - 1, ck + r); k++) {
        for (let j = Math.max(0, cj - r); j <= Math.min(this.dims[1] - 1, cj + r); j++) {
          for (let i = Math.max(0, ci - r); i <= Math.min(this.dims[0] - 1, ci + r); i++) {
            // Only the shell of the ring: the interior cells were examined by the smaller rings.
            if (Math.max(Math.abs(i - ci), Math.abs(j - cj), Math.abs(k - ck)) !== r) continue;
            const c = (k * this.dims[1] + j) * this.dims[0] + i;
            for (let q = this.start[c]; q < this.start[c + 1]; q++) {
              const d = this.pointTri(x, y, z, this.items[q]);
              if (d < best) best = d;
            }
          }
        }
      }
      // Anything in an unexamined ring is at least r cells away from the point.
      if (best <= r * this.cell) break;
    }
    return best;
  }

  /** Ericson, Real-Time Collision Detection 5.1.5: distance from a point to a triangle. */
  private pointTri(px: number, py: number, pz: number, t: number): number {
    const { s } = this;
    const a = s.tri[t * 3] * 3, b = s.tri[t * 3 + 1] * 3, c = s.tri[t * 3 + 2] * 3;
    const ax = s.pos[a], ay = s.pos[a + 1], az = s.pos[a + 2];
    const abx = s.pos[b] - ax, aby = s.pos[b + 1] - ay, abz = s.pos[b + 2] - az;
    const acx = s.pos[c] - ax, acy = s.pos[c + 1] - ay, acz = s.pos[c + 2] - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz;
    const d2 = acx * apx + acy * apy + acz * apz;
    let qx: number, qy: number, qz: number;
    if (d1 <= 0 && d2 <= 0) {
      qx = ax; qy = ay; qz = az;
    } else {
      const bpx = px - s.pos[b], bpy = py - s.pos[b + 1], bpz = pz - s.pos[b + 2];
      const d3 = abx * bpx + aby * bpy + abz * bpz;
      const d4 = acx * bpx + acy * bpy + acz * bpz;
      const cpx = px - s.pos[c], cpy = py - s.pos[c + 1], cpz = pz - s.pos[c + 2];
      const d5 = abx * cpx + aby * cpy + abz * cpz;
      const d6 = acx * cpx + acy * cpy + acz * cpz;
      const vc = d1 * d4 - d3 * d2;
      const vb = d5 * d2 - d1 * d6;
      const va = d3 * d6 - d5 * d4;
      if (d3 >= 0 && d4 <= d3) {
        qx = s.pos[b]; qy = s.pos[b + 1]; qz = s.pos[b + 2];
      } else if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const w = d1 / (d1 - d3);
        qx = ax + w * abx; qy = ay + w * aby; qz = az + w * abz;
      } else if (d6 >= 0 && d5 <= d6) {
        qx = s.pos[c]; qy = s.pos[c + 1]; qz = s.pos[c + 2];
      } else if (vb <= 0 && d2 >= 0 && d6 <= 0) {
        const w = d2 / (d2 - d6);
        qx = ax + w * acx; qy = ay + w * acy; qz = az + w * acz;
      } else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
        const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
        qx = s.pos[b] + w * (s.pos[c] - s.pos[b]);
        qy = s.pos[b + 1] + w * (s.pos[c + 1] - s.pos[b + 1]);
        qz = s.pos[b + 2] + w * (s.pos[c + 2] - s.pos[b + 2]);
      } else {
        const den = 1 / (va + vb + vc);
        const v = vb * den, w = vc * den;
        qx = ax + abx * v + acx * w; qy = ay + aby * v + acy * w; qz = az + abz * v + acz * w;
      }
    }
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
}

/** The per-B acceleration structures, built on first use because most shells are never a B. */
class Target {
  private rays: (RayGrid | null)[] = [null, null, null];
  private dist: DistGrid | null = null;
  constructor(readonly shell: Shell) {}

  private ray(a: number): RayGrid {
    return (this.rays[a] ??= new RayGrid(this.shell, a));
  }

  distanceGrid(): DistGrid {
    return (this.dist ??= new DistGrid(this.shell));
  }

  /** Majority vote of three axis parities. */
  inside(x: number, y: number, z: number): boolean {
    const p = [x, y, z];
    const vote = (a: number): boolean => this.ray(a).odd(p[(a + 1) % 3], p[(a + 2) % 3], p[a]);
    const v0 = vote(0), v1 = vote(1);
    if (v0 === v1) return v0;
    return vote(2);
  }
}

/* ------------------------------------------------------------------ the glass */

/** Glass samples exactly as the Viewer collects them (BodyOutline.collect): default organs, no fetus, no gravid-body uterus. */
function glassModel(shells: Shell[], body: OutlineBody): OutlineModel {
  const parts: Float32Array[] = [];
  for (const s of shells) {
    if (s.kind !== 'default' || s.id === 'fetus') continue;
    if (s.id === 'uterus' && body.weeks >= 6) continue;
    parts.push(organSamples(s.def, s.local));
  }
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  return outlineModel(all, body);
}

/* ------------------------------------------------------------------ main */

interface PairResult {
  a: string;
  b: string;
  depthMm: number;
  inside: number;
  vertices: number;
  fraction: number;
  deepestY: number;
  deepest: [number, number, number];
  sampled: number;
  contained: boolean;
}

interface OrganRow {
  id: string;
  kind: Kind;
  vertices: number;
  triangles: number;
  nonFinite: number;
  closed: boolean;
  boundaryEdges: number;
  nonManifoldEdges: number;
  glassMarginMm: number;
  glassWorstY: number;
}

function main(): void {
  const t0 = performance.now();
  const bodyName = process.env.BODY ?? 'male';
  const body = BODIES[bodyName];
  if (!body) throw new Error(`BODY must be one of ${Object.keys(BODIES).join(', ')}; got "${bodyName}"`);
  const kinds = new Set((process.env.KINDS ?? 'default,bones,muscles').split(',').map((s) => s.trim()) as Kind[]);
  const only = process.env.ONLY ? new Set(process.env.ONLY.split(',').map((s) => s.trim())) : null;
  const out = process.env.OUT ?? '';
  // OPEN_AS_B=1 lets an open tube (the bowel, the oesophagus) act as B anyway. Its parity is only
  // wrong for rays that run down its open end, which the three-axis vote mostly absorbs, so the
  // answer is approximate; it exists because the ileum opens into the caecum and both shells are
  // open tubes, so the strict rule can never show that known overlap. Off by default.
  const openAsB = process.env.OPEN_AS_B === '1';

  const ub = uterusBodyOf(body);
  // Every organ is built, whatever KINDS says, because the glass is fitted to the default ones.
  // KINDS then decides which of them are measured, as A or as B.
  const shells = organsOf(body).map((d) => buildShell(d, body, ub));
  const tBuilt = performance.now();
  const model = glassModel(shells, body);
  const tGlass = performance.now();

  const rows: OrganRow[] = [];
  for (const s of shells) {
    let worst = -Infinity;
    let worstY = 0;
    for (let i = 0; i < s.pos.length; i += 3) {
      const x = s.pos[i];
      if (!Number.isFinite(x)) continue;
      const f = model.field(x, s.pos[i + 1], s.pos[i + 2]);
      if (f > worst) {
        worst = f;
        worstY = s.pos[i + 1];
      }
    }
    rows.push({
      id: s.id, kind: s.kind, vertices: s.pos.length / 3, triangles: s.tri.length / 3, nonFinite: s.nonFinite,
      closed: s.closed, boundaryEdges: s.boundaryEdges, nonManifoldEdges: s.nonManifoldEdges, glassMarginMm: worst * 1000, glassWorstY: worstY,
    });
  }

  const measured = shells.filter((s) => kinds.has(s.kind) && s.id !== 'fetus' && s.nonFinite === 0);
  const targets = measured.filter((s) => s.closed || openAsB).map((s) => new Target(s));
  const pairs: PairResult[] = [];
  for (const a of measured) {
    if (only && !only.has(a.id)) continue;
    for (const t of targets) {
      const b = t.shell;
      if (b === a) continue;
      // The pelvic floor twin of the other sex is not in this body; shells here are already per body.
      if (a.bbox[0] > b.bbox[3] || a.bbox[3] < b.bbox[0] || a.bbox[1] > b.bbox[4] || a.bbox[4] < b.bbox[1] || a.bbox[2] > b.bbox[5] || a.bbox[5] < b.bbox[2]) continue;
      const insideIdx: number[] = [];
      const nA = a.pos.length / 3;
      for (let i = 0; i < nA; i++) {
        const x = a.pos[i * 3], y = a.pos[i * 3 + 1], z = a.pos[i * 3 + 2];
        if (x < b.bbox[0] || x > b.bbox[3] || y < b.bbox[1] || y > b.bbox[4] || z < b.bbox[2] || z > b.bbox[5]) continue;
        if (t.inside(x, y, z)) insideIdx.push(i);
      }
      if (insideIdx.length === 0) continue;
      const step = Math.max(1, Math.ceil(insideIdx.length / MAX_DEPTH_SAMPLES));
      const grid = t.distanceGrid();
      let deepest = 0;
      let at = insideIdx[0];
      let sampled = 0;
      for (let q = 0; q < insideIdx.length; q += step) {
        const i = insideIdx[q];
        const d = grid.distance(a.pos[i * 3], a.pos[i * 3 + 1], a.pos[i * 3 + 2]);
        sampled += 1;
        if (d > deepest) {
          deepest = d;
          at = i;
        }
      }
      const fraction = insideIdx.length / nA;
      pairs.push({
        a: a.id, b: b.id, depthMm: deepest * 1000, inside: insideIdx.length, vertices: nA, fraction,
        deepestY: a.pos[at * 3 + 1], deepest: [a.pos[at * 3], a.pos[at * 3 + 1], a.pos[at * 3 + 2]],
        sampled, contained: fraction >= CONTAINED_FRACTION,
      });
    }
  }
  pairs.sort((p, q) => q.depthMm - p.depthMm);
  const tDone = performance.now();

  /* ---- print ---- */
  const f1 = (x: number): string => x.toFixed(1);
  console.log(`GEOMETRY body=${bodyName} (${body.sex}, ${body.weeks} weeks) kinds=${[...kinds].join(',')} organs=${shells.length}`);
  console.log(`pregnancy displacement applied: ${ub && pushFraction(body.weeks) > 0 ? `YES (week ${body.weeks}: ${Object.keys(DISPLACED_ORGANS).join(', ')})` : 'no (not a gravid body)'}`);
  console.log(`time: build ${((tBuilt - t0) / 1000).toFixed(1)} s, glass ${((tGlass - tBuilt) / 1000).toFixed(1)} s, margins+pairs ${((tDone - tGlass) / 1000).toFixed(1)} s, total ${((tDone - t0) / 1000).toFixed(1)} s`);

  const bad = rows.filter((r) => r.nonFinite > 0);
  console.log(`\n(a) non-finite vertices: ${bad.length === 0 ? 'none in any organ' : bad.map((r) => `${r.id}=${r.nonFinite}`).join(', ')}`);

  const open = rows.filter((r) => !r.closed && kinds.has(r.kind));
  console.log(`\nOPEN SHELLS (${openAsB ? 'used as B anyway: OPEN_AS_B=1, approximate' : 'never used as B'}; edges on the open rim): ${open.length === 0 ? 'none' : ''}`);
  for (const r of open) console.log(`  ${r.id.padEnd(30)} ${r.boundaryEdges} open edges`);

  console.log('\n(b) GLASS MARGIN, mm (negative = inside the glass); the worst vertex of each organ');
  const glass = [...rows].sort((p, q) => q.glassMarginMm - p.glassMarginMm);
  for (const r of glass) {
    const flag = r.kind === 'muscles' && r.glassMarginMm > -1 ? '  <-- muscle within 1 mm of the skin or outside' : r.glassMarginMm > 0 ? '  <-- OUTSIDE the glass' : '';
    console.log(`  ${r.id.padEnd(30)} ${r.kind.padEnd(8)} ${f1(r.glassMarginMm).padStart(8)}  at y ${r.glassWorstY.toFixed(3)}${flag}`);
  }

  const ranked = pairs.filter((p) => !p.contained && p.depthMm >= PRINT_MIN_DEPTH_MM);
  console.log(`\n(c) PENETRATION, the ${TABLE_ROWS} deepest of ${ranked.length} pairs (A vertex inside closed B; depth is a lower bound)`);
  console.log('  A                              B                              depth mm   inside / verts      scene y');
  for (const p of ranked.slice(0, TABLE_ROWS)) {
    console.log(`  ${p.a.padEnd(30)} ${p.b.padEnd(30)} ${f1(p.depthMm).padStart(8)}   ${String(p.inside).padStart(6)} / ${String(p.vertices).padEnd(6)}    ${p.deepestY.toFixed(3)}`);
  }
  const nested = pairs.filter((p) => p.contained);
  console.log(`\nNESTED BY DESIGN (at least ${CONTAINED_FRACTION * 100} % of A inside B, not ranked): ${nested.length === 0 ? 'none' : ''}`);
  for (const p of nested) console.log(`  ${p.a} in ${p.b}  (${(p.fraction * 100).toFixed(1)} %, deepest ${f1(p.depthMm)} mm)`);

  if (out) {
    writeFileSync(out, JSON.stringify({ body: bodyName, ...body, kinds: [...kinds], displacementApplied: !!(ub && pushFraction(body.weeks) > 0), seconds: (tDone - t0) / 1000, organs: rows, pairs }, null, 1));
    console.log(`\nwrote ${out}`);
  }
}

main();
