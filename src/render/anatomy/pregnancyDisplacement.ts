/**
 * PREGNANCY DISPLACEMENT: how the body makes room for the growing uterus. Pure, no three.js.
 *
 * WHAT WAS WRONG, FIRST. The gravid uterus was drawn on top of the abdomen as if nothing else were
 * there. Measured on the model's own meshes (auditor aur, 2026-11): at 28 and 40 weeks it
 * reached 40 and 43 mm into the small intestine, 55 and 56 mm into the large, 25 and 42 mm into
 * the gallbladder, 8 and 21 mm into the stomach, 49 mm into the diaphragm and 29 mm into the
 * liver at term, and 62 and 87 mm through the muscles of the abdominal wall. A first field fixed
 * those by moving a LIST of nine organs radially out of the uterus.
 *
 * WHAT WAS WRONG, SECOND (audit round 3, agent pg). A list is the wrong shape for the answer. The
 * organs that were moved collided with the ones that were not: at 40 weeks the diaphragm and the
 * liver sat 34 and 31 mm inside the right lung, the stomach 17 mm inside the heart, the large
 * intestine 13 mm inside the spleen, the small intestine 10 mm inside the right kidney, and at 28
 * weeks the small intestine and pancreas 9 mm inside the vertebral column. The vessel and nerve
 * overlays and the hormone arcs did not follow a moved organ at all. All of it has one cause: two
 * shapes that did not overlap before can overlap after if only one of them is moved.
 *
 * THE PRINCIPLE. A continuous, one-to-one map of space cannot make two shapes that were apart
 * meet. So the field below is ONE map and it is applied to EVERY soft structure (every organ of
 * the body except the uterus, the fetus and the bones; the muscle layer; the vessel centrelines;
 * the nerve paths; the hormone anchors). Nothing that did not overlap before can overlap after,
 * whatever it is, because it is the same map for both. The bones do not move (the skeleton here
 * is rigid), so a structure the field drives toward a bone is the one risk that remains; the
 * measured numbers are in the report for this round and in `docs/MODEL_LIMITATIONS.md`.
 *
 * THE MAP. Every point moves along its own ray from a SOURCE point, the way the old rule did,
 * and a radial map of that kind is one-to-one whatever it does along each ray, provided that
 * along each ray it is increasing. Along the ray in direction u the point's distance d from the
 * source becomes g(d):
 *
 *     T(u)  distance from the source to the surface of the push body in direction u
 *     d0    = T + m(T)                 the cleared distance: the uterus plus a display margin
 *     room  = T * (Reff(u) - 1) + MIN_ROOM_M
 *     Dr    = d0 + room                the reach: beyond it nothing moves
 *     g(d)  = d0 + room * (d / Dr)^k,  k = Dr / room,    d < Dr
 *     g(d)  = d                                          d >= Dr
 *
 * Three properties make it safe, and the unit test checks each. (1) CLEARANCE: g(d) >= d0 for
 * every d, so a point anywhere inside the uterus ends on or outside the inflated surface, however
 * deep it was. (2) NO FOLDING: g'(d) = (d / Dr)^(k - 1) is positive, and it equals 1 at Dr where
 * g meets the identity, so the map is a one-to-one, C1 join with the unmoved body: a shell
 * cannot tear or turn inside out and the push dies out smoothly. Reff, T and m vary smoothly with
 * the direction, so neighbouring rays do not tear apart either. (3) HONEST COMPRESSION: what lay
 * inside the uterus's footprint is not slid out whole (the model's abdomen is 15 cm from front
 * to back and the term uterus is 16 cm across, so there is nowhere to slide it to); it is draped
 * round the uterus, thinner than before, which is what the bowel does at term.
 *
 * THE ANISOTROPY (what the obstetric texts describe, and what the user asked for). The uterus
 * grows OUT OF THE PELVIS and FORWARD against the abdominal wall; the structures behind it (the
 * vertebral column, the aorta and cava, the kidneys, the pancreas) are barely moved, and a push
 * into the spine would be driven into a bone that cannot give way. Three display choices give
 * that, all inside the one map:
 *   - the source lies in the BACK and LOW part of the push body (SOURCE_BACK, SOURCE_LOW), so the
 *     distance to the surface behind and below it is a few millimetres and nothing there is
 *     driven backward or down; almost the whole push is forward, upward and sideways;
 *   - the reach is shortened for rays that point backward (BACK_FROM..BACK_TO) or down
 *     (DOWN_FROM..DOWN_TO), so tissue behind the uterus at any height, and the pelvic floor
 *     below it, is left where it is;
 *   - the reach is shortened for rays that point steeply up (REACH_UP), so the thorax, whose
 *     ribs cannot give way, is not driven upward as far as the upper abdomen.
 * These are all choices about how far the push reaches, never about its direction, so none of
 * them can fold the map.
 *
 * WHAT IS CITED AND WHAT IS NOT. The SIZE of every push comes from the model's own uterus
 * (the push-out-of-the-uterus rule), not from a textbook number: no source was found that gives
 * a displacement in millimetres for each organ, and none was invented. The one literature
 * magnitude is for the diaphragm and is a CROSS-CHECK, not an input: the resting diaphragm ends
 * pregnancy displaced upward by 1.5 to 4 cm (LoMauro et al., J Appl Physiol 2019, summarising
 * early chest radiographs) or about 5 cm (LoMauro and Aliverti, Breathe 2015;11:297). The
 * appendix is part of the large-intestine shell, so it is carried up and laterally with the
 * caecum, which is what Baer, JAMA 1932 98:1359 describes. The heart's own displacement
 * (upward, to the left, rotated forward) is NOT encoded: no exact source was in hand, so the
 * field alone carries it, by the same rule as everything else. Every constant named DISPLAY
 * below is a drawing choice, not a measurement.
 *
 * THE SAME MAP ON THE GPU. The vessel, nerve and flow-particle overlays are tens of thousands of
 * vertices that never change on the CPU, so they apply the field in their vertex shaders
 * (`PREGNANCY_FIELD_GLSL`, generated from the very constants below) instead of rebuilding
 * their geometry at every week of a time-lapse. The CPU and GPU versions are the same
 * arithmetic; the unit test compares the GLSL text's constants against this file's.
 */

