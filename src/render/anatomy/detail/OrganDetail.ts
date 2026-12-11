import * as THREE from 'three';
import type { OrganId } from '../../../data/types';
import type { SimSnapshot } from '../../../bridge/types';
import { ANATOMY, atlasOf } from '../../../data/anatomy';
import type { OrganHandle } from '../../organs/OrganSet';
import type { GeometryFactory } from '../GeometryFactory';
import type { PartGeometry } from '../parts';
import { DETAIL_SPECS } from '../atlas/details';
import type { V3 } from '../sdf';
import { FlowField } from './FlowField';
import { displaceOrganVertices, fieldForBody, isDisplacedOrgan, type PreparedField } from '../pregnancyDisplacement';
import { createPartMaterial } from './PartMaterial';
import { patchForCut, setCut, sliceKeeps, type CutUniforms, type SlicePlane } from '../../materials/sliceCut';
import type { DetailContext, FlowSpec, OrganDetailSpec, PartHandle } from './types';
import {
  PARENT_GLASS_DROP,
  FOCUS_EASE_S,
  FOCUS_ANCESTOR_OPACITY,
  FOCUS_FAINT_OPACITY,
  FOCUS_PARENT_GLASS_DROP,
  FOCUS_STREAM_FRACTION,
  isCloseLook,
  REVEAL_PICKABLE,
  zoomedIn,
  buildRevealTree,
  revealReach,
  revealedSet,
  selectionReveals,
  stepReveal,
  type RevealTree,
} from './reveal';

/**
 * THE INSIDE OF THE SELECTED ORGAN: MESHES, MATERIALS, PARTICLES AND THE FRAME LOOP.
 *
 * Who owns what. An atlas module (../atlas/<name>.detail.ts) owns only what is particular
 * to its organ: which streams run through it and what its parts do each frame. This class
 * owns everything that is the same for every organ: building the meshes from the parts the
 * geometry worker returns, colouring them from the atlas data, giving each a live glow
 * from the engine's activity index, fading an interior in and out, following the shell's
 * own beating and breathing, picking, labels. The seam between them is `./types.ts`.
 *
 * WHAT HAPPENS WHEN AN ORGAN IS SELECTED.
 *   1. `show()` asks the factory for the parts of the organ's atlas (a worker round trip,
 *      cached afterwards) and the atlas module for its flows. Until that resolves NOTHING
 *      is drawn, and if the user has selected something else by then the result is cached
 *      but not shown: a stale interior popping up over the wrong organ is worse than a
 *      short wait.
 *   2. The interior is a THREE.Group per organ instance (so the two kidneys each have
 *      one even though they share an atlas), kept after the first build. Reselecting an
 *      organ is therefore instant.
 *   3. Every frame the group copies the LIVE transform of the selected organ's shell
 *      (`handle.absorption`), which is where the heart's pulse and the lungs' inflation
 *      are applied, so the interior beats and breathes with the glass that holds it.
 *   4. Every frame the defaults are applied FIRST (each part in its data colour, glowing
 *      in proportion to its activity; each stream at rate 1) and the atlas module's
 *      `animate` second, so a module says only what is different about its organ. The call
 *      is wrapped: a module that throws is logged once per organ and skipped from then on,
 *      because one broken interior must not stop the frame loop for the whole body.
 *
 * STRUCTURES WITHIN STRUCTURES. An atlas part may name a `parent` (anatomy-types.ts), and the
 * parts builder draws the child like any other part. What is new here is only WHEN it shows:
 * every frame `updateReveal` asks the pure rule in ./reveal.ts which children are wanted (the
 * selected or flown-to part is their parent or ancestor, or the camera is close to the parent)
 * and fades each one towards that. A hidden child is not drawn, picked or labelled. While a
 * part's children show, the part itself is thinned to glass (PARENT_GLASS_DROP), otherwise a
 * solid septum or a picked ventricle would hide what is inside it. A child with no drives of its
 * own shows its parent's activity, worked out here from the data and never from the simulation.
 * A CHILD RIDES ITS PARENT. Unless an atlas module gives a child a pose of its own, it takes its
 * parent's scale, pivot and offset each frame, so papillary muscles swell and shrink with the
 * ventricle they hang in and the cusps of a valve fold with the valve, without the module
 * having to name them. Triangles: the heart's interior went from 24,276 to 47,864 (just under
 * 2x), the limit above which children would have to be built lazily, so every child is built
 * with its organ; the next atlas to add many children should measure the same way.
 *
 * NOTHING HERE WRITES TO THE SIMULATION.
 *
 * REDUCED MOTION. When the user asks for it, particles are held where they are (the streams
 * are stepped by zero seconds) while colours, glows and densities stay live. Whatever an
 * atlas module animates through `ctx.reducedMotion` is its own decision.
 *
 * THE DEBUG FALLBACK. While the per-organ part builders were being written, no organ had
 * any parts, and a framework that draws nothing cannot be seen working. When
 * `OrganDetail.debugFallback` is true (or `window.__corpusDetailDebug` is set before an
 * organ is selected) an atlas with NO parts is shown as three coloured spheres and one
 * looping stream inside the organ's bounding sphere. It is off by default, it never
 * applies to an atlas that has parts, and it carries no anatomy: it exists to prove the
 * pipeline, not to depict an organ.
 */

const PART_RENDER_ORDER = 31;
/**
 * GLASS PARTS. Many organs are a wall around something: the cortex around the thalamus,
 * a ventricle's muscle around its blood, a renal capsule around the pyramids. Drawn solid,
 * the wall is all anyone would ever see. So a part whose opacity an atlas module sets
 * below GLASS_BELOW is drawn as GLASS: it stops writing depth (so it cannot hide what is
 * behind it or inside it) and it is drawn AFTER the solid parts, which is the order that
 * makes it tint what lies behind it and be hidden by what lies in front of it. Its alpha
 * is also weighted towards its silhouette in the shader (see PartMaterial), so the middle
 * of a lobe is clear and its outline still reads. Two glass parts that overlap simply
 * blend; that is not order-independent, and at these opacities nobody can tell.
 *
 * This also removed a real artefact: neighbouring cortical slabs share a surface, and two
 * depth-writing meshes on one surface fight for every pixel in stripes.
 */
