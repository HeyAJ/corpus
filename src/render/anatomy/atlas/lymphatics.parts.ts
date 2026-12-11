import * as THREE from 'three';
import type { PartBuilder, PartGeometry } from '../parts';
import { mergeParts, tubeAlong, type V3 } from '../sdf';
import { lymphPartMap } from '../shells/lymphatics';

/**
 * THE INSIDE OF THE LYMPHATIC SYSTEM, in the organ's own frame (the body frame, origin [0, 0, 0]).
 *
 * TWO KINDS OF PART.
 *
 * (1) THE SYSTEM ITSELF. Every node group, node subgroup, trunk, duct, the cisterna chyli and the collecting vessels are the SAME geometry the shell is made from
 * (`lymphPartMap`, shells/lymphatics.ts, which says where each lies and why), drawn here under the id the atlas file (src/data/anatomy/lymphatics.json) gives it. A
 * level-1 group repeats its children's geometry, as the muscle atlases do: whole for the opened organ, and as its parts when the group is selected or the camera comes
 * near. The lymphoid organs that already exist (the spleen, the thymus, the tonsils, the Peyer's patches, the appendix, the hilar nodes of the lungs, the nodes of the
 * breast) are NOT drawn again here: they are in their own atlases.
 *
 * (2) ONE LYMPH NODE, MAGNIFIED. A node is a few millimetres across in this drawing and its inside cannot be seen at that size, so one is drawn far larger than life,
 * floating in front of the right groin beside the superficial inguinal group (the place the probe of the round that wrote this found free: at `NODE_AT`, in the fat in
 * front of the femoral vessels, clear of the thigh muscles and the bones). IT IS NOT TRUE SIZE OR PLACE, and the atlas summaries say so. As in the biceps's
 * sarcomere, every size, count and spacing is a DRAWING choice made so the structures can be told apart; the counts follow no textbook (a real node has many more
 * follicles and cords than are drawn). Gray's (GRAYS42) gives the layers and the order lymph crosses them: afferent lymphatic vessels pierce the convex capsule and open into
 * the subcapsular sinus; lymph percolates through the cortical sinuses (past the follicles, with their germinal centres), the paracortex, and the medullary sinuses between the
 * medullary cords, to leave by ONE efferent vessel at the hilum, where the artery enters and the vein leaves. A node has afferent vessels and one efferent, which is what makes
 * it a filter and not a junction.
 *
 * The node's frame: the long axis is x, the hilum faces up (+y, the way the lymph leaves) and the afferent vessels arrive from below (-y), because lymph from the leg comes up.
 */

/** Where the magnified node floats: scene (body) frame, metres. A free cell in front of the right femoral vessels (probed against every shell). A display choice. */
export const NODE_AT: V3 = [0.07, -0.15, 0.03];
/** Half-axes of the magnified node's outer envelope, metres. A display choice (the real node is a few millimetres). */
export const NODE_R: V3 = [0.0058, 0.0042, 0.0036];

const SEED = 0x6c79;
/** A small deterministic generator, so the schematic is the same on every build. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** A sphere scaled to the node's half-axes times `k`, at the node's centre (the local origin). */
function shellAt(k: number, w = 18, h = 12): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, w, h);
  g.deleteAttribute('uv');
  g.scale(NODE_R[0] * k, NODE_R[1] * k, NODE_R[2] * k);
  return g;
}
/** A small sphere (a follicle) at a local point. */
function ball(c: V3, r: number, w = 10, h = 7): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(r, w, h);
  g.deleteAttribute('uv');
  g.translate(c[0], c[1], c[2]);
  return g;
}
/** A tube of constant radius along a path. */
const rod = (pts: V3[], r: number, tubular = 8, radial = 6): THREE.BufferGeometry => tubeAlong(pts, () => r, { tubular, radial });

/** A point on the node's envelope scaled by k, in direction (dx, dy, dz) (need not be a unit vector). */
function onShell(d: V3, k: number): V3 {
  const l = Math.hypot(d[0] / NODE_R[0], d[1] / NODE_R[1], d[2] / NODE_R[2]) || 1;
  return [(d[0] / l) * k, (d[1] / l) * k, (d[2] / l) * k];
}

/** Direction vectors spread over a sphere (a Fibonacci lattice); `keep` filters them. */
function fib(n: number, keep: (d: V3) => boolean): V3[] {
  const out: V3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    const d: V3 = [Math.cos(i * golden) * r, y, Math.sin(i * golden) * r];
    if (keep(d)) out.push(d);
  }
  return out;
}