import { Euler, Matrix4 } from 'three';
import organsFile from '../../data/organs.json';
import { organDef, organPosition } from './layout';
import { gravidShape, lowerSegment } from './models';

type V3 = readonly [number, number, number];

/** The ellipsoid the uterus occupies, in the same frame as the points passed in (the world). */
export interface UterusBody {
  centre: V3;
  radii: V3;
  /**
   * The lower uterine segment where it joins the body: a sphere the push must clear as well. WHY:
   * the body ellipsoid ends at the fundus-to-segment junction, but the model's uterus (see
   * `lowerSegment` in models.ts) runs on down and back from there, and the rectosigmoid colon and
   * the lowest loops of the small bowel lie in that part and were left 21 to 24 mm inside it.
   * Optional: absent, the push clears the ellipsoid alone.
   */
  neck?: { centre: V3; radius: number };
}

/**
 * Legacy: the field no longer has kinds. Kept as a one-member type so that callers written for the
 * list-based version (`tests/qa/geometry.ts`) still compile; every organ takes the same map.
 */
export type DisplacedKind = 'soft';

/** Organs that take part in the pregnancy but never in the push: the uterus is what pushes. */
const NOT_PUSHED = new Set(['uterus', 'fetus']);

/**
 * Whether a structure of the organ registry is moved by the field: every soft organ (every
 * default organ and every muscle) except the ones that make up the pregnancy itself. The
 * skeleton (`layer: 'bones'`) is rigid and stays.
 */
export function isDisplacedOrgan(id: string, layer: string | undefined): boolean {
  return layer !== 'bones' && !NOT_PUSHED.has(id);
}

/**
 * Every organ id the field moves, by the registry. Kept as the old name so that the measuring
 * tool, which reads it, sees the complete list.
 */
export const DISPLACED_ORGANS: Readonly<Record<string, DisplacedKind>> = Object.fromEntries(
  (organsFile as unknown as { organs: { id: string; layer?: string }[] }).organs
    .filter((o) => isDisplacedOrgan(o.id, o.layer))
    .map((o) => [o.id, 'soft' as const]),
);

/** Gap left between a displaced structure and the uterus, metres. A DISPLAY choice. */
export const DISPLAY_MARGIN_M = 0.004;
/** The margin fades in over this much distance from the source, so that a ray that only grazes the body gets none. A DISPLAY choice. */
export const MARGIN_FULL_T_M = 0.03;
/**
 * Reach of the push, in distances to the push body's surface, for a ray that points sideways or
 * forward: beyond (REACH_SIDE) times that distance nothing moves. A DISPLAY choice. Larger reaches
 * thin a deep organ less and move distant organs a little more; 2.4 was the old rule's single value.
 */
