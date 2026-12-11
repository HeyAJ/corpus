import * as THREE from 'three';
import type { SimSnapshot } from '../../bridge/types';
import { lymphFlowPaths } from '../anatomy/shells/lymphatics';
import { displaceOrganVertices, fieldForBody } from '../anatomy/pregnancyDisplacement';

/**
 * LYMPH YOU CAN SEE WHILE THE LAYER IS ON.
 *
 * The opened organ already has its own droplets (anatomy/atlas/lymphatics.detail.ts), but those exist only while the lymphatic organ is the selected one. A visitor who
 * switches the Lymph layer on and does not open anything should still see lymph going somewhere, so this small overlay (the same job GiBolus does for the gut) draws pale droplets
 * along every collecting vessel, trunk and duct, in the direction lymph flows: up the body, and on through the thoracic duct and the right lymphatic duct towards the two
 * venous angles. It reads the SAME path list as the opened organ (`lymphFlowPaths`), so the two cannot disagree about where lymph goes.
 *
 * WHAT DRIVES IT. The droplets' rate follows the thoracic duct's own activity in the snapshot (`anatomy.parts['lymphatics.thoracic_duct']`), which the engine's deriver builds from
 * `exertion` through the atlas file's drive (GH14: the muscle pump moves lymph, so lymph flow rises with exercise). That is the one signal path every organ's drive takes; nothing is
 * read from the simulation directly and nothing is written to it. The engine has no lymph flow, so the PACE is a display choice, not a flow in any unit.
 *
 * REDUCED MOTION freezes the droplets where they are (no advance); the layer's colours stay.
 *
 * PREGNANCY. The lymph shell is displaced by the pregnancy field like every soft organ; the droplets' curves go through the same function (`displaceOrganVertices`) so they stay on the
 * ducts, recomputed only when the gestational week changes.
 *
 * COST. One draw call, a few hundred points, built the first time the layer is switched on (the path list is not free) and then only shown or hidden; nothing runs while it is hidden.
 *
 * SCREEN. Points in the same alpha-blended, depth-test-off bucket the hormone droplets use (render order 23): they read as a pale fluid over the straw-green lymph tubes and over the
 * organs behind. The sprite is a disc with a darker rim, so a pale droplet is visible on the cream page, not lost on it.
 */

/** Droplets per metre of path. A display choice. */
const PER_METRE = 70;
/** The smallest number of droplets a path gets. A display choice. */
const MIN_COUNT = 3;
/** Samples per path curve (even in arc length). A display choice. */
const SAMPLES = 64;
/** The distance a droplet travels per second at rate 1, metres of scene. A display choice, not a lymph velocity. */
const SPEED = 0.03;
/** The resting rate, and what each unit of the duct's activity above rest adds. Display choices. */
const REST_RATE = 0.45;
const RATE_GAIN = 2.6;
/** The duct's resting activity (the atlas file's `rest` for the thoracic duct). Keep in step with src/data/anatomy/lymphatics.json. */
const DUCT_REST = 0.2;
/** Droplet size attribute: pixels times the distance from the camera. A display choice (about 4 px at the usual 1.4 m). */
const DROP_SIZE = 5.6;
const DROP_MIN_PX = 2.5;
const DROP_MAX_PX = 8;
/** A pale straw (sRGB hex). A display choice. */
const DROP_COLOUR = 0xf4efb4;

interface Path {
  /** SAMPLES points of the resting curve, x y z interleaved. */
  base: Float32Array;
  /** The same points moved by the pregnancy field (equal to `base` when there is none). */
  live: Float32Array;
  length: number;
  /** Index of this path's first droplet and how many it has. */
  first: number;
  count: number;
}

export class LymphFlow {
  readonly root = new THREE.Group();

  private built = false;
  private paths: Path[] = [];
  private u = new Float32Array(0);
  private speed = new Float32Array(0);
  private points: THREE.Points | null = null;
  private positionAttr: THREE.BufferAttribute | null = null;
  private rate = REST_RATE;
  private weeks = -1;
  private sex: 'male' | 'female' = 'male';

  constructor() {
    this.root.visible = false;
  }

  /** Show or hide the droplets. The first time they are shown the paths are built; hiding stops all work. */
  setVisible(on: boolean): void {
    if (on && !this.built) this.build();
    this.root.visible = on;
  }

  /** Read the two things the droplets follow: the duct's activity, and the body's sex and week for the pregnancy field. */
  pushSnapshot(s: SimSnapshot): void {
    const act = s.anatomy?.parts?.['lymphatics.thoracic_duct'];
    this.rate = REST_RATE + RATE_GAIN * Math.max(0, (act ?? DUCT_REST) - DUCT_REST);
    const sex = s.reproductive.sex;
    const weeks = sex === 'female' && s.reproductive.pregnancy.pregnant ? Math.max(0, Math.round(s.reproductive.pregnancy.gestationWeeks)) : 0;
    if (sex !== this.sex || weeks !== this.weeks) {
      this.sex = sex;
      this.weeks = weeks;
      if (this.built) this.displace();
    }
  }