const GLASS_BELOW = 0.98;
const GLASS_RENDER_ORDER = 33;
const FLOW_RENDER_ORDER = 36;
/** A part drawn fainter than this is not there to be tapped (a display rule: invisible is not pickable). */
const PICK_MIN_OPACITY = 0.05;
const FADE_IN_S = 0.3;
const FADE_OUT_S = 0.2;
/** Parts other than the picked one are drawn at this fraction of their opacity. */
const DIMMED = 0.55;
/** Seconds for the highlight cue to settle. */
const HIGHLIGHT_TAU_S = 0.08;
/** The colour of a part whose id is not in the atlas data. */
const NEUTRAL = 0xc8b8aa;
/** Atlases whose interior changes with the gestational week. */
const WEEK_ATLASES = new Set(['uterus', 'fetus']);
/**
 * Main-thread milliseconds one frame may spend moving an OPEN organ's parts after the gestational
 * week changed (the same figure, and the same reason, as DISPLACE_BUDGET_MS in OrganSet: a
 * time-lapse changes the week many times a second and the shells of the whole body already take
 * their share of the frame). A cost choice, not an anatomical number.
 */
const DISPLACE_BUDGET_MS = 2.5;

interface DebugWindow {
  __corpusDetailDebug?: boolean;
}

/** One part: the mesh, its state for this frame, and the PartHandle an atlas module sees. */
class PartEntry implements PartHandle {
  readonly baseColor = new THREE.Color();
  readonly material: THREE.ShaderMaterial;
  readonly center = new THREE.Vector3();
  readonly color = new THREE.Color();
  glow = 0;
  opacity = 1;
  visible = true;
  readonly scale = new THREE.Vector3(1, 1, 1);
  readonly pivot = new THREE.Vector3();
  pivotGiven = false;
  readonly offset = new THREE.Vector3();
  /** Smoothed 0..1: 1 while this is the picked part. */
  hl = 0;
  /** Smoothed 0..1: 1 while another part is picked and this one is dimmed. */
  dim = 0;
  /** Whether the mesh is currently set up as glass (no depth write, drawn late). */
  glass = false;
  /** The opacity the part is drawn at before the interior's fade; picking ignores ones below PICK_MIN. */
  shownOpacity = 1;
  /** 1 for a level-1 part; for a child, the smoothed 0..1 fade of its reveal (see reveal.ts). */
  reveal = 1;
  /** The level in the part tree: 1 = no parent, 2 = a child, 3 = a grandchild. */
  level = 1;
  /** The id whose activity this part displays: itself, or its nearest ancestor with drives. */
  activityId: string;
  /** The strongest reveal among this part's children this frame, 0 when it has none or none show. */
  childReveal = 0;
  /**
   * The part's vertices as the worker built them (organ frame, no pregnancy). Copied only when a
   * pregnancy field first touches the part, so a body that is not pregnant allocates nothing and
   * its geometry is never written: the non-pregnant body stays bit-for-bit what it was.
   */
  basePositions: Float32Array | null = null;
  /** Whether the live positions currently differ from `basePositions`. */
  displacedLive = false;

  constructor(
    readonly id: string,
    readonly mesh: THREE.Mesh,
    colour: THREE.ColorRepresentation,
  ) {
    this.activityId = id;
    this.baseColor.set(colour);
    this.color.copy(this.baseColor);
    this.material = mesh.material as THREE.ShaderMaterial;
    this.material.uniforms.uColor.value = this.color;
    const geometry = mesh.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    geometry.boundingBox?.getCenter(this.center);
  }

  /** Back to what the atlas data says; the activity glow is set by the caller. */
  reset(): void {
    this.color.copy(this.baseColor);
    this.glow = 0;
    this.opacity = 1;
    this.visible = true;
    this.scale.set(1, 1, 1);
    this.pivotGiven = false;
    this.offset.set(0, 0, 0);
  }

  setColor(color: THREE.ColorRepresentation): void {
    this.color.set(color);
  }

  setGlow(glow: number): void {
    this.glow = Number.isFinite(glow) ? Math.max(0, Math.min(1, glow)) : 0;
  }

  setOpacity(opacity: number): void {
    this.opacity = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
  }

  setScale(scale: number | V3, pivot?: V3): void {
    if (typeof scale === 'number') this.scale.set(scale, scale, scale);
    else this.scale.set(scale[0], scale[1], scale[2]);
    if (pivot) {
      this.pivot.set(pivot[0], pivot[1], pivot[2]);
      this.pivotGiven = true;
    } else {
      this.pivotGiven = false;
    }
  }

  setOffset(offset: V3): void {
    this.offset.set(offset[0], offset[1], offset[2]);
  }

  /**
   * Scaling a mesh scales about the ORIGIN of its geometry, which for an organ-frame part
   * is the organ's origin, far from the part. To scale about a pivot p, a vertex v goes
   * to p + s(v - p) = s v + (p - s p): scale the mesh by s and move it by (p - s p).
   */
  applyTransform(): void {
    const p = this.pivotGiven ? this.pivot : this.center;
    const s = this.scale;
    this.mesh.scale.copy(s);
    this.mesh.position.set(
      p.x - s.x * p.x + this.offset.x,
      p.y - s.y * p.y + this.offset.y,
      p.z - s.z * p.z + this.offset.z,
    );
  }
}