/** The magnified node, every part, in the node's local frame (centred on its own origin). */
function schematic(): Record<string, THREE.BufferGeometry[]> {
  const rand = rng(SEED);
  const m: Record<string, THREE.BufferGeometry[]> = {};
  m.lymph_node = [shellAt(1)];
  m.capsule = [shellAt(0.975)];
  m.subcapsular_sinus = [shellAt(0.92)];
  // The trabeculae run in from the capsule through the cortex as fibrous partitions: a handful of thin rods.
  m.trabeculae = fib(26, (d) => d[1] < 0.55 && Math.abs(d[2]) > 0.1)
    .slice(0, 9)
    .map((d) => rod([onShell(d, 0.96), onShell(d, 0.78), onShell(d, 0.6)], 0.00018, 6, 4));
  m.cortex = [shellAt(0.86)];
  // Follicles lie in the outer cortex under the subcapsular sinus, round the convex side; the hilum side is the medulla.
  const sites = fib(34, (d) => d[1] < 0.35).slice(0, 12);
  m.cortical_follicles = sites.map((d) => ball(onShell(d, 0.76), 0.00068 + 0.00012 * rand()));
  // A germinal centre is the pale centre of a SECONDARY follicle, which forms when B cells respond to antigen: drawn in every other follicle.
  m.germinal_centres = sites.filter((_d, i) => i % 2 === 0).map((d) => ball(onShell(d, 0.745), 0.00036));
  m.paracortex = [shellAt(0.6)];
  m.medulla = [(() => { const g = shellAt(0.34, 14, 9); g.translate(0, 0.0012, 0); return g; })()];
  // Medullary cords (lymphocytes and plasma cells in strings) and the sinuses between them, drawn as alternating rods radiating towards the hilum.
  const radial = fib(16, (d) => d[1] > -0.1 && d[1] < 0.9);
  m.medullary_cords = radial.slice(0, 6).map((d) => rod([[0, 0.0012, 0], onShell(d, 0.3)], 0.00026, 5, 5));
  m.medullary_sinuses = radial.slice(6, 12).map((d) => rod([[0, 0.0014, 0], onShell(d, 0.3)], 0.00018, 5, 5));
  // The hilum: the dimple where the vessels enter and leave, a ring on the upper pole.
  const ring = new THREE.TorusGeometry(0.0015, 0.00032, 6, 16);
  ring.deleteAttribute('uv');
  ring.rotateX(Math.PI / 2);
  ring.translate(0, NODE_R[1] * 0.93, 0);
  m.hilum = [ring];
  m.efferent_vessel = [rod([[0, 0.0016, 0], [0.0003, NODE_R[1] * 0.9, 0.0001], [0.0006, 0.0072, 0.0003], [0.0008, 0.0099, 0.0004]], 0.00055, 12)];
  m.hilar_artery = [rod([[-0.0014, 0.0099, 0.0008], [-0.0011, 0.0072, 0.0007], [-0.0006, NODE_R[1] * 0.9, 0.0004], [-0.0003, 0.0036, 0.0003]], 0.00036, 12)];
  m.hilar_vein = [rod([[0.0015, 0.0099, -0.0008], [0.0013, 0.0072, -0.0007], [0.0008, NODE_R[1] * 0.9, -0.0004], [0.0004, 0.0036, -0.0003]], 0.00042, 12)];
  // Afferent vessels pierce the convex capsule and open into the subcapsular sinus; several, because a node has several (Gray's).
  m.afferent_lymphatic_vessels = [-0.0024, 0, 0.0024].map((x, i) =>
    rod([[x * 1.5, -0.0098, (i - 1) * 0.0008], [x * 1.2, -0.0066, (i - 1) * 0.0006], [x, -0.0043, (i - 1) * 0.0003], [x * 0.95, -0.0034, (i - 1) * 0.0002]], 0.00042, 12),
  );
  return m;
}

/** Ids of the magnified node's parts: the atlas file lists them under `lymph_node`. */
export const NODE_PART_IDS = [
  'lymph_node', 'capsule', 'subcapsular_sinus', 'trabeculae', 'cortex', 'cortical_follicles', 'germinal_centres', 'paracortex',
  'medulla', 'medullary_cords', 'medullary_sinuses', 'hilum', 'efferent_vessel', 'hilar_artery', 'hilar_vein', 'afferent_lymphatic_vessels',
];

/** The path of lymph through the magnified node, local frame, afferent to efferent: for the detail file's flows. */
export const NODE_FLOW: V3[][] = [
  // through the middle: in below, over the subcapsular sinus, through the cortex and the paracortex, down the medullary sinuses, out at the hilum
  [[0, -0.0098, 0], [0, -0.0043, 0], [0.0016, -0.0033, 0.0004], [0.0024, -0.0008, 0.0003], [0.0014, 0.0016, 0], [0.0005, 0.0034, 0], [0.0003, 0.0072, 0.0003], [0.0008, 0.0099, 0.0004]],
  [[-0.0036, -0.0098, 0.0005], [-0.0032, -0.0037, 0.0004], [-0.0036, -0.0008, 0.0004], [-0.0021, 0.0014, 0], [-0.0006, 0.0034, 0], [0.0003, 0.0072, 0.0003], [0.0008, 0.0099, 0.0004]],
  [[0.0036, -0.0098, -0.0005], [0.0032, -0.0037, -0.0004], [0.0036, -0.0008, -0.0004], [0.0021, 0.0014, 0], [0.0006, 0.0034, 0], [0.0003, 0.0072, 0.0003], [0.0008, 0.0099, 0.0004]],
];

/** Every vertex of the magnified node, in the body frame: for a probe that checks it is clear of every neighbouring shell. */
export function schematicVertices(): V3[] {
  const out: V3[] = [];
  for (const list of Object.values(schematic())) {
    for (const g of list) {
      const p = g.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) out.push([p.getX(i) + NODE_AT[0], p.getY(i) + NODE_AT[1], p.getZ(i) + NODE_AT[2]]);
    }
  }
  return out;
}

export const parts: PartBuilder = () => {
  const out: PartGeometry[] = [];
  for (const [id, geometries] of Object.entries(lymphPartMap())) {
    out.push({ id, geometry: mergeParts(geometries.map((g) => g.clone())) });
  }
  for (const [id, geometries] of Object.entries(schematic())) {
    const merged = mergeParts(geometries.map((g) => g.clone()));
    merged.translate(NODE_AT[0], NODE_AT[1], NODE_AT[2]);
    out.push({ id, geometry: merged });
  }
  return out;
};