export const REACH_SIDE = 2.4;
/**
 * The same, for a ray that points straight up. A DISPLAY choice, shorter than the side reach so that
 * the thorax is lifted less than the upper abdomen: the rib cage does not move, so a lung driven up
 * as far as the liver would be driven into the first ribs. It still has to leave the diaphragm and
 * the lung bases room to rise, which the cited 1.5 to 5 cm cross-check asks for. History: 1.75
 * lifted the dome of the diaphragm 14 mm at term, under the low end of that cross-check; 2.1 lifts it
 * 28 mm (the liver's top 33 mm, the heart's base 14 mm, the top of the lungs and the heart not at all)
 * and puts no lung into the rib cage and no new overlap over 0.5 mm anywhere but the liver's top
 * 0.4 to 0.7 mm into the lowest ribs. Both numbers are the model's, not the literature's.
 */
export const REACH_UP = 2.1;
/** A ray's vertical component (u.y) at which the reach starts to fall from REACH_SIDE, and at which it has reached REACH_UP. A DISPLAY choice. */
export const UP_FROM = 0.35;
export const UP_TO = 0.92;
/**
 * A ray's backward component (u.z, negative is toward the back) below which the reach is the
 * minimum and above which it is full. A DISPLAY choice: it is what leaves the spine, the aorta,
 * the kidneys and the pancreas alone.
 */
export const BACK_FROM = -0.28;
export const BACK_TO = 0.12;
/**
 * The same for a ray's downward component (u.y): below DOWN_FROM the reach is the minimum, above
 * DOWN_TO it is full. A DISPLAY choice: the pelvic floor, the bladder and the bony pelvis lie
 * below the source and cannot give way, so nothing is pushed down into them.
 */
export const DOWN_FROM = -0.5;
export const DOWN_TO = -0.05;
/**
 * The same for a ray's sideways component (|u.x|): above LATERAL_FROM the reach starts to fall and
 * at LATERAL_TO it is the minimum. A DISPLAY choice: the bony pelvis and the lower ribs close in on
 * the flanks, and bowel or lung driven sideways past the uterus's own width is driven into them, so
 * what lies beside the uterus is pushed up and forward but not out.
 */
export const LATERAL_FROM = 0.55;
export const LATERAL_TO = 0.95;
/** The reach beyond the surface that even a ray pointing backward keeps, metres: g must be able to meet the identity. A DISPLAY choice. */
export const MIN_ROOM_M = 0.004;
/**
 * Where the rays start, as a fraction of the push body's semi-axes from its centre: BACK of the
 * way to the back, LOW of the way to the bottom. A DISPLAY choice (it must keep the source inside
 * the body: SOURCE_BACK^2 + SOURCE_LOW^2 < 1). Near the back and bottom surface the distance to
 * the surface behind and below is a few millimetres, so nothing is pushed backward or down.
 */
export const SOURCE_BACK = 0.6;
export const SOURCE_LOW = 0.7;
/** The uterus leaves the true pelvis, and so starts to push, between these weeks. */
export const PUSH_FROM_WEEK = 6;
export const PUSH_FULL_WEEK = 10;

/**
 * The ellipsoid the push is measured from: the uterine body extended DOWN, with the top (the
 * fundus) and the width unchanged, until its bottom is `LOWEST_Y` above the os. WHY: once the body
 * rises out of the pelvis it is joined to the cervix by the lower segment, which is not part of the
 * body ellipsoid; the sigmoid colon and the lowest loops of the small bowel lie round that segment
 * and were left inside it (20 mm at 28 and 40 weeks). Reaching down to the cervix's top clears them.
 * `body` is in the same frame as the points; `lowestY` is the frame's y of the extended bottom.
 */
export function reachBody(body: UterusBody, lowestY: number): UterusBody {
  const top = body.centre[1] + body.radii[1];
  const bottom = Math.min(body.centre[1] - body.radii[1], lowestY);
  const out: UterusBody = { centre: [body.centre[0], (top + bottom) / 2, body.centre[2]], radii: [body.radii[0], (top - bottom) / 2, body.radii[2]] };
  if (body.neck) out.neck = body.neck;
  return out;
}