/** One organ's built interior. */
class Interior {
  readonly group = new THREE.Group();
  readonly parts = new Map<string, PartEntry>();
  readonly partList: PartEntry[] = [];
  readonly meshes: THREE.Mesh[] = [];
  flow: FlowField | null = null;
  readonly spec: OrganDetailSpec | undefined;
  /** 0..1 fade; the interior is detached when it reaches 0 while leaving. */
  fade = 0;
  fadeDirection = 1;
  /** Seconds since this interior was last shown from nothing. */
  time = 0;
  failedOnce = false;
  /** The part tree of this atlas (parents before children); empty for an atlas with no children. */
  tree: RevealTree | null = null;
  /** Parts that have children, with the entries to ask about, in tree order. */
  readonly parents: PartEntry[] = [];
  /** The children (level 2 and 3), parents before children: the order in which poses are inherited. */
  readonly inherit: PartEntry[] = [];
  /** Scratch for the reveal rule, reused every frame. */
  readonly shown = new Set<string>();
  /** The streams as the atlas module gave them (organ frame, no pregnancy), kept so a week change can carry them again. */
  baseFlows: FlowSpec[] = [];
  /** Whether the stream paths currently differ from `baseFlows`. */
  flowsLive = false;
  /** The gestational week the parts and streams are drawn at; -1 before the first application. */
  displacedWeek = -1;
  /** While a week change is being applied over several frames: the week, and how many parts are done. */
  workWeek = -1;
  workCursor = 0;

  constructor(
    readonly organId: OrganId,
    readonly key: string,
    readonly handle: OrganHandle,
  ) {
    this.spec = DETAIL_SPECS[atlasOf(handle.def)];
  }

  dispose(): void {
    for (const p of this.partList) {
      p.mesh.geometry.dispose();
      p.material.dispose();
    }
    this.flow?.dispose();
    this.group.clear();
  }
}

type PartLabel = { id: string; x: number; y: number; visible: boolean };

export class OrganDetail {
  /** See the header. Off unless a developer turns it on. */
  static debugFallback = false;

  readonly root = new THREE.Group();

  private readonly cache = new Map<string, Interior>();
  private current: Interior | null = null;
  private readonly leaving = new Set<Interior>();
  private target: { id: OrganId; key: string } | null = null;
  private highlighted: string | null = null;
  /** The gestational week (whole weeks, 0 when not pregnant) the last `show` was told: the week interiors are drawn at. */
  private week = 0;
  private fieldCache: { week: number; field: PreparedField | null } = { week: -1, field: null };
  /** The handle of the organ whose interior is wanted: its shell is cut with its parts. */
  private targetHandle: OrganHandle | null = null;
  /**
   * The slice plane in force (scene space), or null for the whole organ. The parts and the
   * streams read it every frame; the shell is updated when it changes (see setCut).
   */
  private cutPlane: SlicePlane | null = null;
  private cutEdge = 0;
  private viewport = { height: 900, fov: 40 };
  private readonly warned = new Set<string>();
  /** The part the visitor flew to (`Viewer.focusPart`); a second route to "selected" for the reveal rule. */
  private focused: string | null = null;
  /** The distance the rig frames the open organ at (Viewer passes it each frame); Infinity = unknown, which reveals nothing by proximity. */
  private framingDistance = Infinity;
  /** The camera, in the BODY frame (the same frame `partSphere` reports), for the proximity rule. */
  private readonly cameraBody = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly sphereCentre = new THREE.Vector3();
  /** Smoothed 0..1 strength of the close-look rule (see reveal.ts), read by the Viewer for the vessel overlay. */
  private closeLook = 0;

  // The frame context, one object reused for every call of every module.
  private previousSnap: SimSnapshot | null = null;
  private currentSnap: SimSnapshot | null = null;
  private alpha = 0;
  private activeInterior: Interior | null = null;
  private readonly ctx: {
    organId: string;
    snapshot: SimSnapshot;
    dt: number;
    time: number;
    reducedMotion: boolean;
  } & Pick<DetailContext, 'activity' | 'lerp' | 'part' | 'flow'>;

  // Scratch for anchors() and pick().
  private readonly anchorOut: PartLabel[] = [];
  private readonly scratchV = new THREE.Vector3();

  constructor(private readonly factory: GeometryFactory) {
    this.root.name = 'OrganDetail';
    this.ctx = {
      organId: '',
      // Replaced before every call; a module is only invoked when a snapshot exists.
      snapshot: undefined as unknown as SimSnapshot,
      dt: 0,
      time: 0,
      reducedMotion: false,
      activity: (partId) => {
        const i = this.activeInterior;
        if (!i || !this.currentSnap) return 0;
        return this.currentSnap.anatomy.parts[`${i.organId}.${partId}`] ?? 0;
      },
      lerp: (pick) => {
        const cur = this.currentSnap;
        if (!cur) return 0;
        const prev = this.previousSnap;
        if (!prev) return pick(cur);
        const a = this.alpha;
        const p = pick(prev);
        return p + (pick(cur) - p) * a;
      },
      part: (id) => this.activeInterior?.parts.get(id),
      flow: (id) => this.activeInterior?.flow?.handle(id),
    };
    if (typeof window !== 'undefined' && (window as DebugWindow).__corpusDetailDebug) {
      OrganDetail.debugFallback = true;
    }
  }

  /** The organ whose interior is wanted (selected), whether or not it has been built yet. */
  get organId(): OrganId | null {
    return this.target?.id ?? null;
  }

  /** True once the wanted interior is built and attached (even if it has no parts). */
  get ready(): boolean {
    return this.current !== null && this.current.key === this.target?.key;
  }

  /* ----------------------------------------------------------------- show */

  /** Show the interior of this organ (builds and caches it the first time). */
  show(handle: OrganHandle, gestationWeeks: number): void {
    const atlas = atlasOf(handle.def);
    const week = Math.max(0, Math.round(Number.isFinite(gestationWeeks) ? gestationWeeks : 0));
    // Recorded BEFORE the early return below: for every organ except the uterus and the fetus the
    // cache key does not carry the week, so a week change reaches an open liver only through here,
    // and `step` then moves its parts to the new week within the frame budget.
    this.week = week;
    const key = WEEK_ATLASES.has(atlas) ? `${handle.id}:${week}` : handle.id;
    if (this.target && this.target.key === key) return;
    if (this.target?.id !== handle.id) {
      this.highlighted = null;
      this.focused = null;
    }
    this.target = { id: handle.id, key };
    this.targetHandle = handle;

    // An interior of ANOTHER organ leaves at once; the same organ's previous week stays
    // until its replacement arrives, so the uterus does not blink at every week.
    if (this.current && this.current.organId !== handle.id) this.leave(this.current);

    const cached = this.cache.get(key);
    if (cached) {
      this.activate(cached);
      return;
    }

    const params = { organ: handle.id, gestationWeeks: week };
    void this.factory
      .parts(atlas, params)
      .then((parts) => {
        const interior = this.build(handle, key, atlas, parts);
        this.cache.set(key, interior);
        // Only if this is still what the user is looking at.
        if (this.target?.key === key) this.activate(interior);
        this.dropStale(handle.id, key);
      })
      .catch((error: unknown) => {
        console.error(`[corpus] could not build the interior of "${handle.id}"`, error);
      });
  }

