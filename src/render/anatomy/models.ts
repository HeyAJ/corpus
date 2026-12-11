import * as THREE from 'three';
import {
  capsule,
  chain,
  displaced,
  displacedNear,
  ellipsoid,
  halfSpace,
  intersect,
  mergeParts,
  offset,
  polygonise,
  slab,
  smoothSubtract,
  smoothUnion,
  sphere,
  torus,
  tubeAlong,
  union,
  type Sdf,
  type V3,
} from './sdf';
import { fbm, ridged } from './noise';
import {
  BRONCHUS_LEFT_END as BRONCHUS_LEFT_END_PATH,
  BRONCHUS_RIGHT_END as BRONCHUS_RIGHT_END_PATH,
  CARINA as CARINA_PATH,
  OESOPHAGUS_FLATTEN,
  OESOPHAGUS_PATH,
  SPINAL_CORD_PATH,
  TRACHEA_CENTRELINE,
  heartCavity,
  breastDrape,
  bronchusCorridor,
  lungHilum,
  vesselGroove,
} from './paths';
import { giPath, giSegment, organDef, organPosition, warpGeometry } from './layout';
import { mouth } from './shells/mouth';
import { salivaryGlands } from './shells/salivary_glands';
import { pharynx } from './shells/pharynx';
import { nasalCavity } from './shells/nasal_cavity';
import { ears } from './shells/ears';
import { skull } from './shells/skull';
import { vertebralColumn } from './shells/vertebral_column';
import { thoracicCage } from './shells/thoracic_cage';
import { upperLimbBones } from './shells/upper_limb_bones';
import { headNeckMuscles } from './shells/head_neck_muscles';
import { chestWallMuscles } from './shells/chest_wall_muscles';
import { abdominalWallMuscles } from './shells/abdominal_wall_muscles';
import { backMuscles } from './shells/back_muscles';
import { shoulderArmMuscles } from './shells/shoulder_arm_muscles';
import { hipThighMuscles } from './shells/hip_thigh_muscles';
import { pelvicFloorMuscles } from './shells/pelvic_floor_muscles';
import { pelvicFloorMusclesFemale } from './shells/pelvic_floor_muscles_female';
import { lymphatics } from './shells/lymphatics';
import { lowerLimbBones } from './shells/lower_limb_bones';

/**
 * THE ORGAN SHELLS.
 *
 * One authored shape per organ: the surface every organ is drawn with while it is not
 * selected, the thing a tap lands on, and the envelope its interior is shown through
 * when it is. Each is a signed-distance recipe (see sdf.ts for why) written in the
 * organ's own frame - origin at the organ's position in organs.json, +x the PATIENT'S
 * right, +y cranial, +z anterior, metres - or, for the long structures whose position
 * is [0, 0, 0], directly in body coordinates.
 *
 * WHAT WAS WRONG WITH THE FIRST GENERATION, organ by organ, because each of these is a
 * thing a student would have been taught incorrectly by the picture:
 *
 *   - the heart was a tapered ball with no chambers, no great vessels and its apex
 *     tilted toward the patient's RIGHT;
 *   - the lungs had no lobes (the fissure was a 5 % dent), and both were the same shape
 *     although the right has three lobes and the left has two and a notch for the heart;
 *   - the liver, spleen and kidneys were ellipsoids, so the kidney had no hilum and the
 *     liver no left lobe;
 *   - the stomach was a symmetric lathe, the trachea did not divide, the oesophagus
 *     ended on the wrong side of the midline and the duodenum was not a C;
 *   - and there was no thyroid, adrenal, thymus, gallbladder, diaphragm, ureter, spinal
 *     cord, eye or reproductive organ at all.
 *
 * WHAT THESE ARE NOT. They are drawings made from the proportions in Gray's Anatomy and
 * Guyton & Hall (CREDITS.md), not segmentations of anybody's scan. Sizes are adult
 * means; nothing here varies with the body's mass or height, and
 * docs/MODEL_LIMITATIONS.md says so.
 *
 * COST. Everything is built once, synchronously, at load: about thirty grids of fifty
 * to a hundred and fifty thousand cells. The cell sizes below are the coarsest that
 * keep each organ's smallest feature (a fissure, a cartilage ring) - they are what the
 * load time is spent on, so raise one only if a feature is actually being lost.
 */

export interface ModelParams {
  /** Gestational age in weeks, for the two shapes that change with it. */
  gestationWeeks?: number;
}

const TAU = Math.PI * 2;

function local(points: readonly V3[], origin: V3): [number, number, number][] {
  return points.map((p) => [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]]);
}

const merge = mergeParts;

/* ------------------------------------------------- neighbours, seen from here */

/**
 * ONE ORGAN'S FIELD AS ANOTHER ORGAN SEES IT (gx3, 2026-11-27).
 *
 * Every organ is authored in its own frame, so two neighbours cannot be compared directly.
 * This carries a point from `owner`'s frame to the world (its rotation, then its position as
 * the exploded stack places it) and from there into `other`'s frame, and asks `field`, which
 * is written in that frame. The result is `other`'s shape in `owner`'s coordinates, which is
 * what a CONTACT needs: Gray's draws the liver with a gastric impression where the stomach
 * lies against it, the spleen with gastric and renal impressions, and the adrenal with a
 * suprarenal pit in the liver, and each of those is exactly "this organ, minus its
 * neighbour". The audit of 2026-11-27 had found the liver 29 mm inside the stomach, the right
 * adrenal 12 mm inside the liver and the spleen 9 mm inside the stomach, because each shell
 * was authored alone. Rotation uses the same Euler order (XYZ) the renderer applies to the
 * mesh, so what is cut here is what is drawn there. It reads organ placement only; no body
 * or pregnancy state enters it, which is right for these organs (none moves with either).
 */
function seenFrom(owner: string, other: string, field: Sdf): Sdf {
  const frame = (id: string): THREE.Matrix4 => {
    const def = organDef(id);
    const q = new THREE.Quaternion();
    if (def.rotation) q.setFromEuler(new THREE.Euler(def.rotation[0], def.rotation[1], def.rotation[2], 'XYZ'));
    return new THREE.Matrix4().compose(organPosition(def), q, new THREE.Vector3(1, 1, 1));
  };
  const m = frame(other).invert().multiply(frame(owner));
  const e = m.elements;
  return (x, y, z) =>
    field(
      e[0] * x + e[4] * y + e[8] * z + e[12],
      e[1] * x + e[5] * y + e[9] * z + e[13],
      e[2] * x + e[6] * y + e[10] * z + e[14],
    );
}

/**
 * The clear space left between two organs that touch, metres. Organs in life are separated by
 * serosa and a film of fluid, and the marching-cubes mesh of each differs from its field by a
 * fraction of a millimetre, so the cut is made this much deeper than the contact. A display
 * choice, not an anatomical measurement.
 */
const CONTACT_GAP = 0.0008;

/** The edge of a contact cut is rounded over about this much, metres: a display choice. */
const CONTACT_ROUND = 0.004;

/** `own` with each neighbour in `cutters` pressed out of it, leaving CONTACT_GAP between them. */
function pressedBy(own: Sdf, cutters: Sdf[]): Sdf {
  // The polynomial smooth subtraction gives material back near the crease (by k / 4 at most),
  // so the cutter is grown by that much as well; without it a vertex at the crease still
  // lies a quarter of CONTACT_ROUND inside the neighbour.
  const grow = CONTACT_GAP + CONTACT_ROUND * 0.25;
  return smoothSubtract(CONTACT_ROUND, own, offset(union(...cutters), grow));
}

/* ------------------------------------------------------------------ brain */

/**
 * Cerebrum (two hemispheres, four lobes each, a longitudinal fissure and the two
 * sulci everybody can name), cerebellum with its folia and vermis, and a brainstem
 * that is visibly midbrain, pons and medulla.
 */
/**
 * THE ROOF OF EACH ORBIT, AS A CUTTER (lv1). The frontal lobes rest on the orbital plates of
 * the frontal bone, which are the roofs of the orbits (Gray's), so the underside of the
 * cerebrum is hollowed over each orbit. WHAT WENT WRONG BEFORE: the brain was a set of whole
 * ellipsoids with no such hollow, and its lowest frontal surface (scene y about 0.448) lay
 * 5.8 mm inside the top of the eyeball, with the skull's cranial cavity cut to it, so the
 * orbit had no roof. The eyes anchor the Frankfort plane, the nasolacrimal duct and the optic
 * pathway and are not moved; the brain gives way instead.
 *
 * The cutter is the skull's orbit cone (SKULL_LANDMARKS.orbitRim and the 0.0152/0.0195 m radii
 * of orbitCavity in shells/skull.ts, copied here because skull.ts imports nothing from this
 * file's atlas) grown by ORBIT_ROOF_GROW: the cone's own 1.5 mm skin, the 5 mm margin the
 * skull's cranial floor keeps under the brain (3 mm lowering plus 2 mm), and 2.5 mm of bone.
 * 2.5 mm is a drawing choice for how thin an orbital plate may be drawn. Its rear end is a
 * rounded cap at z 0.056, so the hollow shallows backwards instead of ending in a cliff, and
 * so it stops short of the optic chiasm, the pituitary and the temporal pole.
 * The same cutter is copied into atlas/brain.parts.ts, which rebuilds the shell for the slabs.
 */
const ORBIT_ROOF_GROW = 0.0015 + 0.005 + 0.0025;
function orbitalRoofCutter(): Sdf {
  const side = (s: number): Sdf => capsule([s * 0.031, -0.034, 0.044], [s * 0.031, -0.034, 0.098], 0.0152 + ORBIT_ROOF_GROW, 0.0195 + ORBIT_ROOF_GROW);
  return union(side(1), side(-1));
}

function brain(): THREE.BufferGeometry {
  const hemisphere = (s: number): Sdf =>
    smoothUnion(
      0.014,
      ellipsoid([s * 0.0335, 0.008, -0.004], [0.0325, 0.047, 0.076]),
      ellipsoid([s * 0.03, 0.006, 0.042], [0.029, 0.038, 0.036]), // frontal lobe
      ellipsoid([s * 0.03, 0.01, -0.05], [0.028, 0.036, 0.03]), // occipital lobe
      ellipsoid([s * 0.047, -0.026, 0.012], [0.0185, 0.019, 0.044]), // temporal lobe
    );

  // The hemispheres are joined by a PLAIN union so the cleft between them stays a
  // cleft; what holds them together is the mass of the diencephalon and the corpus
  // callosum low in the midline, as in a real brain.
  let cerebrum = union(hemisphere(1), hemisphere(-1), ellipsoid([0, -0.012, -0.004], [0.02, 0.024, 0.05]));

  for (const s of [1, -1]) {
    // Lateral (Sylvian) fissure, over the top of the temporal lobe.
    cerebrum = smoothSubtract(0.004, cerebrum, capsule([s * 0.068, -0.01, 0.05], [s * 0.064, 0.004, -0.014], 0.004));
    // Central sulcus: the boundary between frontal (motor) and parietal (sensory) cortex.
    cerebrum = smoothSubtract(0.003, cerebrum, capsule([s * 0.008, 0.056, -0.004], [s * 0.058, 0.02, 0.006], 0.003));
  }

  // The orbital surface of the frontal lobes is hollowed over each orbit (see above).
  cerebrum = smoothSubtract(0.006, cerebrum, orbitalRoofCutter());

  // Gyri and sulci. Positive displacement moves the surface INWARD, so the ridge lines
  // of the noise become grooves. Two scales: the named folds and the texture on them.
  const cortex = displacedNear(
    cerebrum,
    (x, y, z) => {
      const a = ridged(x, y * 1.15, z, 62);
      const b = ridged(x + 0.37, y, z * 0.9 + 0.11, 118);
      return 0.0031 * a * a * a + 0.0012 * b * b;
    },
    0.011,
  );

  const cerebellum = displaced(
    smoothUnion(
      0.008,
      ellipsoid([0.027, -0.044, -0.046], [0.03, 0.021, 0.027]),
      ellipsoid([-0.027, -0.044, -0.046], [0.03, 0.021, 0.027]),
      ellipsoid([0, -0.043, -0.05], [0.012, 0.019, 0.026]), // vermis
    ),
    // Folia: fine, nearly horizontal leaves, tilted a little so they follow the surface.
    (_x, y, z) => 0.0011 * Math.sin((y + z * 0.35) * 950),
  );

  const brainstem = smoothUnion(
    0.004,
    capsule([0, -0.012, -0.012], [0, -0.032, -0.014], 0.0115, 0.011), // midbrain
    ellipsoid([0, -0.045, -0.008], [0.0165, 0.0135, 0.014]), // pons: the anterior bulge
    capsule([0, -0.056, -0.018], [0, -0.086, -0.026], 0.0095, 0.007), // medulla
  );

  return polygonise(smoothUnion(0.005, cortex, cerebellum, brainstem), [-0.072, -0.094, -0.086], [0.072, 0.06, 0.084], {
    cell: 0.0034,
  });
}