/**
 * Height above the external os to which the push's ellipsoid reaches down, metres. A DISPLAY choice.
 * It was 0.02 (the top of the cervix) when the ellipsoid alone had to cover the lower segment; that
 * made the ellipsoid, which is as wide at its bottom as the body, take in the dome of the bladder
 * and the pelvic bones beside it, and drove bowel and bladder 4 to 5 mm into the pelvis. The lower
 * segment is now cleared by the `neck` sphere, so the ellipsoid stops 0.07 above the os, level with
 * the top of the bladder (BLADDER_TOP_Y in models.ts), and nothing below that is pushed.
 */
export const REACH_LOWEST_Y = 0.07;

/**
 * The body the push is measured from, in the world frame, for a gestational week of a female
 * body: the uterine ellipsoid reaching down to REACH_LOWEST_Y above the os, plus the neck sphere
 * at the top of the lower segment. Null before the uterus is a gravid body. One function, used
 * by the organs, the vessel, nerve and hormone overlays and the measuring tool, so that they can
 * never disagree about where the uterus is.
 */
export function uterusFieldBody(weeks: number): UterusBody | null {
  if (!(weeks >= PUSH_FROM_WEEK)) return null;
  const shape = gravidShape(weeks);
  const o = organPosition(organDef('uterus'));
  const segment = lowerSegment(shape);
  const last = segment[segment.length - 1];
  const neck = last ? { centre: [o.x + last.b[0], o.y + last.b[1], o.z + last.b[2]] as V3, radius: last.rb } : undefined;
  return reachBody(
    { centre: [o.x + shape.centre[0], o.y + shape.centre[1], o.z + shape.centre[2]], radii: shape.radii, neck },
    o.y + REACH_LOWEST_Y,
  );
}

/** How much of the push is applied at a week: 0 before the uterus is a gravid body, 1 once it is. */
export function pushFraction(weeks: number): number {
  const c = Math.max(0, Math.min(1, (weeks - PUSH_FROM_WEEK) / (PUSH_FULL_WEEK - PUSH_FROM_WEEK)));
  return c * c * (3 - 2 * c);
}

/**
 * The field for one week with everything that does not depend on the point worked out once: the
 * ellipsoid, the source and the fraction. A prepared field is what the per-vertex loops and the
 * shader uniforms use.
 */
export interface PreparedField {
  fraction: number;
  centre: V3;
  radii: V3;
  source: V3;
  /** The source in the ellipsoid's own normalised coordinates, for the exit-distance quadratic. */
  qs: V3;
  /** The neck sphere (centre and radius) or null, as in `UterusBody`; used only when the source lies inside it. */
  neck: { centre: V3; radius: number } | null;
  /** An upper bound on how far from the source anything can move; points farther than this are skipped without further work. */
  maxReach: number;
}

/** Prepare the field for a week and body, or null when this week moves nothing. */
export function prepareField(weeks: number, body: UterusBody): PreparedField | null {
  const fraction = pushFraction(weeks);
  if (fraction <= 0) return null;
  const [cx, cy, cz] = body.centre;
  const [, ry, rz] = body.radii;
  const source: V3 = [cx, cy - SOURCE_LOW * ry, cz - SOURCE_BACK * rz];
  const qs: V3 = [0, -SOURCE_LOW, -SOURCE_BACK];
  // The neck is a second body the rays must clear; it only takes part when the source lies inside
  // it, because the exit distance used in `displaceWith` is meaningless for a ray that starts
  // outside the sphere.
  let neck: PreparedField['neck'] = null;
  if (body.neck) {
    const sd = Math.hypot(source[0] - body.neck.centre[0], source[1] - body.neck.centre[1], source[2] - body.neck.centre[2]);
    if (sd < body.neck.radius) neck = body.neck;
  }
  const f: PreparedField = { fraction, centre: body.centre, radii: body.radii, source, qs, neck, maxReach: 0 };
  // An upper bound on how far from the source anything can move: the reach along 400 evenly spread
  // directions, plus a tenth for the directions in between (the reach is smooth in the direction).
  // A bound from the largest exit distance and the largest reach multiple would be 0.63 m at term
  // and would put the head inside the push; the real reach is under half of that.
  let widest = 0;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < 400; i++) {
    const uy = 1 - (2 * (i + 0.5)) / 400;
    const rr = Math.sqrt(Math.max(0, 1 - uy * uy));
    const th = i * golden;
    const r = reachAlong(f, rr * Math.cos(th), uy, rr * Math.sin(th));
    if (r.dr > widest) widest = r.dr;
  }
  f.maxReach = 1.1 * widest;
  return f;
}