  /** Fade the interior out and detach it. */
  hide(): void {
    this.target = null;
    this.targetHandle = null;
    this.highlighted = null;
    this.focused = null;
    if (this.current) this.leave(this.current);
  }

  private activate(interior: Interior): void {
    if (this.current && this.current !== interior) this.leave(this.current);
    this.leaving.delete(interior);
    if (interior.fade <= 0) interior.time = 0;
    interior.fadeDirection = 1;
    if (interior.group.parent !== this.root) this.root.add(interior.group);
    interior.group.visible = true;
    this.current = interior;
    // A cached interior may have been left at another week (a body switched between pregnant and
    // not while it was closed). It is made right before its first frame, not over several.
    if (interior.displacedWeek !== this.week) this.displaceInterior(interior, this.week, Infinity);
  }

  private leave(interior: Interior): void {
    if (this.current === interior) this.current = null;
    interior.fadeDirection = -1;
    this.leaving.add(interior);
  }

  /** A week-keyed interior whose week has passed is not worth keeping. */
  private dropStale(organId: OrganId, keepKey: string): void {
    for (const [k, i] of this.cache) {
      if (i.organId !== organId || k === keepKey || !k.includes(':')) continue;
      if (i === this.current) continue;
      this.leaving.delete(i);
      this.root.remove(i.group);
      i.dispose();
      this.cache.delete(k);
    }
  }

  /* ---------------------------------------------------------------- build */

  private build(handle: OrganHandle, key: string, atlas: string, geometries: PartGeometry[]): Interior {
    const interior = new Interior(handle.id, key, handle);
    interior.group.name = `interior:${key}`;
    interior.group.visible = false;
    const data = ANATOMY[atlas]?.parts ?? [];

    let list: { id: string; geometry: THREE.BufferGeometry; colour: THREE.ColorRepresentation }[] = [];
    let flows: FlowSpec[] = [];

    if (geometries.length === 0 && this.debugEnabled()) {
      const fallback = this.debugFallbackFor(handle);
      list = fallback.parts;
      flows = fallback.flows;
    } else {
      list = geometries.map((g) => ({
        id: g.id,
        geometry: g.geometry,
        // A part the data does not know still draws, in a neutral colour.
        colour: data.find((d) => d.id === g.id)?.color ?? NEUTRAL,
      }));
      try {
        flows = interior.spec?.flows?.(handle.id) ?? [];
      } catch (error) {
        console.error(`[corpus] flows of "${handle.id}" failed`, error);
      }
    }

    // DEBUG ONLY: OrganSet turns a shell to glass when the atlas DATA lists parts. While the
    // data files are still empty that never happens and the opaque shell hides everything
    // drawn inside it, so with the debug hook on the shell is made glass here, exactly as
    // OrganSet does for an organ with parts. Without the hook this is never touched.
    if (this.debugEnabled() && list.length > 0) {
      const solid = handle.solid.material as THREE.ShaderMaterial;
      solid.depthWrite = false;
      solid.uniforms.uCore.value = 0.12;
    }

    for (const p of list) {
      const material = createPartMaterial({ color: p.colour });
      const mesh = new THREE.Mesh(p.geometry, material);
      mesh.renderOrder = PART_RENDER_ORDER;
      mesh.userData.partId = p.id;
      // Parts are moved and scaled per frame, and a stale bounding sphere would cull one
      // at the edge of the screen. There are few of them; culling is not worth the trap.
      mesh.frustumCulled = false;
      const entry = new PartEntry(p.id, mesh, p.colour);
      interior.parts.set(p.id, entry);
      interior.partList.push(entry);
      interior.meshes.push(mesh);
      interior.group.add(mesh);
    }

    // THE PART TREE. Levels, the id each part takes its activity from, and which parts have
    // children (those are the ones the proximity rule measures the camera against).
    const tree = buildRevealTree(data.map((d) => ({ id: d.id, parent: d.parent ?? null })));
    interior.tree = tree;
    for (const entry of interior.partList) {
      entry.level = tree.depth.get(entry.id) ?? 1;
      entry.reveal = entry.level > 1 ? 0 : 1;
      let source = entry.id;
      for (const up of [entry.id, ...(tree.ancestors.get(entry.id) ?? [])]) {
        source = up;
        if ((data.find((d) => d.id === up)?.drives.length ?? 0) > 0) break;
      }
      entry.activityId = source;
    }
    for (const node of tree.order) {
      const entry = interior.parts.get(node.id);
      if (!entry) continue;
      if ((tree.children.get(node.id)?.length ?? 0) > 0) interior.parents.push(entry);
      if (entry.level > 1) interior.inherit.push(entry);
    }

    interior.baseFlows = flows;
    if (flows.length > 0) {
      const field = new FlowField(flows);
      field.object.renderOrder = FLOW_RENDER_ORDER;
      field.setViewport(this.viewport.height, this.viewport.fov);
      interior.flow = field;
      interior.group.add(field.object);
    }
    // A new interior is drawn at the current week from its first frame, never undisplaced.
    this.displaceInterior(interior, this.week, Infinity);
    return interior;
  }

  /** The prepared pregnancy field of a week (cached: every part and stream of one week shares it), or null. */
  private fieldFor(week: number): PreparedField | null {
    if (this.fieldCache.week !== week) this.fieldCache = { week, field: fieldForBody('female', week) };
    return this.fieldCache.field;
  }