/* ------------------------------------------------------------------- eyes */

function eyes(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const s of [1, -1]) {
    const field = smoothUnion(
      0.002,
      sphere([s * 0.031, 0, 0], 0.012), // the globe, 24 mm
      sphere([s * 0.031, 0, 0.0072], 0.0078), // cornea: a steeper cap on the front
      capsule([s * 0.029, 0, -0.011], [s * 0.012, 0.004, -0.04], 0.0022, 0.002), // optic nerve
    );
    const x0 = Math.min(s * 0.008, s * 0.045);
    const x1 = Math.max(s * 0.008, s * 0.045);
    parts.push(polygonise(field, [x0, -0.014, -0.044], [x1, 0.014, 0.017], { cell: 0.0016 }));
  }
  return merge(parts);
}

/* ------------------------------------------------------------ spinal cord */

/** The cord's centreline now lives in paths.ts (shared with the vertebral column, which encloses it). */
export { SPINAL_CORD_PATH };

/**
 * Cord radius at a body height. Two enlargements - cervical for the arms, lumbar for
 * the legs - because that is where the extra motor neurons are; a taper to the conus
 * medullaris, whose tip is at the L1-L2 intervertebral disc (Gray's: the adult cord ends
 * there); and below it the cauda equina, drawn as one tapering bundle rather than as its
 * individual roots.
 *
 * THE TIP HEIGHT (lv2, 2026-11). The taper used to start at body y 0.045, inside T12 (0.040 to
 * 0.060), so the cord ended a whole vertebra and more too high. The disc between L1 and L2 is at
 * y 0.0130 in the column's own levels (the midpoint of L1's lower face 0.0159 and L2's upper face
 * 0.0101, `COLUMN_LEVELS` in shells/vertebral_column.ts); `CONUS_TIP_Y` in paths.ts holds the same
 * number and the atlas reads it from there. It is written out here because this function may not
 * grow an import line of its own, so the two numbers must be kept equal by hand (the vertebral
 * column's own levels decide both).
 * The lumbar enlargement's bump (centre 0.085, the T11 level, which is where Gray's puts the
 * enlargement against the vertebrae) is unchanged and is already negligible at the new tip, so the
 * radius is continuous there: 0.0036 on both sides.
 */
export function spinalCordRadius(y: number): number {
  const bump = (centre: number, width: number) => Math.exp(-Math.pow((y - centre) / width, 2));
  const tip = 0.013;
  if (y < tip) {
    // Below the conus: the bundle of the cauda equina, falling to 1.6 mm at the end of the path
    // (y -0.1) as it did before, only over the longer distance the lower tip leaves.
    const f = Math.max(0, Math.min(1, (tip - y) / (tip + 0.1)));
    return 0.0036 * (1 - f) + 0.0016 * f;
  }
  const conus = Math.max(0, Math.min(1, (y - tip) / 0.03));
  return (0.0048 + 0.0019 * bump(0.315, 0.03) + 0.0014 * bump(0.085, 0.028)) * (0.75 + 0.25 * conus);
}

function spinalCord(): THREE.BufferGeometry {
  const g = tubeAlong(SPINAL_CORD_PATH, (_t, p) => spinalCordRadius(p.y), { tubular: 120, radial: 10 });
  return warpGeometry(g);
}

/* ---------------------------------------------------------------- thyroid */

function thyroid(): THREE.BufferGeometry {
  const field = smoothUnion(
    0.004,
    // LOBES MOVED OUT 1.5 MM AND NARROWED 1.5 MM ON THE MEDIAL SIDE IN AUDIT ROUND 3 (hn): centre x 0.0165
    // to 0.0185 and rx 0.009 to 0.0075 move the lateral edge 0.5 mm out (0.0255 to 0.026) and the medial edge
    // from 0.0075 to 0.011, because the audit found the lobes 2.6 to 3.1 mm into the trachea (radius
    // 0.0098) at scene y 0.326 to 0.332. Gray's 42nd: each lobe lies against the side of the trachea and
    // larynx, so the medial face now rests on the tracheal wall instead of inside it. The atlas
    // (atlas/thyroid.parts.ts LOBE_X) moved with it. A drawing choice, not a measurement.
    ellipsoid([0.0185, 0.004, -0.004], [0.0075, 0.022, 0.0085]),
    ellipsoid([-0.0185, 0.004, -0.004], [0.0075, 0.022, 0.0085]),
    // Isthmus, across the FRONT of the trachea. MOVED 4 MM FORWARD AND THINNED 0.7 MM IN AUDIT ROUND 3 (hn): at z 0.006 its
    // back face was 4.3 mm inside the tracheal wall at scene y 0.3186 (the trachea's front wall is at
    // z 0.0117 there: centreline z 0.0019 plus radius 0.0098). Gray's 42nd: the isthmus lies over the
    // second to fourth tracheal rings, ANTERIOR to them, so its back face now rests on the wall
    // (z 0.0125 after the smooth union's blend, a display choice; the 1.1 mm ring ridges stay clear).
    capsule([-0.012, -0.008, 0.0102], [0.012, -0.008, 0.0102], 0.0038),
  );
  return polygonise(field, [-0.028, -0.02, -0.014], [0.028, 0.028, 0.018], { cell: 0.0018 });
}

/* ----------------------------------------------------------------- thymus */

function thymus(): THREE.BufferGeometry {
  // AUDIT ROUND 3 (hn): the thymus was 5.6 mm inside the heart (and the heart 4.3 mm inside it). Gray's
  // 42nd: it lies in the anterior mediastinum on the pericardium and in FRONT of the great vessels, so the
  // lobes are carried 3 mm forward (the sternum's back face is about 7 mm further on), shortened from a
  // 30 mm to a 26 mm half-length and raised (right 8.5 mm, left 4.5 mm above the organ's origin) so the
  // lower tips clear the heart's top. Drawing choices, not measurements; atlas/thymus.parts.ts follows.
  const lobes = smoothUnion(
    0.006,
    ellipsoid([0.011, 0.0085, 0.003], [0.013, 0.026, 0.0065]),
    ellipsoid([-0.011, 0.0045, 0.003], [0.013, 0.026, 0.0065]),
  );
  const field = displacedNear(lobes, (x, y, z) => 0.0011 * fbm(x, y, z, 210, 2), 0.006);
  return polygonise(field, [-0.026, -0.034, -0.009], [0.026, 0.042, 0.013], { cell: 0.0022 });
}

/* ------------------------------------------------------------------ heart */

/**
 * The heart, in the orientation it actually lies: base up, back and to the right; apex
 * down, forward and to the LEFT. Four chambers, both auricles, and the roots of the
 * aorta, the pulmonary trunk, both venae cavae and the four pulmonary veins, which are
 * what make it read as a heart rather than as a strawberry.
 *
 * The vessel stubs are aimed along the first points of the matching segments in
 * vasculature.json, so the vascular overlay continues out of them.
 */
function heart(): THREE.BufferGeometry {
  const rv = capsule([0.012, 0.014, 0.014], [-0.03, -0.046, 0.022], 0.027, 0.011);
  const lv = capsule([-0.008, 0.016, -0.008], [-0.044, -0.052, 0.012], 0.031, 0.013);
  let ventricles = smoothUnion(0.01, rv, lv);
  // Anterior interventricular groove: where the left anterior descending artery runs.
  ventricles = smoothSubtract(0.005, ventricles, capsule([-0.006, 0.02, 0.036], [-0.038, -0.046, 0.03], 0.0035));

  const field = smoothUnion(
    0.007,
    ventricles,
    ellipsoid([0.03, 0.022, 0.0], [0.02, 0.027, 0.022]), // right atrium
    ellipsoid([-0.012, 0.036, -0.028], [0.026, 0.02, 0.017]), // left atrium, posterior
    ellipsoid([0.016, 0.042, 0.022], [0.012, 0.009, 0.009]), // right auricle
    ellipsoid([-0.038, 0.034, 0.0], [0.01, 0.008, 0.011]), // left auricle
    chain([[-0.002, 0.03, 0.002], [0.006, 0.058, 0.0], [0.014, 0.084, -0.008]], 0.0138), // ascending aorta
    chain([[-0.012, 0.03, 0.02], [-0.014, 0.054, 0.012], [-0.01, 0.072, -0.008]], 0.0128), // pulmonary trunk
    capsule([0.034, 0.04, -0.004], [0.036, 0.09, -0.014], 0.0092), // superior vena cava
    capsule([0.03, 0.006, -0.012], [0.03, -0.024, -0.02], 0.0105), // inferior vena cava
    capsule([-0.03, 0.04, -0.034], [-0.055, 0.046, -0.036], 0.0055), // left pulmonary veins
    capsule([-0.03, 0.03, -0.036], [-0.055, 0.03, -0.04], 0.0055),
    capsule([0.006, 0.04, -0.036], [0.045, 0.046, -0.04], 0.0055), // right pulmonary veins
    capsule([0.006, 0.03, -0.038], [0.045, 0.03, -0.042], 0.0055),
  );

  return polygonise(field, [-0.064, -0.068, -0.05], [0.058, 0.102, 0.05], { cell: 0.003 });
}

/* ------------------------------------------------------------------ lungs */

/**
 * A lung. `side` is -1 for the left (the organ sits at -x) and +1 for the right.
 *
 * The right lung has three lobes, divided by an oblique and a horizontal fissure; the
 * left has two, divided by the oblique fissure alone, and gives up its anterior
 * inferior corner to the heart (the cardiac notch). The fissures are cut all the way
 * through, so each lobe is its own closed surface - which is what a lobe is.
 */
function lung(side: -1 | 1): THREE.BufferGeometry {
  // Direction of the midline as seen from this lung.
  const med = side < 0 ? 1 : -1;
  const left = side < 0;

  let f = smoothUnion(
    0.035,
    ellipsoid([-med * 0.004, -0.04, 0], [0.058, 0.082, 0.066]),
    ellipsoid([med * 0.012, 0.05, -0.006], [0.036, 0.066, 0.044]),
  );
  // Mediastinal surface: flattened where it faces the heart and great vessels.
  f = smoothSubtract(0.014, f, halfSpace([med * 0.042, 0, 0], [med, 0, 0]));
  // Base: hollowed by the dome of the diaphragm.
  f = smoothSubtract(0.012, f, ellipsoid([med * 0.03, -0.165, 0.0], [0.11, 0.07, 0.1]));
  // Cardiac impression: the heart itself, grown by the pericardial and pleural gap, subtracted from
  // the lung (Gray's: deep on the left, where it becomes the cardiac notch, shallower on the right).
  // THE OLD ONE WAS A FREE ELLIPSOID, and the heart sat 33 mm inside the left lung; see paths.ts.
  f = smoothSubtract(0.006, f, heartCavity(left ? 'lung_l' : 'lung_r'));
  // The main bronchus lies in the mediastinum, in a groove on the lung's medial face (paths.ts).
  f = smoothSubtract(0.004, f, bronchusCorridor(left ? 'lung_l' : 'lung_r'));
  // The left lung's grooves for the aortic arch and the descending aorta (Gray's): the vessels' own tubes
  // grown by a display margin, read from vasculature.json so the groove follows the aorta (paths.ts `vesselGroove`).
  const groove = vesselGroove(left ? 'lung_l' : 'lung_r');
  if (groove) f = smoothSubtract(0.004, f, groove);
  // Hilum: where the bronchus and the vessels enter.
  f = smoothSubtract(0.006, f, sphere(lungHilum(side), 0.014));

  // Oblique fissure: high at the back, low at the front.
  const obliquePoint: V3 = [0, 0.012, 0];
  const obliqueNormal: V3 = [0, 1, 0.9];
  f = smoothSubtract(0.0025, f, slab(obliquePoint, obliqueNormal, 0.0022));

  if (!left) {
    // Horizontal fissure: runs forward from the oblique fissure, so it exists only on
    // the anterior-superior side of that plane. It is what makes a middle lobe.
    const horizontal = intersect(slab([0, 0.03, 0], [0, 1, 0], 0.0022), halfSpace(obliquePoint, obliqueNormal));
    f = smoothSubtract(0.0025, f, horizontal);
  }

  return polygonise(f, [-0.066, -0.124, -0.072], [0.066, 0.12, 0.072], { cell: 0.0044 });
}

