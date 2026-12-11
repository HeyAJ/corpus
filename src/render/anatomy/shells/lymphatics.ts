import * as THREE from 'three';
import { mergeParts, tubeAlong, type V3 } from '../sdf';
import { warpOffsetY, warpPoint } from '../layout';
import { TRACHEA_CENTRELINE } from '../paths';
import { COLUMN_LEVELS, axisZ, shapeOf } from './vertebral_column';
import { buildCentrelines, type Centreline } from '../../vascular/centrelines';

/**
 * THE LYMPHATIC SYSTEM: the regional lymph-node groups, the lymphatic trunks, the cisterna chyli, the thoracic duct and the right lymphatic
 * duct. A LAYER organ of the lymph layer (`lymphatics` in organs.json, `layer: "lymph"`), built on first need like the skeleton and the muscles.
 *
 * WHAT IS NOT HERE, ON PURPOSE. The lymphoid ORGANS already exist inside other atlases and are not drawn a second time: the spleen (spleen.json),
 * the thymus (thymus.json), the tonsils of Waldeyer's ring (pharynx.json), the Peyer's patches and lacteals (intestine_small.json), the appendix
 * (intestine_large.json), the hilar lymph nodes of each lung (lung_l.json, lung_r.json) and the nodes at the upper outer edge of the breast
 * (breasts.json). This organ is the SYSTEM that joins them: what is between the organs.
 *
 * FRAME. The same as the vessels and the oesophagus: the unexploded body frame (+x the patient's right, +y up, +z forward, metres), which every
 * point here is authored in and then carried through `warpPoint` (the exploded stack's continuous offset), so a structure that lies on the
 * vertebral column or beside a vessel in the body frame still does after the stack is opened. The organ is in the `axial` group with position [0, 0, 0],
 * exactly like the oesophagus and the vertebral column. TWO FRAMES, AND WHICH STRUCTURE USES WHICH. The blood-vessel overlay is drawn in the SCENE frame, without the warp (see
 * nervous/NervousSystem.ts), but this organ warps every point it is given, so a node authored by sampling a vessel centreline used to stand `warpOffsetY` (25 mm in the abdomen, 45 mm
 * in the pelvis) below that vessel while the overlay was on. That was a fault, found when the layers were first shown together. The rule now: a structure that FOLLOWS A VESSEL is
 * authored at the inverse image of the drawn vessel's place (`unwarpPoint`, used by `strand` and by `fem`), so it appears beside the vessel on screen; a structure that follows the
 * VERTEBRAL COLUMN or an ORGAN (the cisterna chyli and the thoracic duct on the column front, the tracheobronchial and paratracheal nodes at the airway, the mesenteric nodes among
 * the loops of bowel, the axillary groups in the fossa the skeleton leaves) stays in the body frame and takes the warp, because the column and the organs are themselves warped. Above y 0.135
 * the warp is zero, so the neck and chest groups are in both frames at once. Why the vessel groups were moved and not the warp taken out of the organ: the column, the oesophagus and the
 * organs this organ lies against are all warped, and an organ whose parts disagree about the frame would pull the cisterna off the bodies it lies on.
 *
 * WHERE EACH THING LIES (Gray's, GRAYS42; all the sizes and counts below are schematic).
 *  - The NODE GROUPS are placed along THIS model's own vessel centrelines (src/data/vasculature.json through `buildCentrelines`), as nodes lie along
 *    vessels: the deep cervical chain along the internal jugular vein, the axillary nodes round the axillary artery (the model's subclavian-brachial
 *    arteries), the tracheobronchial nodes round the trachea's bifurcation, the para-aortic nodes beside the abdominal aorta, the mesenteric nodes along the
 *    superior and inferior mesenteric arteries and the arcades, the iliac nodes along the iliac arteries and the inguinal nodes at the top of the femoral vessels.
 *    A node is a bean drawn at a SCHEMATIC size and a SCHEMATIC count: Gray's names the groups, not how many nodes each holds, and no count here is a measurement.
 *  - The CISTERNA CHYLI is the dilated sac at the origin of the thoracic duct, at the level of L1 and L2, in front of the bodies of the vertebrae, to the RIGHT of the aorta
 *    (GRAYS42). It is drawn against the front of the lumbar column (`columnFront`), and it receives the two lumbar trunks and the intestinal trunk.
 *  - The THORACIC DUCT rises from the cisterna through the aortic hiatus of the diaphragm (at T12) between the aorta and the azygos vein, runs up the posterior mediastinum in front
 *    of the vertebral bodies and behind the oesophagus, inclines to the LEFT at about the level of T4 and T5, rises along the left border of the oesophagus into the root of
 *    the neck, arches over behind the carotid sheath and ends at the LEFT VENOUS ANGLE, the junction of the left internal jugular and subclavian veins (GRAYS42).
 *  - The RIGHT LYMPHATIC DUCT is short and is formed by the right jugular, subclavian and bronchomediastinal trunks; it ends at the RIGHT venous angle (GRAYS42).
 *  - The TRUNKS join where Gray's says: jugular trunk from the deep cervical chain, subclavian trunk from the apical axillary nodes, bronchomediastinal trunk from the
 *    mediastinal and bronchopulmonary nodes, lumbar trunks from the para-aortic nodes, intestinal trunk from the preaortic (mesenteric) nodes.
 *
 * THE VENOUS ANGLE, AND WHAT THE MODEL LACKS. vasculature.json has the internal jugular veins and the brachial veins but NO subclavian vein, so the junction of two
 * veins that Gray's names cannot be found as a crossing of two centrelines. The angle is therefore defined on the internal jugular centreline that does exist (see `venousAngle`): the
 * lowest sample of it that lies lateral to the trachea. The duct ends exactly on that centreline sample (distance 0; tests/render/lymphatics.test.ts measures it against
 * `buildCentrelines`). In this vessel file the left jugular runs on across the midline into the brachiocephalic vein, so the left angle (y 0.311) is higher than the right (y 0.268):
 * that is the model's vessel drawing, and the duct follows it.
 *
 * THE AXILLA IS NOT ON THE VESSEL LINE. vasculature.json was drawn before the skeleton: its brachial arteries start at x 0.098 and pass through the rib cage and the lung (the
 * lateral edge of the right lung at y 0.25 is x 0.108, the ribs reach 0.13). Nodes strung along that line would sit in the lung. The axillary groups are therefore placed in the
 * axillary fossa the skeleton leaves (between the chest wall and the humerus, x 0.14 to 0.15) at the HEIGHT of the vessels' start, found by probing the model's own shells for free space,
 * and the report says so.
 *
 * THE BODY'S OWN ERRORS THAT THIS FILE WORKS AROUND, plainly. (1) `bodyFrontAt` in vertebral_column.ts covers C1 to T3 only (and returns T3's face below it), so the lumbar front used for the
 * cisterna is `columnFront` below, which is the same formula over every level. (2) The model's abdominal aorta line sits at z -0.032 at L1, which is INSIDE the front of the lumbar vertebral
 * bodies (z -0.027): the vessel file and the bones disagree by about 5 mm. The cisterna is therefore placed against the bone and to the right of the aorta's line in x, and cannot also be "behind" it.
 * (3) There is no azygos vein, so "between the aorta and the azygos" is honoured as "to the right of the aorta, to the left of the cava".
 * (4) The model's pancreas hangs down the whole front of the lumbar column, the crura of the diaphragm cover what is left, and the small bowel fills the pelvic brim, so the preaortic root
 * nodes, the common iliac nodes and the lumbar and intestinal trunks are drawn in the one free gutter at the right of the column and the sacrum, and the left lumbar trunk crosses the midline
 * through the one slit between the crus and the bodies. Where a trunk or the thoracic duct still crosses the diaphragm shell (2 to 3 mm) that is the crus or the aortic hiatus, where Gray's has
 * them pass; the shell is a sheet with no opening drawn. No structure here is more than 0.5 mm inside any closed organ, bone or muscle shell (tests/qa/geometry.ts).
 * All radii, thicknesses and node counts are DRAWING CHOICES.
 */