/**
 * The geometry of one ray from the source: how far the body extends along it (`t`), the cleared
 * distance (`d0`), the room beyond it and the reach (`dr` = d0 + room). Shared by the field and by
 * the bound on its reach, so they cannot disagree.
 */
function reachAlong(f: PreparedField, ux: number, uy: number, uz: number): { t: number; d0: number; room: number; dr: number } {
  // Distance along the ray from the source to the ellipsoid: positive root of |q_s + t v| = 1.
  const vx = ux / f.radii[0];
  const vy = uy / f.radii[1];
  const vz = uz / f.radii[2];
  const qa = vx * vx + vy * vy + vz * vz;
  const qb = 2 * (vx * f.qs[0] + vy * f.qs[1] + vz * f.qs[2]);
  const qc = f.qs[0] * f.qs[0] + f.qs[1] * f.qs[1] + f.qs[2] * f.qs[2] - 1;
  let t = (-qb + Math.sqrt(qb * qb - 4 * qa * qc)) / (2 * qa);
  if (f.neck) {
    // The same exit distance for the neck sphere; the push body is whichever reaches farther along
    // this ray, so it is the union of the two (as seen from the source). Both are smooth in the
    // direction, so the union has a crease where the two meet, which does not affect the map being
    // one-to-one (it is still increasing along every ray).
    const ex = f.source[0] - f.neck.centre[0];
    const ey = f.source[1] - f.neck.centre[1];
    const ez = f.source[2] - f.neck.centre[2];
    const nb = ux * ex + uy * ey + uz * ez;
    const nc = ex * ex + ey * ey + ez * ez - f.neck.radius * f.neck.radius;
    const tn = -nb + Math.sqrt(nb * nb - nc);
    if (tn > t) t = tn;
  }
  // How far the push reaches along this ray, as a multiple of t: full to the sides and forward,
  // shorter straight up, shortest toward the back, down and out to the flanks.
  const up = smooth01((uy - UP_FROM) / (UP_TO - UP_FROM));
  const sideways = REACH_SIDE + (REACH_UP - REACH_SIDE) * up;
  const reach =
    1 +
    (sideways - 1) *
      smooth01((uz - BACK_FROM) / (BACK_TO - BACK_FROM)) *
      smooth01((uy - DOWN_FROM) / (DOWN_TO - DOWN_FROM)) *
      (1 - smooth01((Math.abs(ux) - LATERAL_FROM) / (LATERAL_TO - LATERAL_FROM)));
  const margin = DISPLAY_MARGIN_M * smooth01(t / MARGIN_FULL_T_M);
  const d0 = t + margin;
  const room = t * (reach - 1) + MIN_ROOM_M;
  return { t, d0, room, dr: d0 + room };
}

function smooth01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/**
 * The displacement of the world point (x, y, z), written to `out`. Zero outside the reach.
 * `f` comes from `prepareField`; pass the same one for every vertex of a week.
 */
export function displaceWith(f: PreparedField, x: number, y: number, z: number, out: [number, number, number]): void {
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  const dx = x - f.source[0];
  const dy = y - f.source[1];
  const dz = z - f.source[2];
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (d < 1e-9 || d >= f.maxReach) return;
  const ux = dx / d;
  const uy = dy / d;
  const uz = dz / d;
  const { d0, room, dr } = reachAlong(f, ux, uy, uz);
  if (d >= dr) return;
  const g = d0 + room * Math.pow(d / dr, dr / room);
  const move = f.fraction * (g - d);
  out[0] = ux * move;
  out[1] = uy * move;
  out[2] = uz * move;
}

/**
 * The displacement of the point (x, y, z), written to `out`: the one field, for every soft
 * structure. Zero outside the reach and before the uterus is a gravid body. `kind` is ignored;
 * it exists so that the list-based callers keep working.
 */
export function pregnancyDisplacement(weeks: number, body: UterusBody, _kind: DisplacedKind | string, x: number, y: number, z: number, out: [number, number, number]): void {
  const f = prepareField(weeks, body);
  if (!f) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return;
  }
  displaceWith(f, x, y, z, out);
}