/* ---------------------------------------------------------------- trachea */

/**
 * Carina and the ends of the two main bronchi, body coordinates. Shared with the airway detail.
 * They live in paths.ts now (the trachea was brought back behind the aortic root, see there) and
 * are re-exported here so the atlas files keep importing them from this module.
 */
export const CARINA: V3 = CARINA_PATH;
export const BRONCHUS_RIGHT_END: V3 = BRONCHUS_RIGHT_END_PATH;
export const BRONCHUS_LEFT_END: V3 = BRONCHUS_LEFT_END_PATH;

function trachea(): THREE.BufferGeometry {
  const trunk = chain(TRACHEA_CENTRELINE, 0.0098);
  // Sixteen to twenty C-shaped cartilage rings: ridges on the front and sides only,
  // because the back wall is muscle (it is what lets a swallowed bolus bulge forward).
  const ringed = displaced(trunk, (_x, y, z) => {
    if (y > 0.35 || y < 0.258) return 0;
    const ring = Math.max(0, Math.sin((y * TAU) / 0.0058));
    const anterior = Math.max(0, Math.min(1, (z + 0.004) / 0.007));
    return -0.0011 * ring * anterior;
  });
  const field = smoothUnion(
    0.004,
    ringed,
    ellipsoid([0, 0.364, 0.004], [0.0155, 0.014, 0.014]), // thyroid cartilage of the larynx
    torus([0, 0.3505, 0.002], 0.0105, 0.0028, 1), // cricoid ring
    // The right main bronchus is wider, shorter and more vertical than the left, which
    // is why an inhaled object usually ends up in the right lung.
    capsule(CARINA, BRONCHUS_RIGHT_END, 0.0078, 0.0068),
    capsule(CARINA, BRONCHUS_LEFT_END, 0.0068, 0.006),
  );
  // The box follows the airway: it reaches back to z -0.04 (the lower trachea now inclines behind the
  // aortic root, paths.ts), down to y 0.196 and out to x -0.08 (the left main bronchus now ends at the
  // left hilum). The old box stopped at z -0.014 and would have clipped the trachea open.
  return polygonise(field, [-0.08, 0.196, -0.04], [0.045, 0.38, 0.022], { cell: 0.002 });
}

/* -------------------------------------------------------------- diaphragm */

/**
 * Height of the diaphragm above its own origin at a point of its footprint, metres.
 *
 * Two domes with the central tendon a little lower between them; the right dome sits
 * higher because the liver is under it. Shared with the detail view, which draws the
 * tendon and the three openings on this surface.
 */
export function diaphragmHeight(x: number, z: number): number {
  const right = 0.046 - 0.085 * (Math.pow((x - 0.05) / 0.095, 2) + Math.pow(z / 0.1, 2));
  const left = 0.036 - 0.085 * (Math.pow((x + 0.055) / 0.092, 2) + Math.pow(z / 0.1, 2));
  // Smooth maximum, so the saddle between the domes is rounded rather than creased.
  const k = 0.012;
  const h = Math.max(k - Math.abs(right - left), 0) / k;
  return Math.max(right, left) + h * h * k * 0.25 + organLift(x, z);
}

/**
 * THE SHEET RESTS ON THE LIVER AND THE STOMACH (audit round 3, hn). The two analytic domes above
 * were fitted long before the liver and the stomach were reshaped, and the audit found the sheet
 * 9.4 mm inside the liver (the left lobe's anterior-superior surface, x -0.008, z 0.034 in this
 * organ's frame) and 9.1 mm inside the stomach (the fundus, x -0.014, z -0.009), with the liver
 * and stomach top surfaces standing up to 13 mm above the sheet. Gray's 42nd: the diaphragm
 * is domed over the liver (the right dome) and over the fundus of the stomach (the left), and
 * the liver's diaphragmatic surface and the gastric fundus are in contact with it. The shells of
 * the liver and the stomach were reshaped in the last round, so THE DIAPHRAGM is reshaped here,
 * as the audit rule asks (prefer the smaller, less connected structure).
 *
 * HOW. `LIFT_MM` is a hand-held table in the manner of the skull's FLOOR_MM: on a 10 mm grid in this
 * organ's own frame it holds how far the highest liver or stomach vertex within 7.5 mm of the node
 * stands above the analytic domes, plus 0.8 mm so that the sheet's triangles, which span about 8 mm,
 * stay clear between their vertices (measured by tests/qa/geometry.ts; a display margin, not an
 * anatomical number). Bilinear between nodes, zero outside the table. The numbers are tenths
 * of a millimetre. REGENERATE IT, do not edit it by hand, if the liver or the stomach is reshaped
 * again: nothing else notices that they drifted.
 *
 * OVER THE BREATH. The viewer carries the whole diaphragm (shell and interior) down by up to
 * 0.016 m x inflation (`DIAPHRAGM_DISPLAY_TRAVEL_M`, Viewer.applySnapshotToScene), a rigid display
 * offset that is zero at end-expiration. The contact above holds at that pose only: on inspiration
 * the sheet descends into a liver and a stomach that do not move, by the same distance, so the
 * overlap returns, up to 16 mm at inflation 1. That is a limitation of the display offset, stated
 * in the limitations, and the offset was not changed.
 */
const LIFT_X0 = -0.05;
const LIFT_Z0 = -0.03;
const LIFT_STEP = 0.01;
const LIFT_MM10: readonly (readonly number[])[] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 24, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 85, 125, 89, 0, 0, 0, 0, 0, 0, 0, 0, 2, 18, 22, 0, 0],
  [0, 4, 29, 113, 125, 99, 0, 0, 0, 0, 0, 0, 0, 0, 19, 27, 35, 13, 0],
  [0, 15, 40, 76, 107, 42, 0, 0, 0, 0, 0, 0, 0, 5, 27, 34, 37, 17, 0],
  [0, 11, 34, 45, 85, 65, 0, 0, 0, 0, 0, 0, 0, 6, 27, 47, 47, 18, 0],
  [0, 0, 22, 91, 114, 97, 15, 0, 0, 0, 0, 0, 0, 4, 31, 47, 47, 0, 0],
  [0, 0, 57, 108, 133, 111, 26, 0, 0, 0, 0, 0, 0, 4, 23, 31, 26, 0, 0],
  [0, 0, 54, 108, 133, 111, 19, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 37, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
];
/** How far the sheet is raised at (x, z) to rest on the liver and the stomach, metres. */
function organLift(x: number, z: number): number {
  const fx = (x - LIFT_X0) / LIFT_STEP;
  const fz = (z - LIFT_Z0) / LIFT_STEP;
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  if (i < 0 || j < 0 || j >= LIFT_MM10.length - 1 || i >= LIFT_MM10[0].length - 1) return 0;
  const u = fx - i;
  const v = fz - j;
  const a = LIFT_MM10[j][i] * (1 - u) + LIFT_MM10[j][i + 1] * u;
  const b = LIFT_MM10[j + 1][i] * (1 - u) + LIFT_MM10[j + 1][i + 1] * u;
  return ((a * (1 - v) + b * v) / 10) * 0.001;
}

/**
 * THE SHEET AND THE CRURA STOP AT THE FRONT OF THE SPINE (audit round 3, hn). The footprint reaches
 * 0.08 m behind its centre, which put its midline back part (the median arcuate region) up to 4 mm inside
 * the vertebral column, and the two crura ran 30 to 45 mm BEHIND the vertebral bodies, through the
 * canal. Gray's 42nd: the crura arise from the ANTERIOR surfaces of the bodies and intervertebral discs
 * of the upper lumbar vertebrae (the right from L1-L3, the left from L1-L2), and the median arcuate
 * ligament arches across the front of the aorta at the level of the body of T12/L1; the aorta and the
 * thoracic duct pass between the crura and the spine. So the diaphragm is IN FRONT of the vertebral
 * bodies, never behind them. That row of the audit is therefore a defect and not the crural
 * attachment: the attachment is a contact on the front face, and the sheet had gone through it.
 *
 * `SPINE_FACE_Z` is the front-most vertex of the vertebral column shell within 12 mm of the midline, by
 * 10 mm band of scene y (measured on the shell with tests/qa tooling; hand-held like FLOOR_MM in
 * shells/skull.ts, so REGENERATE it if the column moves). Linear between rows. The rows are
 * conservative (the front-most vertex of a band, so a disc bulge counts).
 */
const SPINE_FACE_Z: readonly (readonly [number, number])[] = [
  [-0.04, -0.029],
  [-0.02, -0.0277],
  [0, -0.0289],
  [0.02, -0.0318],
  [0.04, -0.0359],
  [0.06, -0.038],
  [0.08, -0.0418],
  [0.1, -0.0437],
];
/** Gap kept between the vertebral face and the diaphragm, metres: a display margin (1.5 mm: 0.4 mm of it was eaten by the 20 mm spacing of the table below), not an anatomical number. */
const SPINE_GAP_M = 0.0015;
export function spineFaceZ(yScene: number): number {
  const t = SPINE_FACE_Z;
  if (yScene <= t[0][0]) return t[0][1];
  for (let i = 1; i < t.length; i++) {
    if (yScene <= t[i][0]) {
      const f = (yScene - t[i - 1][0]) / (t[i][0] - t[i - 1][0]);
      return t[i - 1][1] + f * (t[i][1] - t[i - 1][1]);
    }
  }
  return t[t.length - 1][1];
}
/**
 * Where a footprint point (x, z) of the sheet really lies front to back: the same z, unless it is
 * within a vertebral body's width of the midline and would be behind the spine's front face, in which
 * case it is pressed forward onto the face. Full effect within 17.5 mm of the midline (the lumbar
 * body's half-width in shells/vertebral_column.ts; the thoracic body is 12.5 mm), fading out by 32 mm so
 * that the sheet's far sides still reach back to the ribs as the costal part does. Used by the shell
 * and by every interior part that is laid on the sheet, so they cannot drift apart.
 */
export function diaphragmZ(x: number, z: number): number {
  const origin = organPosition(organDef('diaphragm'));
  const floor = spineFaceZ(origin.y + diaphragmHeight(x, z)) + SPINE_GAP_M - origin.z;
  const t = Math.max(0, Math.min(1, (Math.abs(x) - 0.0175) / (0.032 - 0.0175)));
  const w = 1 - t * t * (3 - 2 * t);
  return z + w * Math.max(0, floor - z);
}
/**
 * One crus's centreline: from the sheet, down the FRONT of the vertebral bodies, to its lumbar
 * attachment. Each point sits half a tube radius plus the display gap in front of the face (`r(t)` is the
 * tube's radius at that parameter, passed by the caller because the shell's crus is thicker than the
 * atlas's), so the crus rests on the bone and does not enter it. The right crus is the longer (Gray's).
 */