/* ----------------------------------------------------------------------------- vessels */

let cache: Centreline[] | null = null;
/** The vessel centrelines as the overlay draws them (24 samples per segment), built once. */
function centrelines(): Centreline[] {
  if (!cache) cache = buildCentrelines();
  return cache;
}
const line = (id: string): Centreline => {
  const c = centrelines().find((l) => l.id === id);
  if (!c) throw new Error(`lymphatics: no vessel "${id}"`);
  return c;
};

/** A point at fraction t (0..1) of a vessel's sampled centreline, linearly between samples, and its unit tangent. */
export function vesselAt(id: string, t: number): { p: V3; dir: V3 } {
  const c = line(id);
  const f = Math.max(0, Math.min(1, t)) * (c.positions.length - 1);
  const i = Math.min(c.positions.length - 2, Math.floor(f));
  const k = f - i;
  const a = c.positions[i];
  const b = c.positions[i + 1];
  const tan = new THREE.Vector3().subVectors(b, a).normalize();
  return { p: [a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k], dir: [tan.x, tan.y, tan.z] };
}

/**
 * How far off the midline an internal jugular sample must be to count as the venous angle, metres. The model's left jugular line runs down across the midline into the brachiocephalic
 * vein, straight through the trachea (at x -0.0055 it is 1 mm from the trachea's axis), and a duct ending there would end inside the airway. The angle lies lateral to the trachea, so
 * the first sample beyond the tracheal wall (half-width 0.0095 at y 0.31, a measured 0.010) plus a clearance is used. The 0.015 is a DRAWING CHOICE that makes the left angle the
 * sample at (-0.0168, 0.3111, -0.0043); the right jugular line is already lateral all the way and its lowest sample (its end) is used.
 */
export const ANGLE_MIN_X = 0.015;

/**
 * The venous angle of one side: the LOWEST sample of that side's internal jugular centreline whose |x| is at least ANGLE_MIN_X (see the file comment). Returned as the sample
 * itself, so a duct that ends on it is ON the centreline.
 */
export function venousAngle(side: -1 | 1): V3 {
  const c = line(side < 0 ? 'jugular_l' : 'jugular_r');
  let best = c.positions[0];
  for (const p of c.positions) if (Math.abs(p.x) >= ANGLE_MIN_X && p.y < best.y) best = p;
  return [best.x, best.y, best.z];
}