  /**
   * CARRY AN OPENED ORGAN'S INTERIOR WITH ITS SHELL. In a pregnant body OrganSet moves every soft
   * organ's shell aside for the uterus with one fold-free field; the interior's parts are built in
   * the organ's own frame by a worker that knows nothing of it, so at 40 weeks a liver's interior
   * was drawn where the undisplaced liver had been, floating away from its own shell. This applies
   * the SAME field, by the same exported function (`displaceOrganVertices`), to every part's vertices
   * and every stream's control points: base + field(world point), evaluated at the organ's resting
   * world place, which is where the shell evaluates it.
   *
   * It works through the parts one at a time and stops when `budgetMs` of this frame is spent, so a
   * time-lapse's many week changes cannot stall a frame; the rest follows on the next frames (for a
   * part or two the organ is a week behind, which a moving field hides). With no field (not
   * pregnant, or under the week the push begins) a part that was never moved is not touched at all,
   * and one that was is put back from its base copy. Returns true when the week is fully applied.
   */
  private displaceInterior(interior: Interior, week: number, budgetMs: number): boolean {
    if (interior.displacedWeek === week) return true;
    // The uterus and the fetus are what makes the push, and the skeleton is rigid: none of them is
    // moved, so there is nothing to copy or rewrite for them (the uterus is redrawn per week instead).
    if (!isDisplacedOrgan(interior.handle.def.id, interior.handle.def.layer)) {
      interior.displacedWeek = week;
      return true;
    }
    if (interior.workWeek !== week) {
      interior.workWeek = week;
      interior.workCursor = 0;
    }
    const field = this.fieldFor(week);
    const started = performance.now();
    const list = interior.partList;
    while (interior.workCursor < list.length) {
      this.displacePart(interior, list[interior.workCursor], field);
      interior.workCursor++;
      if (performance.now() - started >= budgetMs && interior.workCursor < list.length) return false;
    }
    this.displaceFlows(interior, field);
    interior.displacedWeek = week;
    interior.workWeek = -1;
    return true;
  }

  private displacePart(interior: Interior, entry: PartEntry, field: PreparedField | null): void {
    const geometry = entry.mesh.geometry;
    const position = geometry.getAttribute('position') as THREE.BufferAttribute;
    const live = position.array as Float32Array;
    if (!entry.basePositions) {
      if (!field) return;
      entry.basePositions = Float32Array.from(live);
    }
    if (!field && !entry.displacedLive) return;
    const o = interior.handle.basePosition;
    const moved = displaceOrganVertices(field, interior.handle.def, [o.x, o.y, o.z], entry.basePositions, live);
    // Nothing moved and nothing was moved before (the field's reach misses this part): the
    // geometry is what it was, so there are no normals or bounds to refresh.
    if (moved === 0 && !entry.displacedLive) return;
    entry.displacedLive = moved > 0;
    position.needsUpdate = true;
    if (geometry.index) geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    // The pivot of the part's own scale and the label anchor read this centre.
    geometry.boundingBox?.getCenter(entry.center);
  }

  private displaceFlows(interior: Interior, field: PreparedField | null): void {
    const flow = interior.flow;
    if (!flow) return;
    if (!field) {
      if (!interior.flowsLive) return;
      flow.retarget(interior.baseFlows);
      interior.flowsLive = false;
      return;
    }
    const o = interior.handle.basePosition;
    const origin: V3 = [o.x, o.y, o.z];
    let any = false;
    const specs = interior.baseFlows.map((spec) => {
      const base = new Float32Array(spec.path.length * 3);
      spec.path.forEach((q, i) => base.set(q, i * 3));
      const live = new Float32Array(base.length);
      if (displaceOrganVertices(field, interior.handle.def, origin, base, live) > 0) any = true;
      const path: V3[] = spec.path.map((_, i) => [live[i * 3], live[i * 3 + 1], live[i * 3 + 2]]);
      return { ...spec, path };
    });
    if (!any && !interior.flowsLive) return;
    flow.retarget(specs);
    interior.flowsLive = any;
  }

  private debugEnabled(): boolean {
    if (OrganDetail.debugFallback) return true;
    return typeof window !== 'undefined' && (window as DebugWindow).__corpusDetailDebug === true;
  }