export function crusPath(s: number, bottom: number, r: (t: number) => number): V3[] {
  const origin = organPosition(organDef('diaphragm'));
  const at = (t: number, x: number, y: number): V3 => [
    x,
    y,
    spineFaceZ(origin.y + y) + r(t) + 1.5 * SPINE_GAP_M - origin.z, // 1.5 times the sheet's gap: the lumbar face bulges where the table is coarsest
  ];
  const top = diaphragmHeight(s * 0.011, diaphragmZ(s * 0.011, -0.07));
  return [at(0, s * 0.011, top), at(0.5, s * 0.009, bottom * 0.5 - 0.0), at(1, s * 0.008, bottom)];
}

/** Semi-axes of the diaphragm's footprint: it is as wide as the two lungs and about as deep. */
export const DIAPHRAGM_FOOTPRINT: readonly [number, number] = [0.118, 0.08];

/**
 * The diaphragm, as ONE surface rather than a slab with two faces.
 *
 * It is a sheet of muscle a few millimetres thick, and the absorption material draws
 * every surface a ray crosses as a wall of tissue (materials/OrganAbsorption.ts). Built
 * as a thin solid it would be crossed twice and read as dark as an organ; built as a
 * single sheet it is crossed once and reads as the membrane it is - and costs a
 * thousand triangles instead of thirty thousand.
 */
function diaphragm(): THREE.BufferGeometry {
  const rings = 14;
  const sectors = 48;
  const positions: number[] = [0, diaphragmHeight(0, 0), diaphragmZ(0, 0)];
  for (let r = 1; r <= rings; r++) {
    // Rings bunch toward the rim, where the sheet turns down most steeply.
    const f = Math.pow(r / rings, 0.8);
    for (let a = 0; a < sectors; a++) {
      const theta = (a / sectors) * TAU;
      const x = DIAPHRAGM_FOOTPRINT[0] * f * Math.cos(theta);
      const z = DIAPHRAGM_FOOTPRINT[1] * f * Math.sin(theta);
      positions.push(x, diaphragmHeight(x, z), diaphragmZ(x, z));
    }
  }
  const indices: number[] = [];
  for (let a = 0; a < sectors; a++) indices.push(0, 1 + ((a + 1) % sectors), 1 + a);
  for (let r = 1; r < rings; r++) {
    const inner = 1 + (r - 1) * sectors;
    const outer = 1 + r * sectors;
    for (let a = 0; a < sectors; a++) {
      const b = (a + 1) % sectors;
      indices.push(inner + a, inner + b, outer + a, inner + b, outer + b, outer + a);
    }
  }
  const sheet = new THREE.BufferGeometry();
  sheet.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  sheet.setIndex(indices);
  sheet.computeVertexNormals();

  // The two crura that anchor it to the lumbar spine; the right is the longer. They lie on the FRONT
  // of the vertebral bodies (see `crusPath`): they used to run through the vertebral canal.
  const crus = (s: number, bottom: number) =>
    tubeAlong(crusPath(s, bottom, (t) => 0.0045 - 0.002 * t), (t) => 0.0045 - 0.002 * t, { tubular: 16, radial: 7 });
  return merge([sheet, crus(1, -0.075), crus(-1, -0.065)]);
}

/* ------------------------------------------------------------- oesophagus */

/**
 * The oesophagus's path, as `tubeAlong` sweeps it: the authored points and nothing else. The
 * thoracic part is `OESOPHAGUS_PATH` in paths.ts (moved back behind the heart, see there); it
 * replaces the organs.json centreline, which still feeds GiBolus.ts.
 */
export const OESOPHAGUS_POINTS: readonly V3[] = OESOPHAGUS_PATH;

/**
 * Flatten the thoracic oesophagus front to back about its own centreline, in place.
 *
 * `OESOPHAGUS_FLATTEN` gives a front-to-back scale by height (1 where there is room). Every vertex
 * is moved toward the centreline's z at its own height by that scale, and away from its x by
 * `1 + 0.5 (1 - scale)`. The centre is the Catmull-Rom curve `tubeAlong` uses (sampled densely and
 * read by height, since the oesophagus never turns back upward), not the straight lines between
 * nodes, so a vertex's offset is measured from the true axis. The atlas applies the same function
 * to every part (atlas/oesophagus.parts.ts), so the layers stay inside the flattened wall.
 */
const flattenCentre = (() => {
  let samples: { y: number; x: number; z: number }[] | null = null;
  return (y: number): { x: number; z: number } => {
    if (samples === null) {
      const curve = new THREE.CatmullRomCurve3(OESOPHAGUS_POINTS.map((p) => new THREE.Vector3(p[0], p[1], p[2])), false, 'catmullrom', 0.5);
      samples = curve.getSpacedPoints(400).map((p) => ({ y: p.y, x: p.x, z: p.z }));
    }
    // samples run top to bottom (y falls); find the bracketing pair by bisection.
    let lo = 0;
    let hi = samples.length - 1;
    if (y >= samples[0].y) return samples[0];
    if (y <= samples[hi].y) return samples[hi];
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (samples[m].y >= y) lo = m;
      else hi = m;
    }
    const f = (samples[lo].y - y) / (samples[lo].y - samples[hi].y || 1);
    return { x: samples[lo].x + (samples[hi].x - samples[lo].x) * f, z: samples[lo].z + (samples[hi].z - samples[lo].z) * f };
  };
})();

function flattenScale(y: number): number {
  const t = OESOPHAGUS_FLATTEN;
  if (y >= t[0][0]) return t[0][1];
  for (let i = 0; i < t.length - 1; i++) {
    if (y <= t[i][0] && y >= t[i + 1][0]) {
      const f = (t[i][0] - y) / (t[i][0] - t[i + 1][0]);
      // Smoothstep, so the squeeze eases in and out instead of creasing at each node.
      const e = f * f * (3 - 2 * f);
      return t[i][1] + (t[i + 1][1] - t[i][1]) * e;
    }
  }
  return t[t.length - 1][1];
}

export function flattenOesophagus(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const sz = flattenScale(y);
    if (sz === 1) continue;
    const c = flattenCentre(y);
    const sx = 1 + 0.5 * (1 - sz);
    pos.setX(i, c.x + (pos.getX(i) - c.x) * sx);
    pos.setZ(i, c.z + (pos.getZ(i) - c.z) * sz);
  }
  pos.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

function oesophagus(): THREE.BufferGeometry {
  // THE TOP WAS AN EXTRA POINT, [0.002, 0.37, -0.014], AND IS GONE. It had two faults. It tipped
  // the top 6 mm of the tube forward until its front wall lay 3 mm inside the trachea's back wall
  // (five oesophagus vertices inside the trachea and six trachea vertices inside the oesophagus,
  // measured at y 0.364 to 0.368). And it carried the tube up beside C2, where the cervical
  // bodies, now back at their real depth (paths.ts), leave no room: the tube starts at the data's
  // own first point (y 0.352, z -0.02) and the pharynx, which has a front-to-back span that can
  // follow the bone, takes over above it (shells/pharynx.ts).
  //
  // THE THORACIC PART WAS MOVED BACK AND FLATTENED (gx1, 2026-11-27): it lay 8 mm inside the heart's
  // back. The new points and the reasons are in paths.ts `OESOPHAGUS_PATH`; the flattening is
  // `flattenOesophagus` above.
  const points: [number, number, number][] = OESOPHAGUS_POINTS.map((p) => [p[0], p[1], p[2]]);
  const g = tubeAlong(
    points,
    // Narrowed at each end by its sphincters; the lower one is what reflux gets past.
    (t) => 0.0086 * (1 - 0.28 * Math.exp(-Math.pow((t - 0.97) / 0.035, 2)) - 0.2 * Math.exp(-Math.pow(t / 0.04, 2))),
    { tubular: 90, radial: 12 },
  );
  return warpGeometry(flattenOesophagus(g));
}

/* ------------------------------------------------------------------ liver */

/**
 * The liver: a large right lobe, a smaller left lobe tapering across the midline, a
 * sloping visceral surface, the notch of the falciform ligament on the front and the
 * groove the inferior vena cava runs in at the back.
 */
function liverBaseField(): Sdf {
  let f = smoothUnion(
    0.03,
    ellipsoid([0.03, 0.0, -0.005], [0.062, 0.062, 0.058]),
    ellipsoid([-0.055, 0.016, 0.012], [0.05, 0.03, 0.03]),
  );
  // Visceral (inferior) surface: faces down, back and to the left.
  f = smoothSubtract(0.02, f, halfSpace([0.0, -0.022, 0], [-0.5, -1, -0.35]));
  // Gallbladder fossa.
  f = smoothSubtract(0.006, f, sphere([0.02, -0.046, 0.026], 0.014));
  // Falciform ligament: the line that divides right from left on the anterior surface.
  f = smoothSubtract(0.004, f, capsule([-0.02, 0.052, 0.046], [-0.022, -0.03, 0.04], 0.004));
  // Groove for the inferior vena cava.
  f = smoothSubtract(0.006, f, capsule([-0.012, 0.062, -0.046], [-0.012, -0.03, -0.05], 0.012));
  return f;
}

/**
 * WHAT PRESSES INTO THE LIVER, in the liver's frame (gx3, 2026-11-27). The liver was authored
 * as a free ellipsoid pair and the stomach, right kidney and right adrenal as free shapes, so
 * the audit found the left lobe 29 mm inside the stomach, the right adrenal 12 mm inside the
 * liver and the right kidney 5.6 mm inside it. Gray's gives each of these a surface on the
 * liver: the gastric impression on the visceral surface of the left lobe, the renal
 * impression on the right lobe behind, and the suprarenal impression beside the groove of
 * the inferior vena cava. The right adrenal is NOT surrounded by liver: it lies behind it,
 * in contact with the bare area, so the cutter for it is the gland plus a channel running
 * straight back (-z) from its centre, which opens the pit to the posterior surface instead of
 * leaving a closed cavity inside the organ. The channel radius is the gland's own half height
 * rounded up (a display choice).
 */
export function liverCutters(): Sdf[] {
  const behind = capsule([0, 0, 0], [0, 0, -0.08], 0.012);
  return [
    seenFrom('liver', 'stomach', stomachField()),
    seenFrom('liver', 'kidney_r', kidneyField(1)),
    seenFrom('liver', 'adrenal_r', union(adrenalField(1), behind)),
    // The gallbladder lies in its fossa on the visceral surface, in contact and not inside: the audit found its
    // fundus and body 3.3 mm inside the liver (the liver's own fossa sphere is smaller than the sac).
    seenFrom('liver', 'gallbladder', gallbladderField()),
  ];
}

/** The liver's shell field without its fine texture, with the contacts pressed in. */
export function liverField(): Sdf {
  return pressedBy(liverBaseField(), liverCutters());
}

function liver(): THREE.BufferGeometry {
  const textured = displacedNear(liverBaseField(), (x, y, z) => 0.0012 * fbm(x, y, z, 55, 2), 0.011);
  // The contacts are cut AFTER the texture so the surface the neighbour touches is the
  // neighbour's own shape and not that shape plus 1.2 mm of noise.
  const field = pressedBy(textured, liverCutters());
  return polygonise(field, [-0.112, -0.07, -0.068], [0.098, 0.068, 0.062], { cell: 0.004 });
}

/* ------------------------------------------------------------ gallbladder */

export function gallbladderField(): Sdf {
  return smoothUnion(
    0.003,
    chain(
      [
        [0.006, -0.024, 0.012], // fundus
        [0.0, -0.004, 0.004], // body
        [-0.01, 0.016, -0.006], // neck
      ],
      [0.0135, 0.012, 0.005],
    ),
    capsule([-0.01, 0.016, -0.006], [-0.02, 0.026, -0.012], 0.0028, 0.0022), // cystic duct
  );
}

function gallbladder(): THREE.BufferGeometry {
  return polygonise(gallbladderField(), [-0.026, -0.04, -0.018], [0.022, 0.032, 0.028], { cell: 0.002 });
}

/* ---------------------------------------------------------------- stomach */

/**
 * The stomach, swept along the same authored centreline the bolus travels, so what is
 * swallowed is always drawn inside it: cardia, a fundus that domes above the cardia,
 * body, antrum and a narrow pylorus that ends to the RIGHT of the midline.
 */