/* ----------------------------------------------------------------------------- the column's front */

/**
 * The front face of the vertebral bodies at body height y, over EVERY level (`bodyFrontAt` stops at T3), by the same formula: each body's front face is a plane tilted with the
 * vertebra (the axis slope, capped at 0.5 as `placement` caps it), and between two bodies the line is joined linearly across the disc. Unexploded body frame.
 */
export function columnFront(y: number): number {
  const slope = (yy: number): number => Math.max(-0.5, Math.min(0.5, (axisZ(yy + 0.004) - axisZ(yy - 0.004)) / 0.008));
  const pts: [number, number][] = [];
  for (const l of COLUMN_LEVELS) {
    const s = shapeOf(l);
    const F = s.bodyZ + s.hd;
    const m = slope(l.y);
    const c = Math.cos(Math.atan(m));
    const sn = Math.sin(Math.atan(m));
    const zc = axisZ(l.y);
    for (const ly of [l.h / 2, -l.h / 2]) pts.push([l.y - F * sn + ly * c, zc + ly * sn + F * c]);
  }
  pts.sort((a, b) => b[0] - a[0]);
  if (y >= pts[0][0]) return pts[0][1];
  for (let i = 0; i < pts.length - 1; i++) {
    if (y <= pts[i][0] && y >= pts[i + 1][0]) {
      const f = (pts[i][0] - y) / (pts[i][0] - pts[i + 1][0] || 1);
      return pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f;
    }
  }
  return pts[pts.length - 1][1];
}

/* ----------------------------------------------------------------------------- building blocks */

/**
 * Display radius of a node's smallest axis and the elongation of its long axis along the vessel. DRAWING CHOICES: a node is drawn as a bean a few millimetres long. These radii were
 * 0.0028, 0.0011, 0.0013 and 0.0007 when the layer was built, and read as thin pale threads and specks at the full-body view; they were raised for legibility (with the layer's tint and
 * density in organs/layers.ts). 0.0042 and 0.0020 were tried first and pushed the axillary and paratracheal beans into the shoulder muscles and the trachea by up to 1.6 mm, which the
 * overlap probe (tests/qa/geometry.ts) caught, so these are the largest round values at which the probe lists no structure of this organ deeper than 0.3 mm in any closed organ, bone or muscle, in all five bodies.
 */
const NODE_R = 0.0036;
const NODE_LONG = 1.6;
/** Display radii of the trunks, the ducts and the collecting vessels. DRAWING CHOICES. */
export const TRUNK_R = 0.0014;
export const DUCT_R = 0.0017;
export const COLLECTOR_R = 0.0010;
/** Display radius of the cisterna chyli's sac and its half length. DRAWING CHOICES. */
export const CISTERNA_R = 0.0030;
const CISTERNA_HALF = 0.0095;
/** Where the sac lies in x: the right front corner of the L1 and L2 bodies, in the pocket the probe found free between the vertebral bodies, the right crus of the diaphragm and the pancreas. A drawing choice. */
const CISTERNA_X = 0.0165;

interface NodeSpec {
  /** Centre, body frame (unwarped). */
  c: V3;
  /** Long axis. */
  dir: V3;
  /** Scale on the node's display size (1 = NODE_R). */
  s: number;
}

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/**
 * The body-frame point that the exploded stack's warp carries to the SCENE point `p`: the inverse of `warpPoint` in y. This exists because the blood-vessel overlay is drawn in the
 * scene frame WITHOUT the warp, while this organ is `axial` and warps every point it is given. A node strung along a vessel by sampling the centreline and then warping it stood
 * `warpOffsetY` (25 mm in the abdomen, up to 45 mm in the pelvis) below the vessel it follows; a point that is to appear AT a drawn place has to be authored here as that place's
 * inverse image, so that `warpPoint(unwarpPoint(p)) = p` and the existing draw path (bean, pipe) needs no second code path.
 *
 * The warp is not monotonic inside the diaphragm band (y + offset falls by half again as fast as y rises across 0.110 to 0.135, because the abdominal offset is -25 mm over 25 mm of
 * height with a smoothstep), so two body heights can map to one scene height there. The root nearest the scene height is returned, found by a 0.5 mm scan and a bisection. Nothing
 * this organ authors lies in that band's fold (it is the crus and the liver dome, where the nodes of Gray's are not drawn), and the test measures the round trip.
 */
export function unwarpPoint(p: V3): V3 {
  const f = (y: number): number => y + warpOffsetY(y) - p[1];
  let best: number | null = null;
  let bestAbs = Infinity;
  for (let y = p[1] - 0.08; y < p[1] + 0.08; y += 0.0005) {
    const a = f(y);
    const b = f(y + 0.0005);
    if (a === 0 || a * b < 0) {
      let lo = y;
      let hi = y + 0.0005;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (f(lo) * f(mid) <= 0) hi = mid;
        else lo = mid;
      }
      const r = (lo + hi) / 2;
      if (Math.abs(r - p[1]) < bestAbs) {
        bestAbs = Math.abs(r - p[1]);
        best = r;
      }
    }
  }
  return [p[0], best ?? p[1], p[2]];
}