  /** Three spheres and one looping stream inside the organ's bounding sphere. */
  private debugFallbackFor(handle: OrganHandle): {
    parts: { id: string; geometry: THREE.BufferGeometry; colour: THREE.ColorRepresentation }[];
    flows: FlowSpec[];
  } {
    const sphere = handle.geometry.boundingSphere ?? new THREE.Sphere(new THREE.Vector3(), 0.05);
    const c = sphere.center;
    const r = Math.max(0.01, sphere.radius);
    const make = (dx: number, dy: number, dz: number): THREE.BufferGeometry => {
      const g = new THREE.SphereGeometry(r * 0.26, 24, 16);
      g.translate(c.x + dx * r, c.y + dy * r, c.z + dz * r);
      return g;
    };
    const ring: V3[] = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      ring.push([c.x + Math.cos(a) * r * 0.55, c.y + Math.sin(a) * r * 0.55, c.z]);
    }
    return {
      parts: [
        { id: 'debug_a', geometry: make(-0.4, 0.25, 0), colour: 0x3a78c8 },
        { id: 'debug_b', geometry: make(0.4, 0.25, 0), colour: 0x3fae5a },
        { id: 'debug_c', geometry: make(0, -0.4, 0), colour: 0xd8a02a },
      ],
      flows: [{ id: 'debug_stream', path: ring, count: 120, size: r * 0.05, color: 0xc8323a, speed: r * 1.5, spread: r * 0.05, closed: true }],
    };
  }

  /* --------------------------------------------------------------- update */

  /** Per frame. Applies defaults, then the atlas module's animate(). */
  update(
    dtSeconds: number,
    current: SimSnapshot | null,
    previous: SimSnapshot | null,
    alpha: number,
    reducedMotion: boolean,
  ): void {
    const dt = Math.max(0, Math.min(0.1, Number.isFinite(dtSeconds) ? dtSeconds : 0));
    this.currentSnap = current;
    this.previousSnap = previous;
    this.alpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 0;

    if (this.current) this.step(this.current, dt, reducedMotion, true);
    if (this.leaving.size > 0) {
      for (const i of this.leaving) {
        this.step(i, dt, reducedMotion, false);
        if (i.fade <= 0) {
          this.leaving.delete(i);
          this.root.remove(i.group);
          i.group.visible = false;
        }
      }
    }
  }

  private step(interior: Interior, dt: number, reducedMotion: boolean, animate: boolean): void {
    // FADE.
    if (interior.fadeDirection > 0) interior.fade = Math.min(1, interior.fade + dt / FADE_IN_S);
    else interior.fade = Math.max(0, interior.fade - dt / FADE_OUT_S);
    const fade = interior.fade * interior.fade * (3 - 2 * interior.fade);
    interior.time += dt;

    // A week change reaches an open organ here: the parts follow the shell to the new week.
    if (interior.displacedWeek !== this.week) this.displaceInterior(interior, this.week, DISPLACE_BUDGET_MS);

    // FOLLOW THE SHELL: the organ's live transform, pulse and pose included.
    const abs = interior.handle.absorption;
    interior.group.position.copy(abs.position);
    interior.group.quaternion.copy(abs.quaternion);
    interior.group.scale.copy(abs.scale);

    // DEFAULTS.
    const parts = this.currentSnap?.anatomy.parts;
    for (const p of interior.partList) {
      p.reset();
      p.glow = parts ? (parts[`${interior.organId}.${p.activityId}`] ?? 0) : 0;
    }
    interior.flow?.resetDefaults();
    if (animate) this.updateReveal(interior, dt, reducedMotion);

    // THE ATLAS MODULE.
    const snap = this.currentSnap;
    const animateFn = interior.spec?.animate;
    if (animate && animateFn && snap && !interior.failedOnce) {
      const ctx = this.ctx;
      this.activeInterior = interior;
      ctx.organId = interior.organId;
      ctx.snapshot = snap;
      ctx.dt = dt;
      ctx.time = interior.time;
      ctx.reducedMotion = reducedMotion;
      try {
        animateFn(ctx);
      } catch (error) {
        interior.failedOnce = true;
        if (!this.warned.has(interior.organId)) {
          this.warned.add(interior.organId);
          console.error(`[corpus] the detail module of "${interior.organId}" threw and is disabled`, error);
        }
      }
      this.activeInterior = null;
    }

    // A CHILD RIDES ITS PARENT unless the module posed it itself. Parents come before children,
    // so a grandchild reads a parent whose own pose is already final.
    for (const child of interior.inherit) {
      const own = child.scale.x === 1 && child.scale.y === 1 && child.scale.z === 1 && !child.pivotGiven;
      const parent = interior.parts.get(interior.tree?.ancestors.get(child.id)?.[0] ?? '');
      if (!own || !parent) continue;
      child.scale.copy(parent.scale);
      child.pivot.copy(parent.pivotGiven ? parent.pivot : parent.center);
      child.pivotGiven = true;
      child.offset.add(parent.offset);
    }

    // APPLY to the materials and meshes.
    // The selection the close-up rule looks at: a tap or list pick, else the part flown to.
    const pick = this.highlighted ?? this.focused;
    const blend = 1 - Math.exp(-dt / HIGHLIGHT_TAU_S);
    // CLOSE LOOK (reveal.ts): the part under study has finer structures, or is one. It eases in
    // and out (instantly under reduced motion) and only for the interior being shown.
    const closeTarget = animate && isCloseLook(interior.tree, pick) ? 1 : 0;
    if (animate) {
      this.closeLook = reducedMotion
        ? closeTarget
        : this.closeLook + (closeTarget - this.closeLook) * (1 - Math.exp(-dt / FOCUS_EASE_S));
    }
    const close = this.closeLook;
    const ancestorsOfPick = pick !== null ? (interior.tree?.ancestors.get(pick) ?? []) : [];
    for (const p of interior.partList) {
      // A child that is not on show is not drawn at all; one fading in or out is scaled by an
      // eased reveal, and the part that holds children shows through them (see reveal.ts).
      const revealEase = p.reveal * p.reveal * (3 - 2 * p.reveal);
      const hlTarget = pick !== null && p.id === pick ? 1 : 0;
      // The family of the picked part is never dimmed: its children (and a picked child's
      // siblings) are what the visitor came to see, and are the very things revealed for it.
      const family = pick !== null && p.level > 1 && !!interior.tree && selectionReveals(interior.tree, p.id, pick);
      // An ancestor of the picked part is its context (the ventricle round a papillary muscle)
      // and keeps the gentle dimming; anything else unrelated goes faint in a close look.
      const dimTarget = pick !== null && p.id !== pick && !family ? 1 : 0;
      // The ancestors (the chamber wall round a valve) are context but, seen from 0.1 m, are the
      // wall of pink in front of the cusps, so they go fainter too, just not as faint as the rest.
      const floor = ancestorsOfPick.includes(p.id) ? FOCUS_ANCESTOR_OPACITY : FOCUS_FAINT_OPACITY;
      const dimMul = (1 - (1 - DIMMED) * p.dim) * (1 - (1 - floor / DIMMED) * close * p.dim);
      p.hl += (hlTarget - p.hl) * blend;
      p.dim += (dimTarget - p.dim) * blend;
      const u = p.material.uniforms;
      u.uGlow.value = p.glow;
      u.uHighlight.value = p.hl;
      // The picked part is never glass: picking a lobe from the list should show the lobe.
      const drop = p.id === pick ? PARENT_GLASS_DROP + (FOCUS_PARENT_GLASS_DROP - PARENT_GLASS_DROP) * close : PARENT_GLASS_DROP;
      const own = (p.opacity + (1 - p.opacity) * p.hl) * (1 - drop * p.childReveal);
      // A dimmed part is glass too: a faint part that still wrote depth would hide what is behind.
      const glass = own * dimMul < GLASS_BELOW;
      if (glass !== p.glass) {
        p.glass = glass;
        p.material.depthWrite = !glass;
        p.mesh.renderOrder = glass ? GLASS_RENDER_ORDER : PART_RENDER_ORDER;
      }
      u.uGlass.value = glass ? 1 : 0;
      const opacity = own * fade * revealEase * dimMul;
      p.shownOpacity = own * dimMul * revealEase;
      u.uOpacity.value = opacity;
      p.mesh.visible = p.visible && opacity > 0.003;
      p.applyTransform();
    }

    // THE CUT. Only the interior being shown is steered by the slice; one fading out keeps
    // the cut it had so it does not pop whole again while it leaves.
    if (animate) {
      const plane = this.cutPlane;
      for (const p of interior.partList) setCut(p.material.userData.cut as CutUniforms, plane, this.cutEdge);
      if (interior.flow) setCut(interior.flow.cut, plane);
    }

    if (interior.flow) {
      // Streams recede in a close look so the part and its children are not drawn over by blood.
      const streams = fade * (1 - (1 - FOCUS_STREAM_FRACTION) * close);
      interior.flow.setFade(streams);
      interior.flow.object.visible = streams > 0.003;
      interior.flow.update(reducedMotion ? 0 : dt);
    }
  }

  /**
   * Step every child's fade towards what the reveal rule wants, and record on each parent how
   * strongly its children show. Called with the interior being shown only; one fading out keeps
   * the reveal it had.
   */
  private updateReveal(interior: Interior, dt: number, reducedMotion: boolean): void {
    const tree = interior.tree;
    if (!tree) return;
    let any = false;
    for (const p of interior.partList) {
      p.childReveal = 0;
      if (p.level > 1) any = true;
    }
    if (!any) return;
    const selected = this.highlighted ?? this.focused;
    const cam = this.cameraBody;
    // Route (b) also needs the camera zoomed in past where this organ was framed on open (see
    // REVEAL_ZOOM_FRACTION): measured to the organ's centre, whatever the organ's size.
    const zoomed = zoomedIn(interior.handle.centroid.distanceTo(cam), this.framingDistance);
    const near = (parentId: string, childLevel: number): boolean => {
      const parent = interior.parts.get(parentId);
      if (!parent || !zoomed || !Number.isFinite(cam.x)) return false;
      // The part's size and place as DRAWN AT REST: a valve shrinks by two thirds as it opens, and
      // a reach that followed that would flicker its cusps in and out with every beat.
      const radius = this.sphereOf(interior, parent, this.sphereCentre, false);
      if (!(radius >= 0)) return false;
      return this.sphereCentre.distanceTo(cam) < revealReach(childLevel, radius, interior.handle.boundingRadius);
    };
    revealedSet(tree, selected, near, interior.shown);
    for (const p of interior.partList) {
      if (p.level < 2) continue;
      p.reveal = stepReveal(p.reveal, interior.shown.has(p.id) ? 1 : 0, dt, reducedMotion);
      const parent = interior.parts.get(tree.ancestors.get(p.id)?.[0] ?? '');
      if (parent && p.reveal > parent.childReveal) parent.childReveal = p.reveal;
    }
  }

  /**
   * Tell the detail layer where the camera is, in the BODY frame (the frame partSphere reports:
   * the renderer's mirror already undone). The proximity half of the reveal rule reads it.
   */
  setCamera(bodyX: number, bodyY: number, bodyZ: number, framingDistance = Infinity): void {
    this.cameraBody.set(bodyX, bodyY, bodyZ);
    this.framingDistance = framingDistance;
  }

  /** The part the visitor flew to (null when none): a second way, beside the picked part, to select. */
  setFocusedPart(partId: string | null): void {
    this.focused = partId;
  }

  /**
   * For probes and tests: the ids of the open organ's parts that are on show enough to be
   * picked, and every child's reveal amount (0..1) by id.
   */
  revealState(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const p of this.current?.partList ?? []) if (p.level > 1) out[p.id] = Number(p.reveal.toFixed(3));
    return out;
  }

  setViewport(heightPx: number, fovDegrees: number): void {
    this.viewport.height = heightPx;
    this.viewport.fov = fovDegrees;
    for (const i of this.cache.values()) i.flow?.setViewport(heightPx, fovDegrees);
  }

  /* ----------------------------------------------------------------- slice */

  /**
   * Cut the selected organ with a plane, or restore it whole with null. The parts and the
   * streams follow the plane on their next frame; the organ's own shell (all four of its
   * materials: the absorption wall, the rim, the bucket-3 solid and the fluid of a stomach
   * or bladder) is cut here and now, because it belongs to OrganSet and is not stepped by
   * this class. The shell materials are spliced for the cut the first time a slice is
   * asked for (a one-off recompile; every shell of one kind shares a program) and are
   * switched off, not unspliced, when the slice ends. Nothing else in the body is touched.
   * The plane object is copied, so the caller may reuse its own.
   */
  setCut(plane: SlicePlane | null, edge = 0): void {
    this.cutEdge = edge;
    if (plane) {
      const own = this.cutPlane ?? { nx: 0, ny: 0, nz: 0, w: 0 };
      own.nx = plane.nx;
      own.ny = plane.ny;
      own.nz = plane.nz;
      own.w = plane.w;
      this.cutPlane = own;
    } else {
      this.cutPlane = null;
    }
    const h = this.targetHandle;
    if (!h) return;
    const mats = [h.absorption.material, h.rim.material, h.solid.material, h.fluid?.material];
    for (const m of mats) {
      if (!m) continue;
      const material = m as THREE.ShaderMaterial;
      if (!this.cutPlane && !material.userData.cut) continue;
      setCut(patchForCut(material), this.cutPlane, edge);
    }
  }

  /** The slice plane in force, or null. Picking uses it to ignore what was cut away. */
  get cut(): SlicePlane | null {
    return this.cutPlane;
  }

  /**
   * The bounding sphere of one part of the open organ, in the BODY frame (+x = the
   * patient's right): centre into `out`, radius returned, or -1 when there is no such part.
   * It goes through the part's own pose and the shell's live transform, as the labels do.
   */
  partSphere(partId: string, out: THREE.Vector3): number {
    const interior = this.current;
    const p = interior?.parts.get(partId);
    if (!interior || !p) return -1;
    return this.sphereOf(interior, p, out);
  }

  /** 0..1: how strongly the close-look rule (reveal.ts) holds right now; 0 with nothing open. */
  get closeLookAmount(): number {
    return this.current ? this.closeLook : 0;
  }

  /**
   * The bounding sphere of a part TOGETHER WITH everything beneath it (its revealed children and
   * theirs), in the BODY frame: the framing of `Viewer.focusPart`. A valve alone is a few
   * millimetres across, so framing only it put the camera where its cusps and chords, which
   * reach past that sphere, were cut off. Returns the radius, -1 for an unknown part.
   */
  familySphere(partId: string, out: THREE.Vector3): number {
    const interior = this.current;
    const p = interior?.parts.get(partId);
    if (!interior || !p) return -1;
    let r = this.sphereOf(interior, p, out);
    if (!(r >= 0)) return -1;
    const stack = [...(interior.tree?.children.get(partId) ?? [])];
    const c = new THREE.Vector3();
    while (stack.length) {
      const id = stack.pop() as string;
      const child = interior.parts.get(id);
      if (!child) continue;
      stack.push(...(interior.tree?.children.get(id) ?? []));
      const cr = this.sphereOf(interior, child, c);
      if (!(cr >= 0)) continue;
      // The smallest sphere holding both: centre moved along the line between them.
      const d = out.distanceTo(c);
      if (d + cr <= r) continue;
      if (d + r <= cr) {
        out.copy(c);
        r = cr;
        continue;
      }
      const nr = (d + r + cr) / 2;
      out.lerp(c, (nr - r) / d);
      r = nr;
    }
    return r;
  }

  private sphereOf(interior: Interior, p: PartEntry, out: THREE.Vector3, posed = true): number {
    const geometry = p.mesh.geometry;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    const sphere = geometry.boundingSphere;
    if (!sphere) return -1;
    interior.group.updateMatrix();
    if (!posed) {
      // As built: only the shell's own transform (its pulse and pose), not the part's.
      out.copy(sphere.center).applyMatrix4(interior.group.matrix);
      return sphere.radius * interior.group.scale.x;
    }
    p.mesh.updateMatrix();
    out.copy(sphere.center).applyMatrix4(p.mesh.matrix).applyMatrix4(interior.group.matrix);
    return sphere.radius * Math.max(p.mesh.scale.x, p.mesh.scale.y, p.mesh.scale.z) * interior.group.scale.x;
  }

  /* ----------------------------------------------------------- interaction */

  /** Nearest part under a ray already set on the raycaster, or null. */
  pick(raycaster: THREE.Raycaster, outPoint?: THREE.Vector3): string | null {
    const interior = this.current;
    if (!interior || interior.fade < 0.3) return null;
    // Raycaster does not look at `visible`, so a part an atlas module has hidden would
    // still be hit. A tap is rare; filtering here costs nothing that matters.
    // A child still fading in (or out) is not yet there to be tapped: only revealed ones count.
    const targets = interior.meshes.filter(
      (m) => m.visible && (interior.parts.get(m.userData.partId as string)?.reveal ?? 1) >= REVEAL_PICKABLE &&
        (interior.parts.get(m.userData.partId as string)?.shownOpacity ?? 1) >= PICK_MIN_OPACITY,
    );
    if (targets.length === 0) return null;
    const allHits = raycaster.intersectObjects(targets, false);
    // WHAT THE SLICE REMOVED CANNOT BE TAPPED. The raycaster knows nothing of the shader's
    // discard, so a hit inside the removed half would pick a part the eye cannot see and
    // the tap would not go through to what is visible behind it. Drop those hits; the
    // back wall of a cut solid part lies in the kept half and is still found.
    const plane = this.cutPlane;
    const hits = plane
      ? allHits.filter((h) => sliceKeeps(plane, h.point.x, h.point.y, h.point.z))
      : allHits;
    if (hits.length === 0) return null;
    // A tap goes to what the user SEES as a thing: the nearest solid part under the finger,
    // through any glass in front of it. Only where there is nothing but glass does the tap
    // pick the glass, so the cortex is still pickable everywhere a nucleus is not behind it.
    for (const hit of hits) {
      const id = hit.object.userData.partId as string | undefined;
      if (id && interior.parts.get(id)?.glass === false) {
        outPoint?.copy(hit.point);
        return id;
      }
    }
    outPoint?.copy(hits[0].point);
    return (hits[0].object.userData.partId as string | undefined) ?? null;
  }

  /** Mark one part as picked (white rim), others dimmed slightly; null clears. */
  highlight(partId: string | null): void {
    this.highlighted = partId;
    // Clearing the pick also clears a flight target, so a part the visitor has deselected stops
    // holding its children open.
    if (partId === null) this.focused = null;
  }

  /** Screen anchors of the visible parts, for labels. Reuses its output array. */
  anchors(camera: THREE.Camera, widthPx: number, heightPx: number, mirrorX: number): PartLabel[] {
    const out = this.anchorOut;
    const interior = this.current;
    if (!interior || interior.fade < 0.3) {
      out.length = 0;
      return out;
    }
    interior.group.updateMatrix();
    let n = 0;
    for (const p of interior.partList) {
      if (!p.mesh.visible || p.reveal < REVEAL_PICKABLE) continue;
      // Body frame: the part's centre through its own pose and the organ's live
      // transform, then the renderer's mirror, then the camera. Done by hand rather than
      // from matrixWorld because that is only refreshed at render time, a frame late.
      p.mesh.updateMatrix();
      const v = this.scratchV.copy(p.center).applyMatrix4(p.mesh.matrix).applyMatrix4(interior.group.matrix);
      v.x *= mirrorX;
      v.project(camera);
      const x = (v.x * 0.5 + 0.5) * widthPx;
      const y = (-v.y * 0.5 + 0.5) * heightPx;
      let slot = out[n];
      if (!slot) {
        slot = { id: '', x: 0, y: 0, visible: false };
        out[n] = slot;
      }
      slot.id = p.id;
      slot.x = x;
      slot.y = y;
      slot.visible = v.z < 1 && x > 0 && x < widthPx && y > 0 && y < heightPx;
      n++;
    }
    out.length = n;
    return out;
  }

  dispose(): void {
    for (const i of this.cache.values()) i.dispose();
    this.cache.clear();
    this.leaving.clear();
    this.current = null;
    this.target = null;
    this.root.clear();
  }
}