/**
 * Whether anything inside the sphere (`cx, cy, cz`, `r`) can be moved by the prepared field: false
 * means the whole sphere lies beyond the reach, so the structure can be skipped without a loop.
 */
export function fieldMayTouch(f: PreparedField, cx: number, cy: number, cz: number, r: number): boolean {
  return Math.hypot(cx - f.source[0], cy - f.source[1], cz - f.source[2]) - r < f.maxReach;
}

/**
 * Write `live = base + displacement` for a whole vertex array. `origin` is the structure's place
 * in the world; `rot` is its rotation as the 16 column-major elements of a three.js Matrix4 (or
 * null for none), because the field is a function of the WORLD point and a kidney or a spleen is
 * drawn turned. The displacement is carried back into the structure's own frame by the transpose.
 * Returns the number of vertices that moved. Pure and allocation-free.
 */
export function displaceArray(f: PreparedField, base: Float32Array, live: Float32Array, origin: V3, rot: ArrayLike<number> | null): number {
  const out: [number, number, number] = [0, 0, 0];
  let moved = 0;
  for (let i = 0; i < base.length; i += 3) {
    const x = base[i];
    const y = base[i + 1];
    const z = base[i + 2];
    let wx = x;
    let wy = y;
    let wz = z;
    if (rot) {
      wx = rot[0] * x + rot[4] * y + rot[8] * z;
      wy = rot[1] * x + rot[5] * y + rot[9] * z;
      wz = rot[2] * x + rot[6] * y + rot[10] * z;
    }
    displaceWith(f, wx + origin[0], wy + origin[1], wz + origin[2], out);
    if (out[0] === 0 && out[1] === 0 && out[2] === 0) {
      live[i] = x;
      live[i + 1] = y;
      live[i + 2] = z;
      continue;
    }
    moved++;
    if (rot) {
      live[i] = x + rot[0] * out[0] + rot[1] * out[1] + rot[2] * out[2];
      live[i + 1] = y + rot[4] * out[0] + rot[5] * out[1] + rot[6] * out[2];
      live[i + 2] = z + rot[8] * out[0] + rot[9] * out[1] + rot[10] * out[2];
    } else {
      live[i] = x + out[0];
      live[i + 1] = y + out[1];
      live[i + 2] = z + out[2];
    }
  }
  return moved;
}

/**
 * The prepared field of a body at a gestational week, or null when this body is not drawn with a
 * gravid uterus (not female, or under the week the push begins). The ONE place that turns a body
 * into a field: the organ shells, the opened organs' interiors and the measuring tool all call it,
 * so none of them can hold a private idea of where the uterus is.
 */
export function fieldForBody(sex: 'male' | 'female', weeks: number): PreparedField | null {
  if (sex !== 'female') return null;
  const body = uterusFieldBody(weeks);
  return body ? prepareField(weeks, body) : null;
}

/**
 * An organ's authored rotation (organs.json `rotation`, Euler XYZ radians) as the 16 column-major
 * elements `displaceArray` expects, or null when it has none. It is the rotation three.js applies
 * to the organ's mesh, so the field is evaluated at the point where the visitor sees the vertex.
 */
export function rotationElements(rotation: readonly number[] | undefined | null): ArrayLike<number> | null {
  if (!rotation) return null;
  return new Matrix4().makeRotationFromEuler(new Euler(rotation[0], rotation[1], rotation[2], 'XYZ')).elements;
}

/**
 * DISPLACE ONE ORGAN'S VERTICES AS DRAWN: `live = base + field`, for an organ given by its registry
 * entry. Skeleton, uterus and fetus are never moved (`isDisplacedOrgan`), so for them `live` is a
 * copy of `base`. `origin` is the organ's place in the world and `base` is in its own frame, as in
 * `displaceArray`. The renderer (OrganSet) and tests/qa/geometry.ts both call this, which is the
 * point: an earlier copy of this arithmetic in the measuring tool went stale when the neck sphere
 * and the organ rotations were added, and measured shells nobody sees. Returns vertices moved.
 */
export function displaceOrganVertices(
  field: PreparedField | null,
  def: { id: string; layer?: string; rotation?: readonly number[] },
  origin: V3,
  base: Float32Array,
  live: Float32Array,
): number {
  if (!field || !isDisplacedOrgan(def.id, def.layer)) {
    if (live !== base) live.set(base);
    return 0;
  }
  return displaceArray(field, base, live, origin, rotationElements(def.rotation));
}