/**
 * Nodes strung along a vessel at the fractions `ts`, each moved by `off` (x already signed for the side), sized `s`. The vessel is the DRAWN one (the overlay's centreline, in the
 * scene frame) and `off` is a scene-frame offset from it, so the node is authored at the inverse image of that place (see `unwarpPoint`) and appears beside the vessel on screen.
 */
function strand(vessel: string, ts: number[], off: V3, s = 1): NodeSpec[] {
  return ts.map((t) => {
    const v = vesselAt(vessel, t);
    return { c: unwarpPoint(add(v.p, off)), dir: v.dir, s };
  });
}
/** A node at an explicit point with a long axis. */
const nodeAt = (c: V3, dir: V3 = [0, 1, 0], s = 1): NodeSpec => ({ c, dir, s });

/** A bean: an ellipsoid with its long axis along `dir`, built at the WARPED centre (a node is small, so only its centre need follow the warp). */
function bean(n: NodeSpec): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 10, 6);
  g.deleteAttribute('uv');
  const r = NODE_R * n.s;
  g.scale(r * NODE_LONG, r, r * 0.85);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), new THREE.Vector3(...n.dir).normalize());
  g.applyQuaternion(q);
  const w = warpPoint(n.c);
  g.translate(w[0], w[1], w[2]);
  return g;
}

/** A tube through body-frame points, carried through the warp. */
function pipe(points: V3[], r: number, radial = 6, tension = 0.5): THREE.BufferGeometry {
  const w = points.map((p) => warpPoint(p) as V3);
  return tubeAlong(w, () => r, { tubular: Math.max(12, points.length * 8), radial, tension });
}

/** A node's centre, for placing the vessels that join the groups. */
const centreOf = (nodes: NodeSpec[]): V3 => {
  const s: V3 = nodes.reduce((a, n) => add(a, n.c), [0, 0, 0] as V3);
  return [s[0] / nodes.length, s[1] / nodes.length, s[2] / nodes.length];
};

/** Run `f` for the left (-1) and then the right (+1) side and concatenate. */
const both = <T,>(f: (side: -1 | 1) => T[]): T[] => [...f(-1), ...f(1)];
const sfx = (side: -1 | 1): string => (side < 0 ? 'l' : 'r');

/* ----------------------------------------------------------------------------- the node groups */

/**
 * Every leaf node group, by atlas part id: bilateral groups are listed for both sides. Offsets are written for the RIGHT side and mirrored in x for the left
 * (`ox`: positive = away from the midline), then tuned against this model's own bones, muscles and organs (the geometry probe of the round that wrote this file).
 */