export function stomachField(): Sdf {
  const origin = organDef('stomach').position;
  const line = local(giSegment('stomach'), origin);
  const fundus = local([[-0.052, 0.094, 0.002]], origin)[0];
  return smoothUnion(
    0.012,
    chain(line, [0.011, 0.022, 0.031, 0.032, 0.028, 0.02, 0.009]),
    sphere(fundus, 0.027),
  );
}

function stomach(): THREE.BufferGeometry {
  return polygonise(stomachField(), [-0.066, -0.066, -0.04], [0.068, 0.07, 0.056], { cell: 0.0036 });
}

/* --------------------------------------------------------------- pancreas */

/** Pancreas, body coordinates: tail at the splenic hilum, head inside the duodenal C. */
export const PANCREAS_PATH: [number, number, number][] = [
  [-0.075, 0.022, -0.03],
  [-0.05, 0.018, -0.03],
  [-0.025, 0.012, -0.03],
  [0.0, -0.002, -0.028],
  [0.022, -0.02, -0.024],
];

/** The pancreas as a plain field, before its lobulation: the chain of the gland and the uncinate hook. */
export function pancreasGlandField(): Sdf {
  return smoothUnion(
    0.006,
    chain(PANCREAS_PATH, [0.008, 0.011, 0.0125, 0.0115, 0.019]),
    ellipsoid([0.01, -0.036, -0.027], [0.012, 0.009, 0.008]), // uncinate process
  );
}

/**
 * WHAT PRESSES INTO THE PANCREAS (gx3, 2026-11-27). Gray's: the body and tail lie in front of
 * the left kidney and adrenal and the neck in front of the portal vein, the aorta and the
 * vertebral bodies, with the stomach in FRONT of the gland across the lesser sac, and the tail
 * ends at the splenic hilum. The audit found the gland 11 mm inside the left kidney and the
 * vertebral column 10 mm inside it. Most of that was a depth problem: the gland sat at the
 * same z as the front of the lumbar bodies and the kidney (about -29 mm), with the stomach's
 * back wall pressed on it from the front. The whole organ now sits 12 mm further forward (its
 * `layoutOffset` in organs.json) and the stomach 12 mm forward over the body, so the gland has
 * a slot between them; what is left of the contact is pressed in here. The vertebral column
 * is not a field this file can read, and no longer touches the gland.
 */
export function pancreasCutters(): Sdf[] {
  // The duodenum is part of the small-bowel tube, which has no field of its own, so it is
  // rebuilt here as a chain along its authored centreline at the tube's own calibre (the
  // first term of `intestineSmall`, 0.0122 m, with the 3.5 % ripple added) plus 1 mm for the
  // gap between the spline the shell follows and the straight chords this chain follows. The
  // gut centrelines are in unexploded body coordinates and the pancreas frame is the same
  // frame moved 12 mm forward (its layoutOffset), so the path is shifted back by that much.
  // Gray's: the head lies in the concavity of the C of the duodenum, in contact with its
  // inner wall; the audit found the two 8 to 9 mm inside each other.
  const forward = organDef('pancreas').layoutOffset[2];
  const duodenum = chain(local(giSegment('duodenum'), [0, 0, forward]), 0.0122 * 1.035 + 0.002);
  return [
    seenFrom('pancreas', 'stomach', stomachField()),
    seenFrom('pancreas', 'kidney_l', kidneyField(-1)),
    seenFrom('pancreas', 'spleen', spleenField()),
    duodenum,
  ];
}

/** The pancreas's field without its lobulation, with the contacts pressed in; the atlas draws its parts inside it. */
export function pancreasField(): Sdf {
  return pressedBy(pancreasGlandField(), pancreasCutters());
}

function pancreas(): THREE.BufferGeometry {
  // Lobulated: the pancreas has no capsule to smooth it over. The contacts are cut after the
  // lobulation so the neighbour's surface is the neighbour's own.
  const lobulated = displacedNear(pancreasGlandField(), (x, y, z) => 0.0016 * fbm(x, y, z, 180, 2), 0.008);
  const field = pressedBy(lobulated, pancreasCutters());
  return polygonise(field, [-0.088, -0.05, -0.05], [0.046, 0.04, 0.02], { cell: 0.0026 });
}

/* ----------------------------------------------------------------- spleen */

export function spleenField(): Sdf {
  let f: Sdf = ellipsoid([0, 0, 0], [0.027, 0.05, 0.021]);
  // Visceral surface and hilum, facing forward and toward the midline.
  f = smoothSubtract(0.012, f, ellipsoid([0.03, 0, 0.012], [0.02, 0.04, 0.016]));
  // The notches on its superior border - the feature a palpating hand looks for.
  f = smoothSubtract(0.003, f, sphere([-0.004, 0.03, 0.022], 0.006));
  f = smoothSubtract(0.003, f, sphere([-0.006, 0.012, 0.024], 0.005));
  return f;
}

/**
 * WHAT PRESSES INTO THE SPLEEN (gx3, 2026-11-27): Gray's gives the spleen a gastric
 * impression (the stomach's fundus and upper body against its visceral surface) and a renal
 * impression (the upper pole of the left kidney against its lower part). The audit found it 9 mm
 * inside the stomach and 5 mm inside the left kidney. The tail of the pancreas, which reaches
 * the hilum, is cut from the pancreas side instead.
 */
export function spleenCutters(): Sdf[] {
  return [seenFrom('spleen', 'stomach', stomachField()), seenFrom('spleen', 'kidney_l', kidneyField(-1))];
}

/** The spleen's shell field with its two impressions, which the atlas repeats for its inner layers. */
export function spleenPressedField(): Sdf {
  return pressedBy(spleenField(), spleenCutters());
}

function spleen(): THREE.BufferGeometry {
  return polygonise(spleenPressedField(), [-0.03, -0.054, -0.025], [0.03, 0.054, 0.025], { cell: 0.0028 });
}

/* --------------------------------------------------------------- adrenals */

export function adrenalField(side: -1 | 1): Sdf {
  // The left gland is a crescent draped over the kidney's upper pole; the right is a
  // pyramid tucked behind the vena cava. They really are different shapes.
  return side < 0
    ? smoothSubtract(0.003, ellipsoid([0, 0, 0], [0.017, 0.011, 0.006]), sphere([0.004, -0.016, 0], 0.013))
    : smoothUnion(
        0.004,
        ellipsoid([0, -0.002, 0], [0.014, 0.009, 0.006]),
        capsule([0, 0, 0], [0.002, 0.013, 0], 0.006, 0.002),
      );
}

function adrenal(side: -1 | 1): THREE.BufferGeometry {
  return polygonise(adrenalField(side), [-0.02, -0.014, -0.009], [0.02, 0.018, 0.009], { cell: 0.0013 });
}

/* ---------------------------------------------------------------- kidneys */

export function kidneyField(side: -1 | 1): Sdf {
  const med = side < 0 ? 1 : -1;
  let f: Sdf = ellipsoid([0, 0, 0], [0.0285, 0.055, 0.021]);
  // The hilum: the notch that makes it a bean, where artery, vein and ureter attach.
  f = smoothSubtract(0.01, f, ellipsoid([med * 0.036, 0, 0.004], [0.018, 0.022, 0.02]));
  // The renal pelvis emerging from it and turning down into the ureter.
  f = smoothUnion(0.004, f, capsule([med * 0.014, 0, 0.002], [med * 0.03, -0.014, 0.004], 0.0065, 0.004));
  return f;
}

function kidney(side: -1 | 1): THREE.BufferGeometry {
  return polygonise(kidneyField(side), [-0.034, -0.058, -0.024], [0.034, 0.058, 0.024], { cell: 0.0028 });
}

/** The two ureters, body coordinates: renal pelvis to the trigone of the bladder. */
export const URETER_LEFT: [number, number, number][] = [
  [-0.032, -0.002, -0.046],
  [-0.034, -0.06, -0.04],
  [-0.04, -0.125, -0.02],
  [-0.035, -0.165, -0.03],
  [-0.014, -0.198, -0.004],
];
export const URETER_RIGHT: [number, number, number][] = [
  [0.032, -0.014, -0.046],
  [0.034, -0.065, -0.04],
  [0.04, -0.125, -0.02],
  [0.035, -0.165, -0.03],
  [0.014, -0.198, -0.004],
];

function ureters(): THREE.BufferGeometry {
  const radius = () => 0.0024;
  return merge([
    warpGeometry(tubeAlong(URETER_LEFT, radius, { tubular: 56, radial: 8 })),
    warpGeometry(tubeAlong(URETER_RIGHT, radius, { tubular: 56, radial: 8 })),
  ]);
}

/* ------------------------------------------------------------- intestines */

function intestineSmall(): THREE.BufferGeometry {
  const path = giPath(['duodenum', 'jejunum', 'ileum']);
  return tubeAlong(
    path,
    // Duodenum and jejunum are wider and thicker-walled than the ileum; the ripple is
    // the valvulae conniventes showing through.
    (t) => (0.0122 - 0.0026 * t) * (1 + 0.035 * Math.sin(t * 620)),
    { tubular: 380, radial: 9, tension: 0.42 },
  );
}

/**
 * The appendix, body coordinates, off the lower pole of the caecum. It hangs from the caecum's first
 * authored point in organs.json (giCentrelines 'caecum'), 0.3 mm in x short of it and 12 mm behind it in z, so
 * its base lies inside the caecal wall; when the caecum is moved this path has to move with it.
 */
export const APPENDIX_PATH: [number, number, number][] = [
  [0.0469, -0.0848, 0.0267],
  [0.0389, -0.0988, 0.0187],
  [0.0309, -0.1148, 0.0127],
];

function intestineLarge(): THREE.BufferGeometry {
  const segments = ['caecum', 'colon_ascending', 'colon_transverse', 'colon_descending', 'colon_sigmoid', 'rectum'];
  const path = giPath(segments);

  // Calibre at each authored point: widest at the caecum, narrowing round the frame,
  // widening again at the rectal ampulla and closing at the anal canal.
  const calibreAt: number[] = [];
  const table: Record<string, number> = {
    caecum: 0.0205,
    colon_ascending: 0.0185,
    colon_transverse: 0.019,
    colon_descending: 0.0145,
    colon_sigmoid: 0.013,
    rectum: 0.018,
  };
  for (const s of segments) {
    const n = giSegment(s).length;
    for (let i = calibreAt.length === 0 ? 0 : 1; i < n; i++) calibreAt.push(table[s]);
  }
  calibreAt[calibreAt.length - 1] = 0.008; // anal canal

  const colon = tubeAlong(
    path,
    (t) => {
      const f = t * (calibreAt.length - 1);
      const i = Math.min(calibreAt.length - 2, Math.floor(f));
      const base = calibreAt[i] + (calibreAt[i + 1] - calibreAt[i]) * (f - i);
      // Haustra: the sacculations the taeniae coli gather the colon into. They fade out
      // over the rectum, which has none.
      const haustra = Math.pow(Math.sin(t * Math.PI * 58), 2) * Math.max(0, 1 - Math.max(0, t - 0.86) / 0.06);
      return base * (0.9 + 0.2 * haustra);
    },
    { tubular: 300, radial: 12, tension: 0.45 },
  );
  const appendix = tubeAlong(APPENDIX_PATH, (t) => 0.0034 - 0.0012 * t, { tubular: 20, radial: 7 });
  return warpGeometry(merge([colon, appendix]));
}

/* ---------------------------------------------------------------- bladder */