/**
 * The same arithmetic as `displaceWith`, as GLSL, for the vertex shaders of the overlays. It
 * defines `vec3 pregnancyShift(vec3 p)` over four uniforms the caller declares through
 * `PREGNANCY_UNIFORMS_GLSL` and sets from `fieldUniforms`. With `uPregFraction` at 0 it returns
 * its argument unchanged, so a body that is not pregnant is drawn exactly as before.
 */
export const PREGNANCY_UNIFORMS_GLSL = /* glsl */ `
uniform vec3 uPregSource;
uniform vec3 uPregRadii;
uniform vec3 uPregQs;
uniform float uPregFraction;
uniform float uPregMaxReach;
uniform vec4 uPregNeck;
`;

const glslNum = (n: number): string => {
  const r = Number(n.toPrecision(9));
  return Number.isInteger(r) ? r.toFixed(1) : String(r);
};

export const PREGNANCY_FIELD_GLSL = /* glsl */ `
float pregSmooth(float t) {
  float c = clamp(t, 0.0, 1.0);
  return c * c * (3.0 - 2.0 * c);
}
vec3 pregnancyShift(vec3 p) {
  if (uPregFraction <= 0.0) return p;
  vec3 dv = p - uPregSource;
  float d = length(dv);
  if (d < 1e-9 || d >= uPregMaxReach) return p;
  vec3 u = dv / d;
  vec3 v = u / uPregRadii;
  float qa = dot(v, v);
  float qb = 2.0 * dot(v, uPregQs);
  float qc = dot(uPregQs, uPregQs) - 1.0;
  float t = (-qb + sqrt(qb * qb - 4.0 * qa * qc)) / (2.0 * qa);
  if (uPregNeck.w > 0.0) {
    vec3 e = uPregSource - uPregNeck.xyz;
    float nb = dot(u, e);
    float tn = -nb + sqrt(nb * nb - (dot(e, e) - uPregNeck.w * uPregNeck.w));
    t = max(t, tn);
  }
  float up = pregSmooth((u.y - ${glslNum(UP_FROM)}) / ${glslNum(UP_TO - UP_FROM)});
  float sideways = ${glslNum(REACH_SIDE)} + (${glslNum(REACH_UP - REACH_SIDE)}) * up;
  float reach = 1.0 + (sideways - 1.0) * pregSmooth((u.z - (${glslNum(BACK_FROM)})) / ${glslNum(BACK_TO - BACK_FROM)}) * pregSmooth((u.y - (${glslNum(DOWN_FROM)})) / ${glslNum(DOWN_TO - DOWN_FROM)}) * (1.0 - pregSmooth((abs(u.x) - ${glslNum(LATERAL_FROM)}) / ${glslNum(LATERAL_TO - LATERAL_FROM)}));
  float margin = ${glslNum(DISPLAY_MARGIN_M)} * pregSmooth(t / ${glslNum(MARGIN_FULL_T_M)});
  float d0 = t + margin;
  float room = t * (reach - 1.0) + ${glslNum(MIN_ROOM_M)};
  float dr = d0 + room;
  if (d >= dr) return p;
  float g = d0 + room * pow(d / dr, dr / room);
  return p + u * (uPregFraction * (g - d));
}
`;

/** The uniform values for a week, to copy into a shader's uniforms (all zero and inert when `f` is null). */
export function fieldUniforms(f: PreparedField | null): {
  source: [number, number, number];
  radii: [number, number, number];
  qs: [number, number, number];
  fraction: number;
  maxReach: number;
  /** x, y, z of the neck sphere's centre and its radius; the radius is 0 when there is no neck. */
  neck: [number, number, number, number];
} {
  if (!f) return { source: [0, 0, 0], radii: [1, 1, 1], qs: [0, 0, 0], fraction: 0, maxReach: 0, neck: [0, 0, 0, 0] };
  return {
    neck: f.neck ? [f.neck.centre[0], f.neck.centre[1], f.neck.centre[2], f.neck.radius] : [0, 0, 0, 0],
    source: [f.source[0], f.source[1], f.source[2]],
    radii: [f.radii[0], f.radii[1], f.radii[2]],
    qs: [f.qs[0], f.qs[1], f.qs[2]],
    fraction: f.fraction,
    maxReach: f.maxReach,
  };
}