export function nodeGroups(): Record<string, NodeSpec[]> {
  const g: Record<string, NodeSpec[]> = {};
  const lat = (side: -1 | 1, ox: number, oy: number, oz: number): V3 => [side * ox, oy, oz];

  /* --- the neck. The deep cervical chain lies along the internal jugular vein, behind the sternocleidomastoid (GRAYS42); the upper group by the jugulodigastric
     region, the lower by the jugulo-omohyoid region. The submandibular nodes lie under the body of the mandible by the submandibular gland. --- */
  g.upper_deep_cervical_nodes = both((s) => [[0.026, 0.378, -0.012], [0.0265, 0.366, -0.018], [0.0265, 0.356, -0.02], [0.026, 0.347, -0.017]].map((p) => nodeAt(lat(s, p[0], p[1], p[2]), [0, 1, 0])));
  g.lower_deep_cervical_nodes = both((s) => strand(`jugular_${sfx(s)}`, [0.47, 0.53, 0.59, 0.64], lat(s, 0.0, 0, -0.0045)));
  g.submandibular_nodes = both((s) => [nodeAt(lat(s, 0.0225, 0.347, 0.012), [1, 0, 0.4]), nodeAt(lat(s, 0.0265, 0.346, 0.0145), [1, 0, 0.4], 0.9), nodeAt(lat(s, 0.0185, 0.348, 0.0165), [1, 0, 0.4], 0.9)]);

  /* --- the axilla: five groups round the axillary vessels (GRAYS42): apical at the apex by the first rib, central in the fat of the axilla, pectoral along the lower border of
     pectoralis minor (in front), subscapular along the subscapular vessels (behind), lateral along the axillary vein by the humerus. --- */
  g.apical_axillary_nodes = both((s) => [nodeAt(lat(s, 0.14, 0.25, 0.0), [0, 1, 0]), nodeAt(lat(s, 0.14, 0.248, 0.007), [0, 1, 0], 0.9), nodeAt(lat(s, 0.14, 0.252, -0.004), [0, 1, 0], 0.9)]);
  g.central_axillary_nodes = both((s) => [nodeAt(lat(s, 0.145, 0.23, 0.0), [0, 1, 0]), nodeAt(lat(s, 0.14, 0.24, 0.0), [0, 1, 0], 0.9), nodeAt(lat(s, 0.145, 0.22, 0.0), [0, 1, 0], 0.9)]);
  g.pectoral_axillary_nodes = both((s) => [nodeAt(lat(s, 0.145, 0.24, 0.03), [0, 1, 0]), nodeAt(lat(s, 0.145, 0.23, 0.02), [0, 1, 0], 0.9), nodeAt(lat(s, 0.14, 0.22, 0.02), [0, 1, 0], 0.9)]);
  g.subscapular_axillary_nodes = both((s) => [nodeAt(lat(s, 0.145, 0.24, -0.03), [0, 1, 0]), nodeAt(lat(s, 0.145, 0.23, -0.03), [0, 1, 0], 0.9), nodeAt(lat(s, 0.136, 0.22, -0.027), [0, 1, 0], 0.9)]);
  g.lateral_axillary_nodes = both((s) => [nodeAt(lat(s, 0.15, 0.21, 0.0), [0, 1, 0]), nodeAt(lat(s, 0.15, 0.2, 0.0), [0, 1, 0], 0.9), nodeAt(lat(s, 0.15, 0.19, 0.01), [0, 1, 0], 0.9)]);

  /* --- the mediastinum. Paratracheal nodes lie at the sides of the trachea, tracheobronchial nodes at its bifurcation and along the main bronchi (the carinal group below it),
     the anterior (prevascular) group in front of the great vessels, the posterior group beside the oesophagus and descending aorta. The bronchopulmonary (hilar) nodes are
     in the lung atlases. --- */
  g.paratracheal_nodes = both((s) => [0.305, 0.292, 0.28].map((y, i) => nodeAt(lat(s, 0.0135, y, TRACHEA_CENTRELINE[3][2] + 0.002 - 0.0004 * i), [0, 1, 0])));
  // The subcarinal node and the two bronchopulmonary-side nodes sit in the pockets the probe found free between the bronchi, the oesophagus and the left atrium (the model's carina is at y 0.254).
  g.tracheobronchial_nodes = [nodeAt([0.0, 0.234, -0.02], [1, 0, 0], 1.1), nodeAt([0.0085, 0.229, -0.0195], [0, 1, 0]), nodeAt([-0.0155, 0.23, -0.022], [0, 1, 0])];
  g.anterior_mediastinal_nodes = both((s) => [nodeAt(lat(s, 0.012, 0.262, 0.02), [0, 1, 0]), nodeAt(lat(s, 0.02, 0.255, 0.024), [0, 1, 0], 0.9)]);
  g.posterior_mediastinal_nodes = strand('aorta_thoracic', [0.5, 0.7, 0.9], [0.007, 0, -0.008]);

  /* --- the abdomen. The lateral aortic (para-aortic, lumbar) nodes lie on each side of the aorta on the psoas and the bodies of the lumbar vertebrae; the preaortic nodes cluster
     round the origins of the three unpaired arteries: coeliac, superior mesenteric and inferior mesenteric. --- */
  // Both strings follow the abdominal aorta AS DRAWN (the overlay's centreline, through `strand`), at the sides of it, because Gray's puts the lateral aortic nodes beside the aorta. They
  // used to be tied to the front of the column and then warped, which left them 25 mm below the drawn aorta. The aorta's own line is inside the lumbar bodies (see the file comment), so
  // the offsets are the probed free cells: the left string 17 mm to the left and 5 mm back, in the gutter lateral to the bodies where the pancreas does not reach; the right string 26 mm to
  // the right and 7 mm forward, between the aorta's line and the vena cava, below the liver. Both offsets and the heights along the aorta are DRAWING CHOICES.
  g.left_lateral_aortic_nodes = strand('aorta_abdominal', [0.2, 0.4, 0.6, 0.8], [-0.017, 0, -0.005], 0.9);
  g.right_lateral_aortic_nodes = strand('aorta_abdominal', [0.62, 0.74, 0.86], [0.026, 0, 0.007], 0.9);
  // The model's pancreas hangs down the whole front of the lumbar column and the crura of the diaphragm cover the rest, so there is no room directly in front of the aorta for the preaortic
  // (coeliac and mesenteric root) nodes where Gray's puts them. The two root nodes are drawn along the superior mesenteric artery AS DRAWN, 4 mm to the right and 6 mm forward of it
  // (a probed free cell, 13 to 15 mm from the liver and the stomach), and the intestinal trunk leaves from them. The coeliac nodes are not drawn: stated in the atlas.
  g.superior_mesenteric_nodes = [
    ...strand('sma', [0.6, 0.8], [0.004, 0, 0.006], 0.9),
    // The nodes of the mesentery among the loops of small bowel, in the pockets the probe found free between them (scene y -0.055 to -0.09; body y is 0.025 higher). They lie in the
    // mesentery, which is hung from the bowel and warped with it, so they stay in the body frame and are not strung on a vessel.
    nodeAt([-0.02, -0.03, 0.01], [0, 1, 0], 0.8),
    nodeAt([0.0, -0.045, 0.01], [0, 1, 0], 0.8),
    nodeAt([0.01, -0.065, 0.01], [0, 1, 0], 0.8),
    nodeAt([-0.02, -0.025, 0.02], [0, 1, 0], 0.8),
  ];
  g.inferior_mesenteric_nodes = strand('ima', [0.6, 0.72, 0.84], [0.004, 0, 0.01], 0.85);

  /* --- the pelvis. Common iliac nodes lie along the first part of the iliac artery, external iliac nodes along the rest of it (the model's iliac line carries the common and the external
     artery as one), internal iliac nodes deep to the division, next to the sacrum. --- */
  // The common iliac nodes are strung on the first half of the DRAWN iliac line, 4 mm lateral and 8 mm forward of it. Higher on that line (the first third, y -0.03 to -0.05) the model's pancreas
  // still hangs over the drawn artery, and a node there was 3 to 6 mm inside it; from 0.38 of the way down the cells beside the artery are free. The internal iliac nodes are strung on the
  // drawn iliac VEIN, which in this model runs back across the midline to the vena cava, 4 mm forward of it, next to the sacrum. Offsets and fractions are DRAWING CHOICES.
  g.common_iliac_nodes = both((s) => strand(`iliac_${sfx(s)}`, [0.38, 0.46, 0.54], lat(s, 0.004, 0, 0.008)));
  g.external_iliac_nodes = both((s) => strand(`iliac_${sfx(s)}`, [0.58, 0.72, 0.86], lat(s, 0.0075, 0, 0.0)));
  g.internal_iliac_nodes = both((s) => strand(`iliac_vein_${sfx(s)}`, [0.35, 0.5], lat(s, 0.0, 0, 0.004), 0.9));

  /* --- the groin. The superficial inguinal nodes lie in the fat below the inguinal ligament (a horizontal chain along it and a vertical chain along the great saphenous vein); the deep
     inguinal nodes lie medial to the femoral vein in the femoral canal. --- */
  const fem = (s: -1 | 1, t: number, off: V3, dir: V3): NodeSpec => nodeAt(unwarpPoint(add(vesselAt(`femoral_${sfx(s)}`, t).p, off)), dir);
  g.superficial_inguinal_nodes = both((s) => [fem(s, 0.06, lat(s, 0.014, 0.004, 0.022), [1, 0, 0]), fem(s, 0.1, lat(s, 0.018, 0, 0.022), [1, 0, 0]), fem(s, 0.2, lat(s, 0.012, 0, 0.024), [0, 1, 0])]);
  g.deep_inguinal_nodes = both((s) => strand(`femoral_${sfx(s)}`, [0.0, 0.07], lat(s, 0.001, 0, 0.003), 0.9));
  return g;
}