/**
 * THE BLADDER'S FLOOR RESTS ON THE PROSTATE, IT DOES NOT SINK INTO IT (round 3, agent pv).
 *
 * WHAT WAS WRONG. The ellipsoid's floor lay 7 mm below the top of the prostate gland and the neck capsule ran 17 mm on down
 * through it, so the audit measured the bladder 13.0 mm inside the prostate and the prostate 10.3 mm inside the bladder.
 * Gray's (GRAYS42, male bladder and prostate): the base of the prostate is applied to the neck of the bladder, the bladder
 * rests on the gland, and only the urethra passes between them, entering the base of the gland. So the two shells must touch
 * and not interpenetrate, except for a short collar at the neck.
 *
 * WHY THE FLOOR IS WARPED AND NOT THE PROSTATE MOVED. The prostate's gland ellipsoid is copied by hand into the male pelvic
 * floor (shells/pelvic_floor_muscles.ts `maleOrganSd`) and the penis hangs from it, so moving or shrinking it moves other
 * organs' clearances. The bladder's top, on which the uterus rests (BLADDER_TOP_Y in pelvicUterus.ts, asserted by
 * tests/render/pregnancy-displacement.test.ts), is above y = 0 and is therefore untouched by a warp of the lower half.
 *
 * THE WARP. A monotone map of the bladder's own height, y -> `bladderFloorWarp(y)`, applied to the shell here and to every
 * interior part in atlas/bladder.parts.ts so the wall, trigone and orifices still lie inside the shell:
 *  - above the equator nothing changes;
 *  - from the equator down to `FLOOR_FROM` (the old floor, 30 mm below the centre) heights are scaled by `FLOOR_SCALE`, so the
 *    floor now lies at `FLOOR_TO` = -0.0225 m, 0.5 mm above the top of the prostate gland (-0.226 + 0.015 - -0.188 = -0.023 in
 *    this frame, from the authored positions and the gland's 15 mm half-height). Both bodies are shortened: the bladder has no
 *    sex parameter, and a floor 7 mm higher in the female is only more clearance for the vagina and pelvic floor;
 *  - below the old floor, the neck and the first of the urethra are carried down at `NECK_SCALE` of their old length, so the
 *    collar enters the base of the gland by about 4 mm: the allowed junction, the urethra passing into the prostate.
 * Every number here is a DISPLAY choice that makes the two organs touch; none is a measured anatomical dimension. The cost, stated
 * plainly: the model's bladder is about a fifth lower in volume than it was. (The fluid meshes and the 500 mL label are display
 * and are unchanged.)
 */
export const FLOOR_FROM = -0.03;
export const FLOOR_TO = -0.0225;
export const FLOOR_SCALE = FLOOR_TO / FLOOR_FROM;
export const NECK_SCALE = 0.3;

/** Old bladder-frame height to the new one. Continuous and strictly increasing. */
export function bladderFloorWarp(y: number): number {
  if (y >= 0) return y;
  if (y >= FLOOR_FROM) return y * FLOOR_SCALE;
  return FLOOR_TO + (y - FLOOR_FROM) * NECK_SCALE;
}

function bladderFloorUnwarp(y: number): number {
  if (y >= 0) return y;
  if (y >= FLOOR_TO) return y / FLOOR_SCALE;
  return FLOOR_FROM + (y - FLOOR_TO) / NECK_SCALE;
}

function bladder(): THREE.BufferGeometry {
  const original = smoothUnion(
    0.006,
    ellipsoid([0, 0, 0], [0.036, 0.03, 0.033]),
    capsule([0, 0.022, 0.02], [0, 0.036, 0.03], 0.006, 0.002), // apex, toward the umbilicus
    capsule([0, -0.026, -0.004], [0, -0.04, -0.004], 0.008, 0.005), // neck and first of the urethra
  );
  const field: Sdf = (x, y, z) => original(x, bladderFloorUnwarp(y), z);
  return polygonise(field, [-0.04, -0.046, -0.037], [0.04, 0.04, 0.037], { cell: 0.003 });
}

/* ------------------------------------------------------- male reproductive */

/**
 * THE AMPULLAE LEAN BACK, BEHIND THE BLADDER, NOT INTO IT (round 3, agent pv). The upper ends of the two ampullae were drawn at
 * z -0.020, which in the bladder's frame is 7 mm inside its back wall, so with the floor settled onto the gland (see
 * `bladderFloorWarp`) the audit still read the prostate 5.4 mm inside the bladder, all of it these two tips. Gray's
 * (GRAYS42, male pelvis): the ampullae and the seminal vesicles lie on the POSTERIOR surface of the bladder, between it and the
 * rectum, and do not enter it. The tips are therefore carried 10.5 mm further back along the same line, leaving the base (which
 * joins the gland) and the point where the vas deferens meets the ampulla (about z -0.011 to -0.016 in this frame) where they
 * were. A DISPLAY choice of the lean; atlas/prostate.parts.ts `ampullaPath` carries the same tip (keep them equal by hand).
 */
export const AMPULLA_TIP_Z = -0.0305;
/**
 * The seminal vesicles lean back by the same logic: their inner ends (base, where they join the gland) and their tips are drawn
 * 2.5 mm and 4 mm further back than before (-0.014 and -0.024), because the bladder's back wall still cut the upper rim of the
 * base by about 1 mm after the ampullae were moved. Display choices; atlas/prostate.parts.ts uses the same two numbers.
 */
export const VESICLE_BASE_Z = -0.0165;
export const VESICLE_TIP_Z = -0.028;

function prostate(): THREE.BufferGeometry {
  const vesicle = (s: number): Sdf =>
    displacedNear(
      capsule([s * 0.006, 0.014, VESICLE_BASE_Z], [s * 0.03, 0.03, VESICLE_TIP_Z], 0.0055, 0.0065),
      (x, y, z) => 0.0011 * fbm(x, y, z, 260, 2),
      0.006,
    );
  const field = smoothUnion(
    0.004,
    ellipsoid([0, 0, 0], [0.02, 0.015, 0.014]),
    vesicle(1),
    vesicle(-1),
    capsule([0.004, 0.014, -0.012], [0.012, 0.034, AMPULLA_TIP_Z], 0.003), // ampulla of the vas deferens
    capsule([-0.004, 0.014, -0.012], [-0.012, 0.034, AMPULLA_TIP_Z], 0.003),
  );
  return polygonise(field, [-0.04, -0.018, -0.034], [0.04, 0.04, 0.017], { cell: 0.002 });
}

/** One vas deferens, in the testes' own frame, from the tail of the epididymis to the back of the bladder. */
export function vasDeferensPath(s: number): [number, number, number][] {
  return [
    [s * 0.024, -0.02, -0.012],
    [s * 0.027, 0.01, -0.018],
    [s * 0.03, 0.045, -0.012],
    [s * 0.044, 0.085, 0.002],
    [s * 0.056, 0.115, -0.006],
    [s * 0.04, 0.125, -0.03],
    [s * 0.014, 0.1, -0.045],
  ];
}

function testes(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const s of [1, -1]) {
    // The left testis usually hangs a little lower than the right.
    const drop = s < 0 ? -0.006 : 0;
    const field = smoothUnion(
      0.003,
      ellipsoid([s * 0.024, drop, 0], [0.0125, 0.022, 0.015]),
      chain(
        [
          [s * 0.024, 0.022 + drop, -0.008], // head of the epididymis
          [s * 0.026, 0.0 + drop, -0.016],
          [s * 0.024, -0.02 + drop, -0.012], // tail
        ],
        [0.006, 0.0035, 0.0045],
      ),
    );
    const x0 = Math.min(s * 0.008, s * 0.04);
    const x1 = Math.max(s * 0.008, s * 0.04);
    parts.push(polygonise(field, [x0, -0.032, -0.022], [x1, 0.03, 0.017], { cell: 0.002 }));
    parts.push(tubeAlong(vasDeferensPath(s), () => 0.0019, { tubular: 60, radial: 7 }));
  }
  return merge(parts);
}

function penis(): THREE.BufferGeometry {
  const field = smoothUnion(
    0.004,
    chain(
      [
        [0, 0, 0],
        [0, -0.012, 0.022],
        [0, -0.04, 0.036],
        [0, -0.066, 0.04],
      ],
      [0.011, 0.0115, 0.011, 0.0105],
    ),
    ellipsoid([0, -0.076, 0.041], [0.0125, 0.012, 0.0125]), // glans
    ellipsoid([0, 0.004, -0.012], [0.012, 0.01, 0.014]), // bulb
    capsule([0.004, 0.006, -0.014], [0.024, 0.018, -0.03], 0.005, 0.004), // crura, to the pubic rami
    capsule([-0.004, 0.006, -0.014], [-0.024, 0.018, -0.03], 0.005, 0.004),
  );
  return polygonise(field, [-0.03, -0.09, -0.036], [0.03, 0.024, 0.056], { cell: 0.0022 });
}

/* ----------------------------------------------------- female reproductive */

/** One uterine tube, in the uterus's own frame, from the cornu to the fimbriated end. */
export function uterineTubePath(s: number): [number, number, number][] {
  return [
    [s * 0.019, 0.074, 0.024],
    [s * 0.04, 0.086, 0.016],
    [s * 0.058, 0.084, 0.004],
    [s * 0.066, 0.07, -0.006],
    [s * 0.06, 0.056, -0.01],
  ];
}

/**
 * WHERE THE UTERUS MAY BE, WEEK BY WEEK: pure geometry, no three.js.
 *
 * Authored in the uterus's own frame (origin at the external os, +y up, +z forward). Shared by
 * the shell (models.ts), the atlas (atlas/uterus.parts.ts) and the displacement of the organs
 * around it (pregnancyDisplacement.ts), so the three can never disagree about where the uterus
 * is.
 *
 * WHAT WENT WRONG. The uterus was a pear (non-pregnant) or an ellipsoid whose bottom pole was
 * fixed at 2 cm above the os (pregnant), and nothing else in the body knew about it. Measured on
 * the model's own meshes by the 2026-11 audit: the non-pregnant uterus reached 29 mm into the
 * bladder; the gravid one reached 36 to 40 mm into the pubic bones and 31 to 35 mm into the
 * muscles that hang from them, 28 mm into the bladder, and (see pregnancyDisplacement.ts) tens of
 * millimetres into every organ above it. The cause of the first two is geometric, not
 * anatomical: the model's bladder top is 6.6 cm above the external os and its cervix capsule
 * leans FORWARD, into the bladder's back wall, whereas Gray's puts the cervix BEHIND the bladder
 * (directed backward into the vagina) and the body of the uterus ON the bladder's upper surface.
 *
 * THE BONES AND THE BLADDER CANNOT MOVE (other organs and the pelvic-floor muscles are authored
 * against them). So the uterus is made to fit them, and the numbers below are MEASURED ON THIS
 * MODEL'S OWN MESHES (the probe is described in the 2026-11-27 DOCS NOTE), not anatomical
 * measurements and not invented ones:
 *  - `BLADDER_TOP_Y` 0.066: the highest vertex of the bladder shell (its apex toward the navel),
 *    uterus frame.
 *  - `PUBIC_TOP_Y` 0.09: the top of the pubic bones and of the muscles hung from them, 0.085,
 *    plus 5 mm.
 *  - `PUBIC_REAR_Z` 0.045: the rear surface of those bones and of the levator ani at the height
 *    of the symphysis, less 6 mm, so the pregnant uterus stays behind them while it is still
 *    in the true pelvis.
 *  - `CERVIX_BACK_SHIFT` 0.0065 and `NECK_RADIUS` 0.0085: the room for the cervix and the lower
 *    segment at the bladder's height is only 15 mm deep (the bladder's back wall is at world z
 *    -0.0187 and the coccyx's front at -0.034 at y -0.22), so the neck is a 17 mm tube centred 6.5
 *    mm behind the model's old cervix axis; wider, it meets one or the other. The cervix is drawn
 *    narrower than a real one (about 25 mm) for exactly that reason, and the limitation says so.
 * `MARGIN_M` (0.002) and every smoothing radius are DISPLAY choices.
 *
 * ANATOMY THIS ENCODES (Gray's, GRAYS42): the uterus is anteverted and anteflexed, so that its
 * body rests on the superior surface of the bladder; the cervix projects backward and downward
 * into the vagina. In pregnancy the uterus rises out of the true pelvis between the 12th and the
 * 16th week (Williams Obstetrics 25e, ch. 4 and 9: the fundus is at the pubic symphysis at about 12
 * weeks and at the umbilicus at about 20), which is where `RISE_FROM_WEEK` and `RISE_TO_WEEK`
 * put the lift; the lift itself is a drawing rule, not a measurement.
 */