  /** Advance the droplets. A hidden or frozen overlay does nothing. */
  update(dt: number, reducedMotion: boolean): void {
    if (!this.root.visible || !this.built || !this.positionAttr || reducedMotion) return;
    const out = this.positionAttr.array as Float32Array;
    for (const p of this.paths) {
      for (let k = 0; k < p.count; k++) {
        const i = p.first + k;
        this.u[i] = (this.u[i] + (SPEED * this.speed[i] * this.rate * dt) / p.length) % 1;
        this.place(p, i, this.u[i], out);
      }
    }
    this.positionAttr.needsUpdate = true;
  }

  dispose(): void {
    if (this.points) {
      this.points.geometry.dispose();
      (this.points.material as THREE.Material).dispose();
    }
  }

  /* ----------------------------------------------------------------------- internals */

  private place(p: Path, i: number, u: number, out: Float32Array): void {
    const f = u * (SAMPLES - 1);
    const a = Math.min(SAMPLES - 2, Math.floor(f));
    const t = f - a;
    for (let c = 0; c < 3; c++) out[i * 3 + c] = p.live[a * 3 + c] * (1 - t) + p.live[(a + 1) * 3 + c] * t;
  }

  /** Apply the pregnancy field to every path's samples (a no-op copy when the body has none). */
  private displace(): void {
    const field = fieldForBody(this.sex, this.weeks);
    for (const p of this.paths) displaceOrganVertices(field, { id: 'lymphatics', layer: 'lymph' }, [0, 0, 0], p.base, p.live);
    if (this.positionAttr) {
      const out = this.positionAttr.array as Float32Array;
      for (const p of this.paths) for (let k = 0; k < p.count; k++) this.place(p, p.first + k, this.u[p.first + k], out);
      this.positionAttr.needsUpdate = true;
    }
  }

  private build(): void {
    this.built = true;
    let total = 0;
    for (const spec of lymphFlowPaths()) {
      const curve = new THREE.CatmullRomCurve3(
        spec.points.map((q) => new THREE.Vector3(q[0], q[1], q[2])),
        false,
        'catmullrom',
        spec.tension,
      );
      const base = new Float32Array(SAMPLES * 3);
      const v = new THREE.Vector3();
      for (let i = 0; i < SAMPLES; i++) {
        curve.getPointAt(i / (SAMPLES - 1), v);
        base.set([v.x, v.y, v.z], i * 3);
      }
      const length = Math.max(1e-3, curve.getLength());
      const count = Math.max(MIN_COUNT, Math.round(length * PER_METRE));
      this.paths.push({ base, live: Float32Array.from(base), length, first: total, count });
      total += count;
    }
    // A fixed pseudo-random start along each path and a little variety in pace, the same on every load.
    this.u = new Float32Array(total);
    this.speed = new Float32Array(total);
    for (const p of this.paths) {
      for (let k = 0; k < p.count; k++) {
        const i = p.first + k;
        this.u[i] = (k + ((i * 2654435761) % 1000) / 1000) / p.count;
        this.speed[i] = 0.8 + 0.4 * (((i * 40503) % 997) / 997);
      }
    }
    const geometry = new THREE.BufferGeometry();
    this.positionAttr = new THREE.BufferAttribute(new Float32Array(total * 3), 3);
    this.positionAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', this.positionAttr);
    const size = new THREE.BufferAttribute(new Float32Array(total).fill(DROP_SIZE), 1);
    geometry.setAttribute('aSize', size);
    const colour = new THREE.Color(DROP_COLOUR);
    const material = new THREE.ShaderMaterial({
      name: 'LymphFlow',
      uniforms: { uColour: { value: new THREE.Vector3(colour.r, colour.g, colour.b) }, uMin: { value: DROP_MIN_PX }, uMax: { value: DROP_MAX_PX } },
      vertexShader: /* glsl */ `
        attribute float aSize;
        uniform float uMin, uMax;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize / -mv.z, uMin, uMax);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColour;
        void main() {
          float r = length(gl_PointCoord - vec2(0.5)) * 2.0;
          if (r > 1.0) discard;
          // A solid disc with a darker rim, so a pale droplet reads on the cream page.
          vec3 c = mix(uColour, uColour * 0.55, smoothstep(0.55, 0.9, r));
          gl_FragColor = vec4(c, 0.92 * (1.0 - smoothstep(0.85, 1.0, r)));
        }
      `,
      blending: THREE.NormalBlending,
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });
    this.points = new THREE.Points(geometry, material);
    this.points.renderOrder = 23;
    this.points.frustumCulled = false;
    this.root.add(this.points);
    this.displace();
  }
}