/** The nodes of each LEVEL-1 group are the union of its children's. */
export const GROUP_CHILDREN: Record<string, string[]> = {
  cervical_nodes: ['submandibular_nodes', 'upper_deep_cervical_nodes', 'lower_deep_cervical_nodes'],
  axillary_nodes: ['apical_axillary_nodes', 'central_axillary_nodes', 'pectoral_axillary_nodes', 'subscapular_axillary_nodes', 'lateral_axillary_nodes'],
  mediastinal_nodes: ['anterior_mediastinal_nodes', 'paratracheal_nodes', 'tracheobronchial_nodes', 'posterior_mediastinal_nodes'],
  para_aortic_nodes: ['left_lateral_aortic_nodes', 'right_lateral_aortic_nodes'],
  mesenteric_nodes: ['superior_mesenteric_nodes', 'inferior_mesenteric_nodes'],
  iliac_nodes: ['common_iliac_nodes', 'external_iliac_nodes', 'internal_iliac_nodes'],
  inguinal_nodes: ['superficial_inguinal_nodes', 'deep_inguinal_nodes'],
};

/* ----------------------------------------------------------------------------- the cisterna chyli and the ducts */

/** Where the cisterna chyli lies: the L1 and L2 vertebral bodies, centred on the L1/L2 disc, to the right of the aorta's line. Body frame. */
export function cisternaCentre(): V3 {
  const l1 = COLUMN_LEVELS.find((l) => l.id === 'l1')!;
  const l2 = COLUMN_LEVELS.find((l) => l.id === 'l2')!;
  const y = (l1.y - l1.h / 2 + (l2.y + l2.h / 2)) / 2;
  return [CISTERNA_X, y, columnFront(y) + CISTERNA_R + 0.0001];
}
/** Half-length of the sac (along y) and its radius, for the probe. */
export const CISTERNA_SIZE = { halfLength: CISTERNA_HALF, radius: CISTERNA_R };

/** A point of the duct's ascending part at body height y: against the front of the column, x given. */
const onColumn = (x: number, y: number, gap = 0.0007 + DUCT_R): V3 => [x, y, columnFront(y) + gap];

/** The thoracic duct from the top of the cisterna to the left venous angle, body frame: the abdominal and thoracic course, then the cervical arch. */
export function thoracicDuctPath(): { ascending: V3[]; arch: V3[] } {
  const c = cisternaCentre();
  const top = c[1] + CISTERNA_HALF;
  const ascending: V3[] = [
    [c[0], top, c[2]],
    // The duct leaves the top of the sac and comes in to the midline-right of the column through the aortic hiatus, to the right of the aorta and to the left of where the azygos would be.
    onColumn(0.0095, 0.038, 0.0007 + DUCT_R),
    onColumn(0.0055, 0.0503),
    onColumn(0.0055, 0.0957),
    onColumn(0.0055, 0.1411),
    onColumn(0.005, 0.1865),
    onColumn(0.0, 0.2092),
    onColumn(-0.007, 0.2319),
    onColumn(-0.0125, 0.2546),
  ];
  const a = venousAngle(-1);
  const arch: V3[] = [
    ascending[ascending.length - 1],
    onColumn(-0.0145, 0.2773),
    onColumn(-0.0165, 0.3),
    [-0.0215, 0.3195, columnFront(0.315) + 0.0085],
    [a[0] - 0.0035, a[1] + 0.004, a[2] - 0.0035],
    a,
  ];
  return { ascending, arch };
}