/* ----------------------------------------- WHERE THE UTERUS MAY BE
 * It lives in this file, not its own, because tsconfig.node.json lists the files the production
 * build may reach and `placeholder.ts` reaches this one. */

export const BLADDER_TOP_Y = 0.066;
export const PUBIC_TOP_Y = 0.09;
export const PUBIC_REAR_Z = 0.045;
export const CERVIX_BACK_SHIFT = 0.0045;
/** Clearance kept between the uterus and the structure it rests on or lies behind, metres. A DISPLAY choice. */
export const MARGIN_M = 0.002;
/** Week by which the fundus has left the true pelvis, and the week the lift starts. */
export const RISE_FROM_WEEK = 12;
export const RISE_TO_WEEK = 16;
/** The most the body may be moved back to stay behind the pubis while still in the pelvis, metres. A DISPLAY choice: beyond it the uterus would meet the sacrum. */
export const MAX_BACK_SLIDE_M = 0.02;

function pelvicSmooth(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Height of the uterine fundus above the external os, metres, by gestational week.
 *
 * Landmarks from standard obstetric teaching (Cunningham et al., Williams Obstetrics
 * 25e, ch. 9): the fundus is at the pubic symphysis at about 12 weeks and at the
 * umbilicus at about 20; between 20 and 34 weeks the symphysis-fundal height in
 * centimetres tracks the gestational age in weeks; near term the presenting part
 * engages and the fundus drops a little. This is a drawing rule for the size of the
 * shape, not a quantity the simulation reads. 
 */
export function fundalHeight(weeks: number): number {
  const w = Math.max(0, Math.min(42, weeks));
  const stops: [number, number][] = [
    [0, 0.082],
    [6, 0.085],
    [12, 0.115],
    [20, 0.215],
    [36, 0.36],
    [40, 0.345],
    [42, 0.345],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (w <= stops[i][0]) {
      const [w0, h0] = stops[i - 1];
      const [w1, h1] = stops[i];
      return h0 + ((h1 - h0) * (w - w0)) / (w1 - w0);
    }
  }
  return stops[stops.length - 1][1];
}

/**
 * The non-pregnant body: an ellipsoid resting ON the bladder's upper surface. It was centred at
 * y 0.052 with a 30 mm vertical semi-axis (bottom at 0.022, 4 cm inside the bladder); it is now
 * a squatter ellipsoid whose bottom is `MARGIN_M` above the bladder's top. Its width and its
 * depth are unchanged, its height is not: the model's bladder is high, and keeping the old
 * 30 mm height would have put the fundus at 0.118. The semi-axes are a drawing choice.
 */
export const NONPREG_RADII: V3 = [0.0235, 0.022, 0.0165];
export const NONPREG_CENTRE: V3 = [0, BLADDER_TOP_Y + MARGIN_M + NONPREG_RADII[1], 0.022];

export interface GravidBody {
  centre: V3;
  radii: V3;
  /** Height of the lowest point of the body ellipsoid above the os. */
  bottom: number;
}

/**
 * Centre and semi-axes of the gravid uterine body for a gestational age. Shared with the fetus
 * and with the glass outline (which draws the belly round exactly this ellipsoid).
 *
 * The top (fundus) is the cited height, as before. What changed is the bottom: the old
 * ellipsoid ran down to 2 cm above the os at every week, through the pubic bones and the
 * bladder. Now the bottom rises from 2 cm (weeks 12 and under: the uterus is a pelvic organ)
 * to `PUBIC_TOP_Y` (16 weeks and over: it has left the pelvis), the centre and height follow,
 * and the width is unchanged. While it is still low it is slid back until its front is behind
 * the pubis (`PUBIC_REAR_Z`), by no more than `MAX_BACK_SLIDE_M`. Between the two the lower
 * segment is the funnel returned by `lowerSegment`.
 */
export function gravidShape(weeks: number): GravidBody {
  const h = fundalHeight(weeks);
  const rx = 0.31 * h;
  const rz = 0.23 * h;
  const cz0 = 0.02 + 0.2 * h;
  const bottom = 0.02 + (PUBIC_TOP_Y - 0.02) * pelvicSmooth((weeks - RISE_FROM_WEEK) / (RISE_TO_WEEK - RISE_FROM_WEEK));
  const ry = (h - bottom) / 2;
  const cy = (h + bottom) / 2;
  // Smallest slide back that puts the front of every slice that is still below the pubic top
  // behind the pubis. The scan is 2 mm steps over the low part of the ellipsoid only.
  let slide = 0;
  if (bottom < PUBIC_TOP_Y - MARGIN_M) {
    for (; slide < MAX_BACK_SLIDE_M; slide += 0.001) {
      let front = -Infinity;
      for (let y = bottom; y <= PUBIC_TOP_Y; y += 0.002) {
        const q = 1 - ((y - cy) / ry) ** 2;
        if (q > 0) front = Math.max(front, cz0 - slide + rz * Math.sqrt(q));
      }
      if (front <= PUBIC_REAR_Z) break;
    }
  }
  return { centre: [0, cy, cz0 - slide], radii: [rx, ry, rz], bottom };
}

/** Centre and semi-axes of the gravid uterine body for a week: the ellipsoid of `gravidShape`. Shared with the fetus fit, the atlas and the glass outline. */
export function gravidBody(weeks: number): { centre: V3; radii: V3 } {
  const { centre, radii } = gravidShape(weeks);
  return { centre, radii };
}

/** The tilted cervix: external os to internal os, a capsule leaning BACK as it rises. */
export const CERVIX_A: V3 = [0, 0, -0.008];
export const CERVIX_B: V3 = [0, 0.024, -0.008 - CERVIX_BACK_SHIFT];
export const CERVIX_RA = 0.0095;
export const CERVIX_RB = 0.0075;
/** Radius of the lower segment while it passes behind the bladder, metres. See above. */
export const NECK_RADIUS = 0.0075;

export interface Funnel {
  a: V3;
  b: V3;
  ra: number;
  rb: number;
}

/**
 * The lower uterine segment joining the cervix to the body, as capsules: a straight tube that
 * stays behind the bladder's back wall up to the bladder's top, then a cone that opens into the
 * body ellipsoid. Empty where the body itself reaches the cervix (a pelvic uterus, bottom still
 * at 2 cm).
 */
export function lowerSegment(body: { centre: V3; radii: V3; bottom: number }): Funnel[] {
  if (body.bottom < 0.04) return [];
  const z = CERVIX_B[2];
  const top = Math.min(body.bottom + 0.014, body.centre[1]);
  return [
    { a: [0, CERVIX_B[1] - 0.004, z], b: [0, BLADDER_TOP_Y, z], ra: NECK_RADIUS, rb: NECK_RADIUS },
    { a: [0, BLADDER_TOP_Y, z], b: [0, top, Math.min(body.centre[2], z + 0.5 * (body.centre[2] - z))], ra: NECK_RADIUS, rb: Math.min(0.5 * body.radii[0], 0.03) },
  ];
}

/**
 * The non-pregnant isthmus: the same tube behind the bladder, then a cone into the underside of
 * the body that rests on it. Longer than it was: the body moved up 4 cm to clear the bladder.
 */
export function nonpregIsthmus(): Funnel[] {
  const z = CERVIX_B[2];
  return [
    { a: [0, CERVIX_B[1] - 0.004, z], b: [0, BLADDER_TOP_Y, z], ra: NECK_RADIUS, rb: NECK_RADIUS },
    { a: [0, BLADDER_TOP_Y, z], b: [0, NONPREG_CENTRE[1] - 0.006, NONPREG_CENTRE[2] - 0.012], ra: NECK_RADIUS, rb: 0.0155 },
  ];
}

function uterus(params: ModelParams): THREE.BufferGeometry {
  const weeks = params.gestationWeeks ?? 0;
  // The cervix leans BACK as it rises (Gray's: it projects backward into the vagina), which is
  // what takes its front edge out of the bladder's back wall; see pelvicUterus.ts.
  const cervix = capsule(CERVIX_A, CERVIX_B, CERVIX_RA, CERVIX_RB);

  if (weeks < 6) {
    // The non-pregnant uterus: a body resting on the bladder's upper surface, on a cervix that
    // runs up behind the bladder, joined by the isthmus.
    const bodyCentre = NONPREG_CENTRE;
    const isthmus = nonpregIsthmus().map((f) => capsule(f.a, f.b, f.ra, f.rb));
    const field = smoothUnion(0.012, cervix, ...isthmus, ellipsoid(bodyCentre, NONPREG_RADII));
    const body = polygonise(field, [-0.028, -0.014, -0.03], [0.028, bodyCentre[1] + NONPREG_RADII[1] + 0.004, 0.04], { cell: 0.0022 });
    const tubes = [1, -1].map((s) =>
      // The tube widens from the isthmus at the uterus to the ampulla, where
      // fertilisation happens, and ends in the fimbriae that sweep the ovary.
      tubeAlong(uterineTubePath(s), (t) => 0.0019 + 0.0034 * t * t, { tubular: 40, radial: 8 }),
    );
    return merge([body, ...tubes]);
  }

  const shape = gravidShape(weeks);
  const { centre, radii } = shape;
  const funnel = lowerSegment(shape);
  const wall = smoothUnion(
    0.014,
    cervix,
    ...funnel.map((f) => capsule(f.a, f.b, f.ra, f.rb)),
    ellipsoid(centre, radii),
  );
  const cell = Math.max(0.0024, radii[1] / 26);
  // The lower z bound was `centre[2] - radii[2] - 0.004`, which for a body that has come
  // forward (centre z = 0.02 + 0.2h) is above the cervix's back wall and sliced the cervix
  // off flat. The box now also reaches the tilted cervix, which lies further back.
  const body = polygonise(
    wall,
    [-radii[0] - 0.004, -0.014, Math.min(CERVIX_B[2] - CERVIX_RB - 0.004, centre[2] - radii[2] - 0.004)],
    [radii[0] + 0.004, centre[1] + radii[1] + 0.004, centre[2] + radii[2] + 0.004],
    { cell },
  );
  const parts = [body];

  // THE PLACENTA IS NOT PART OF THE SHELL. A disc was merged in here as a "denser patch"
  // seen through the wall, but the shell is drawn as glass with a bright rim, so the disc
  // read as a white ring (a lens) floating in the uterus, and the atlas draws its own
  // placenta as a solid dark-red part (uterus.parts.ts / uterus.detail.ts), exactly on the
  // posterior wall, whenever the uterus is open. Drawing it twice, once wrongly, is gone.
  for (const s of [1, -1]) {
    // The tubes are carried up with the fundus.
    const lift = centre[1] + 0.55 * radii[1] - 0.074;
    const spread = Math.max(0, radii[0] * 0.72 - 0.019);
    const path = uterineTubePath(s).map((p) => [p[0] + s * spread, p[1] + lift, p[2] + centre[2] - 0.02] as V3);
    parts.push(tubeAlong(path, (t) => 0.0019 + 0.0034 * t * t, { tubular: 40, radial: 8 }));
  }
  return merge(parts);
}

function ovaries(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const s of [1, -1]) {
    // Almond-sized, and pitted by the follicles ripening under the surface.
    const field = displacedNear(ellipsoid([s * 0.05, 0, 0], [0.0155, 0.0085, 0.0075]), (x, y, z) => 0.0009 * fbm(x, y, z, 330, 2), 0.005);
    parts.push(polygonise(field, [s * 0.05 - 0.018, -0.011, -0.01], [s * 0.05 + 0.018, 0.011, 0.01], { cell: 0.0015 }));
  }
  return merge(parts);
}

/*
 * THE CERVIX IN THE VAULT IS ANATOMY, NOT AN OVERLAP (round 3, agent pv). The audit reads the uterus 5.5 mm inside this shell; Gray's
 * (GRAYS42, female genital organs) has the lower part of the cervix, the portio vaginalis, project into the top of the vagina and the
 * vault (fornices) wrap it on every side, so the two closed surfaces must interpenetrate there. 5.5 mm is a lower bound on the depth
 * of the cervical tip below the vault's own surface and is far less than the vaginal lumen's 19 mm width, so the cervix is not
 * deeper than the vault and nothing here was changed. The uterus belongs to another agent in this round.
 */