/** The right lymphatic duct: short, from the junction of the right trunks to the right venous angle. */
export function rightDuctPath(): V3[] {
  const a = venousAngle(1);
  return [[a[0] - 0.0035, a[1] + 0.0065, a[2] - 0.0055], [a[0] - 0.0012, a[1] + 0.0025, a[2] - 0.0022], a];
}

/**
 * The subclavian trunk's course from the axilla to the root of the neck, right side (mirrored for the left). It cannot run along the subclavian artery's line, which passes through the
 * lung apex in this model; the waypoints are the free cells the probe found over the apex, and the route is therefore much longer than a real subclavian trunk, which is short (Gray's).
 * A DRAWING CHOICE forced by the model's lung, and stated as one.
 */
const SUBCLAVIAN_ROUTE: V3[] = [[0.14, 0.258, 0.0], [0.1325, 0.2715, 0.0], [0.125, 0.285, 0.0], [0.115, 0.2965, -0.0075], [0.105, 0.304, -0.015], [0.0975, 0.308, -0.0075], [0.09, 0.31, 0.0], [0.08, 0.3175, 0.0075], [0.07, 0.329, 0.015], [0.06, 0.329, 0.015], [0.05, 0.329, 0.015], [0.0425, 0.321, 0.0015], [0.035, 0.314, -0.012]];

/** The trunks, body frame; each is a list of paths. */
export function trunkPaths(): Record<string, V3[][]> {
  const g = nodeGroups();
  const aL = venousAngle(-1);
  const jn = rightDuctPath()[0];
  const c = cisternaCentre();
  const cis = (dx: number, dy: number, dz: number): V3 => [c[0] + dx, c[1] + dy, c[2] + dz];
  const side = (list: NodeSpec[], s: -1 | 1) => list.filter((n) => Math.sign(n.c[0]) === s);
  const end = (s: -1 | 1): V3 => (s < 0 ? aL : jn);
  const sub = (s: -1 | 1): V3[] => [side(g.apical_axillary_nodes, s)[0].c, ...SUBCLAVIAN_ROUTE.map((p): V3 => [s * p[0], p[1], p[2]]), end(s)];
  const front = (y: number, x: number, gap = 0.0007 + TRUNK_R): V3 => [x, y, columnFront(y) + gap];
  return {
    jugular_trunks: [-1, 1].map((s) => [side(g.lower_deep_cervical_nodes, s as -1 | 1)[1].c, end(s as -1 | 1)]),
    subclavian_trunks: [-1, 1].map((s) => sub(s as -1 | 1)),
    bronchomediastinal_trunks: [-1, 1].map((s) => [side(g.paratracheal_nodes, s as -1 | 1).slice(-1)[0].c, [s * 0.0145, 0.296, 0.0], end(s as -1 | 1)]),
    // From the two root nodes in the right gutter up to the lower right side of the sac.
    intestinal_trunk: [[g.superior_mesenteric_nodes[0].c, [0.027, 0.0, -0.032], cis(0.0027, -0.0045, 0.0)]],
    // The left trunk crosses to the right in front of the bodies at the L1 level; the right one is short.
    lumbar_trunks: [
      [g.left_lateral_aortic_nodes[1].c, [-0.02, 0.034, -0.034], front(0.027, -0.012), front(0.025, 0.0), cis(-0.0005, 0.003, 0.0)],
      [g.right_lateral_aortic_nodes[1].c, cis(0.0, 0.0075, 0.0)],
    ],
  };
}
/** The collecting (efferent) vessels that carry lymph from group to group up the body: inguinal to external iliac to common iliac to lateral aortic. */
export function collectorPaths(): V3[][] {
  const g = nodeGroups();
  const out: V3[][] = [];
  for (const s of [-1, 1] as const) {
    const pick = (id: string): V3 => centreOf(g[id].filter((n) => Math.sign(n.c[0]) === s));
    // The last link runs up the side of the column to the LOWEST node of the lateral aortic string, round the lateral side of the pancreas head, which in this model hangs
    // down in front of the lumbar bodies (a straight line between the group centres cut 4.4 mm through it).
    const lowest = s < 0 ? g.left_lateral_aortic_nodes[3].c : g.right_lateral_aortic_nodes[2].c;
    const chain: V3[] = [pick('superficial_inguinal_nodes'), pick('deep_inguinal_nodes'), pick('external_iliac_nodes'), pick('common_iliac_nodes'), [s * 0.033, -0.03, -0.034], lowest];
    for (let i = 0; i < chain.length - 1; i++) out.push([chain[i], chain[i + 1]]);
  }
  return out;
}

/* ----------------------------------------------------------------------------- geometry per part */