function vagina(): THREE.BufferGeometry {
  // The canal is a collapsed tube, wider from side to side than front to back; the
  // field is evaluated in a frame squeezed along z to flatten it.
  const canal = chain(
    [
      [0, -0.002, 0.0],
      [0, -0.04, 0.012],
      [0, -0.072, 0.036],
    ],
    [0.0095, 0.009, 0.008],
  );
  const flattened: Sdf = (x, y, z) => {
    // Squeeze about the canal's own axis, which leans forward as it descends.
    const axisZ = y > -0.04 ? ((-0.002 - y) / 0.038) * 0.012 : 0.012 + ((-0.04 - y) / 0.032) * 0.024;
    return canal(x, y, axisZ + (z - axisZ) / 0.62);
  };
  const field = smoothUnion(
    0.003,
    flattened,
    // The erectile tissue of the vulva: the two vestibular bulbs either side of the
    // opening, and the clitoris - glans, body and the crura that anchor it. These are
    // the structures that engorge during arousal, the homologue of the penile corpora.
    ellipsoid([0.0095, -0.078, 0.04], [0.004, 0.012, 0.006]),
    ellipsoid([-0.0095, -0.078, 0.04], [0.004, 0.012, 0.006]),
    sphere([0, -0.064, 0.058], 0.004),
    capsule([0, -0.062, 0.056], [0, -0.058, 0.046], 0.003),
    capsule([0, -0.058, 0.046], [0.017, -0.07, 0.03], 0.003, 0.0022),
    capsule([0, -0.058, 0.046], [-0.017, -0.07, 0.03], 0.003, 0.0022),
  );
  return polygonise(field, [-0.022, -0.094, -0.012], [0.022, 0.01, 0.066], { cell: 0.0019 });
}

function breasts(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const s of [1, -1]) {
    let f: Sdf = ellipsoid([s * 0.072, -0.004, -0.012], [0.05, 0.052, 0.036]);
    // Flat against the chest wall.
    f = smoothSubtract(0.01, f, halfSpace([0, 0, -0.03], [0, 0, -1]));
    f = smoothUnion(0.003, f, sphere([s * 0.074, -0.012, 0.024], 0.005));
    parts.push(polygonise(f, [s * 0.072 - 0.054, -0.06, -0.034], [s * 0.072 + 0.054, 0.052, 0.032], { cell: 0.0045 }));
  }
  // DRAPED ON THE CHEST WALL (paths.ts `breastDrape`): the flat back plane was 25 mm inside the rib
  // cage and the chest-wall muscles (and the breast 14 mm inside each lung). Gray's: the breast rests on
  // the pectoral fascia over pectoralis major, in front of the muscle and the ribs.
  const g = merge(parts);
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, pos.getZ(i) + breastDrape(pos.getX(i), pos.getY(i)));
  pos.needsUpdate = true;
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/* ------------------------------------------------------------------ fetus */

/** Weight Hadlock's regression gives at 40 weeks, grams: the size the fetal model is authored at. */
const TERM_WEIGHT_G = Math.exp(0.578 + 0.332 * 40 - 0.00354 * 40 * 40);

/**
 * Fetal weight by gestational age, grams: ln W = 0.578 + 0.332 GA - 0.00354 GA^2
 * (Hadlock, Harrist and Martinez-Poyer 1991, Radiology 181:129-133, whose abstract
 * gives the two ends of the curve - 35 g at 10 weeks and 3,619 g at 40 - that this
 * expression reproduces). The study covers 10 to 40 weeks; below 10 the embryo is held
 * at the 10-week size rather than extrapolated.
 */
export function fetalWeight_g(weeks: number): number {
  const w = Math.max(10, Math.min(40, weeks));
  return Math.exp(0.578 + 0.332 * w - 0.00354 * w * w);
}

/** Linear scale of the fetal model at a gestational age: the cube root of the weight ratio. */
export function fetalScale(weeks: number): number {
  return Math.cbrt(fetalWeight_g(weeks) / TERM_WEIGHT_G);
}

export interface FetalFit {
  /** The scale the cited weight asks for: `fetalScale(weeks)`. */
  wanted: number;
  /** The largest uniform scale at which every vertex, cord included, is inside the sac. */
  fitMax: number;
  /** The scale actually used: min(wanted, clearance * fitMax). */
  scale: number;
  /** True when the cavity, not the weight, set the scale. */
  clamped: boolean;
  /** Where the term-frame origin goes, in the uterus frame (the fetus shares its origin). */
  offset: V3;
}

/** Fraction of the exact vertex fit that is used, so the polygonised sac's cell error cannot let a vertex through. */
const FETAL_CLEARANCE = 0.97;

/**
 * SIZE AND PLACE OF THE FETUS FOR A GESTATIONAL AGE.
 *
 * WHAT WAS WRONG. `fetus()` builds the one term-sized, head-down figure and nothing ever
 * scaled or moved it: `fetalScale` was referenced by no caller, and OrganSet rebuilt only
 * the uterus per week. So at 24 weeks a term-sized fetus, authored about the external os,
 * hung out of the bottom of a uterus a third its size, through the pelvis, head below the
 * body. The shell is not rebuilt per week any more; the WHOLE organ (shell, and by
 * following the shell's transform every interior part and flow stream authored in the
 * term frame) is given one uniform scale and one offset.
 *
 * THE SIZE RULE. The repository cites a fetal WEIGHT by week (Hadlock 1991, via
 * `fetalWeight_g`) and no fetal length by week. The linear scale is therefore
 * `fetalScale(weeks)` = (weight(w) / weight(40 wk))^(1/3): isometric scaling, a drawing
 * rule derived from the cited weight, NOT a measured length. Before 10 weeks Hadlock's
 * regression does not apply, so the embryo is drawn at the 10-week size, not extrapolated.
 *
 * THE FIT. The scale the weight asks for is larger than the sac the uterus model draws at
 * EVERY week (the model's gravid body is about 16 cm deep at term, a flexed term fetus is
 * about 15 cm deep in the figure's own frame, and the sac is smaller than the body by the
 * wall and the lining). It is not shrunk silently: `wanted` and `fitMax` are both
 * returned so callers and the report can say by how much, and the result is clamped to
 * the largest uniform scale at which every vertex, the cord included, lies inside the
 * sac ellipsoid (the same radii the uterus atlas draws, passed in as `sac`), centred on
 * the middle of the figure's bounding box. That is closed form: for the ellipsoid
 * sum((s(v-c)/R)^2) <= 1, s = 1 / max_v |(v - c)/R|.
 */
export function fetalFit(weeks: number, positions: ArrayLike<number>, sacCentre: V3, sac: V3): FetalFit {
  const wanted = fetalScale(weeks);
  // Mutable tuples, not V3: V3 is readonly (sdf.ts) and these two bounds are written in the loop below.
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k];
      if (v < lo[k]) lo[k] = v;
      if (v > hi[k]) hi[k] = v;
    }
  }
  const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  let worst = 0;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const dx = (positions[i] - c[0]) / sac[0];
    const dy = (positions[i + 1] - c[1]) / sac[1];
    const dz = (positions[i + 2] - c[2]) / sac[2];
    worst = Math.max(worst, dx * dx + dy * dy + dz * dz);
  }
  const fitMax = worst > 0 ? 1 / Math.sqrt(worst) : wanted;
  const scale = Math.min(wanted, FETAL_CLEARANCE * fitMax);
  return {
    wanted,
    fitMax,
    scale,
    clamped: scale < wanted,
    offset: [sacCentre[0] - scale * c[0], sacCentre[1] - scale * c[1], sacCentre[2] - scale * c[2]],
  };
}

/**
 * A fetus at term size, head down (the usual presentation at term), curled into the
 * flexed attitude a uterus holds it in, with the first of its cord.
 * The shell is always built at term size; its size and place for a given week are
 * applied to the whole organ by `fetalFit` (see there). It is a figure, not a growth
 * model, so the proportions of a 12-week fetus are those of a small term baby.
 */
function fetus(): THREE.BufferGeometry {
  const limb = (s: number): Sdf =>
    union(
      capsule([s * 0.034, 0.1, 0.012], [s * 0.04, 0.03, 0.066], 0.019, 0.016), // thigh, flexed
      capsule([s * 0.04, 0.03, 0.066], [s * 0.022, 0.102, 0.084], 0.014, 0.011), // lower leg
      ellipsoid([s * 0.02, 0.118, 0.09], [0.009, 0.018, 0.009]), // foot
      capsule([s * 0.05, -0.05, 0.012], [s * 0.056, 0.0, 0.046], 0.013, 0.012), // upper arm
      capsule([s * 0.056, 0.0, 0.046], [s * 0.02, -0.044, 0.068], 0.011, 0.009), // forearm, across the chest
    );
  const field = smoothUnion(
    0.012,
    sphere([0, -0.13, 0.014], 0.05), // head, chin on chest
    ellipsoid([0, -0.012, 0.008], [0.046, 0.086, 0.042]), // trunk
    ellipsoid([0, 0.104, 0.0], [0.044, 0.04, 0.038]), // pelvis
    limb(1),
    limb(-1),
  );
  const body = polygonise(field, [-0.074, -0.184, -0.046], [0.074, 0.15, 0.104], { cell: 0.0052 });
  const cord = tubeAlong(
    [
      [0, 0.02, 0.05],
      [0.03, 0.06, 0.08],
      [0.05, 0.12, 0.05],
      [0.03, 0.17, 0.0],
      [0.0, 0.2, -0.05],
    ],
    () => 0.006,
    { tubular: 40, radial: 7 },
  );
  return merge([body, cord]);
}

/* --------------------------------------------------------------- dispatch */

const BUILDERS: Record<string, (params: ModelParams) => THREE.BufferGeometry> = {
  brain,
  eyes,
  spinal_cord: spinalCord,
  thyroid,
  thymus,
  heart,
  lung_l: () => lung(-1),
  lung_r: () => lung(1),
  trachea,
  diaphragm,
  oesophagus,
  liver,
  gallbladder,
  stomach,
  pancreas,
  spleen,
  adrenal_l: () => adrenal(-1),
  adrenal_r: () => adrenal(1),
  kidney_l: () => kidney(-1),
  kidney_r: () => kidney(1),
  ureters,
  intestine_small: intestineSmall,
  intestine_large: intestineLarge,
  bladder,
  prostate,
  testes,
  penis,
  uterus,
  ovaries,
  vagina,
  breasts,
  fetus,
  // Head and neck, then the skeleton. One file per organ under ./shells/, so the people
  // who draw them edit those files and not this registry.
  mouth,
  salivary_glands: salivaryGlands,
  pharynx,
  nasal_cavity: nasalCavity,
  ears,
  skull,
  vertebral_column: vertebralColumn,
  thoracic_cage: thoracicCage,
  upper_limb_bones: upperLimbBones,
  lower_limb_bones: lowerLimbBones,
  // The muscles layer, one file per organ under ./shells/ like the skeleton.
  head_neck_muscles: headNeckMuscles,
  chest_wall_muscles: chestWallMuscles,
  abdominal_wall_muscles: abdominalWallMuscles,
  back_muscles: backMuscles,
  shoulder_arm_muscles: shoulderArmMuscles,
  hip_thigh_muscles: hipThighMuscles,
  pelvic_floor_muscles: pelvicFloorMuscles,
  pelvic_floor_muscles_female: pelvicFloorMusclesFemale,
  // The lymph layer: one file, shells/lymphatics.ts.
  lymphatics,
};

export function modelNames(): string[] {
  return Object.keys(BUILDERS);
}

/** Build one organ's shell. Throws on an unknown name: a missing organ should be loud. */
export function buildModel(model: string, params: ModelParams = {}): THREE.BufferGeometry {
  const builder = BUILDERS[model];
  if (!builder) throw new Error(`anatomy: no model named "${model}"`);
  const geometry = builder(params);
  geometry.computeBoundingSphere();
  return geometry;
}