const beans = (nodes: NodeSpec[]): THREE.BufferGeometry[] => nodes.map(bean);

/** Every part's geometry, one list per atlas id (the magnified node is the atlas file's own). Level-1 groups are the union of their children. */
export function lymphPartMap(): Record<string, THREE.BufferGeometry[]> {
  const m: Record<string, THREE.BufferGeometry[]> = {};
  const nodes = nodeGroups();
  for (const [id, list] of Object.entries(nodes)) m[id] = beans(list);
  for (const [parent, kids] of Object.entries(GROUP_CHILDREN)) m[parent] = kids.flatMap((k) => m[k].map((x) => x.clone()));

  const trunks = trunkPaths();
  const tubes = (paths: V3[][], r: number): THREE.BufferGeometry[] => paths.map((p) => pipe(p, r));
  m.jugular_trunks = tubes(trunks.jugular_trunks, TRUNK_R);
  // The subclavian routes are drawn through many waypoints with a looser spline, so that the curve cannot swing out of the free cells between them.
  m.subclavian_trunks = trunks.subclavian_trunks.map((p) => pipe(p, TRUNK_R, 6, 0.25));
  m.bronchomediastinal_trunks = tubes(trunks.bronchomediastinal_trunks, TRUNK_R);
  m.intestinal_trunk = tubes(trunks.intestinal_trunk, TRUNK_R);
  m.lumbar_trunks = tubes(trunks.lumbar_trunks, TRUNK_R);
  m.lymphatic_trunks = ['jugular_trunks', 'subclavian_trunks', 'bronchomediastinal_trunks', 'intestinal_trunk', 'lumbar_trunks'].flatMap((k) => m[k].map((x) => x.clone()));

  const c = cisternaCentre();
  const sac = new THREE.SphereGeometry(1, 12, 8);
  sac.deleteAttribute('uv');
  sac.scale(CISTERNA_R, CISTERNA_HALF, CISTERNA_R);
  const cw = warpPoint(c);
  sac.translate(cw[0], cw[1], cw[2]);
  m.cisterna_chyli = [sac];

  const d = thoracicDuctPath();
  m.thoracic_duct_ascending = [pipe(d.ascending, DUCT_R, 7)];
  m.thoracic_duct_arch = [pipe(d.arch, DUCT_R, 7)];
  m.thoracic_duct = [...m.thoracic_duct_ascending.map((x) => x.clone()), ...m.thoracic_duct_arch.map((x) => x.clone())];
  m.right_lymphatic_duct = [pipe(rightDuctPath(), DUCT_R, 7)];
  m.collecting_vessels = collectorPaths().map((p) => pipe(p, COLLECTOR_R, 5));
  return m;
}

/** One path lymph travels, for the droplets: points in the organ's (scene) frame, in the direction of flow. */
export interface LymphFlowPath {
  id: string;
  kind: 'duct' | 'trunk' | 'collector';
  points: V3[];
  /** The spline tension the vessel's tube is drawn with, so a droplet curve follows the tube (0.5 unless stated). */
  tension: number;
}

/**
 * Every path a droplet travels, WARPED (the frame the shell is drawn in) and in the direction lymph flows: up the collecting vessels, along the trunks, up the thoracic duct from
 * the cisterna and on to the venous angles. The detail file (the opened organ's own droplets) and the always-on renderer (src/render/lymph/LymphFlow.ts, while the layer is on)
 * read the same list, so the two can never disagree about where lymph goes.
 */
export function lymphFlowPaths(): LymphFlowPath[] {
  const w = (pts: V3[]): V3[] => pts.map((p) => warpPoint(p) as V3);
  const out: LymphFlowPath[] = [];
  const d = thoracicDuctPath();
  out.push({ id: 'thoracic_duct', kind: 'duct', tension: 0.5, points: w([...d.ascending, ...d.arch.slice(1)]) });
  out.push({ id: 'right_lymphatic_duct', kind: 'duct', tension: 0.5, points: w(rightDuctPath()) });
  const t = trunkPaths();
  for (const [name, list] of Object.entries(t)) list.forEach((p, i) => out.push({ id: `${name}_${i}`, kind: 'trunk', tension: name === 'subclavian_trunks' ? 0.25 : 0.5, points: w(p) }));
  collectorPaths().forEach((p, i) => out.push({ id: `collector_${i}`, kind: 'collector', tension: 0.5, points: w(p) }));
  return out;
}

/** The ids drawn once in the shell (leaves; the groups repeat them). */
export const SHELL_IDS = [
  ...Object.values(GROUP_CHILDREN).flat(),
  'jugular_trunks', 'subclavian_trunks', 'bronchomediastinal_trunks', 'intestinal_trunk', 'lumbar_trunks',
  'cisterna_chyli', 'thoracic_duct_ascending', 'thoracic_duct_arch', 'right_lymphatic_duct', 'collecting_vessels',
];

/** The shell: every node, trunk, duct and the cisterna in one geometry, in the organ's own (the body) frame. */
export function lymphatics(): THREE.BufferGeometry {
  const map = lymphPartMap();
  const all: THREE.BufferGeometry[] = [];
  for (const id of SHELL_IDS) for (const g of map[id]) all.push(g.clone());
  return mergeParts(all);
}
