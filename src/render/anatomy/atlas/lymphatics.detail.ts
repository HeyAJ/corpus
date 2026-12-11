import type { FlowSpec, OrganDetailSpec } from '../detail/types';
import { lymphFlowPaths, type LymphFlowPath } from '../shells/lymphatics';
import { NODE_AT, NODE_FLOW } from './lymphatics.parts';

/**
 * ANIMATION OF THE LYMPHATIC SYSTEM, while the organ is open.
 *
 * WHAT THE ENGINE HAS. It has no lymph state: no lymph flow, no node size, no lymphocyte count. It has two signals this organ can honestly follow, each through the one path every
 * other organ's drive takes (src/sim/derive/anatomy.ts, from the atlas file's `drives`):
 *
 *  - IMMUNE ACTIVATION (`immune`, the infection model's own number, zero at rest). The node groups, and the magnified node's follicles and germinal centres most of all, glow with it
 *    (the default detail glows every part with its activity). GH14: lymph nodes are where lymphocytes meet antigen and, in an infection, the draining nodes enlarge and become more active.
 *  - EXERTION. GH14: lymph is moved by the squeezing of the vessels by the muscles round them and by the movement of the body, with valves that let it go one way, so flow rises with
 *    exercise. The trunks, ducts and collecting vessels glow with it and their droplets move faster.
 *
 * WHAT IS A DISPLAY CHOICE. Every rate, count and size below. The droplets travel in the right direction along the right vessels (collecting vessels and trunks up the body, the thoracic
 * duct up from the cisterna chyli to the left venous angle, the right lymphatic duct to the right one) at a SPEED that is a display pace, not a lymph flow in any unit; their
 * number is by path length and means nothing. Nothing is drawn to say how fast a body's lymph really moves, because the model has no such number. The magnified node's droplets
 * go in by the afferent vessels, round the subcapsular sinus, through the cortex and medulla and out at the hilum, at a display pace that follows the node's immune glow.
 *
 * REDUCED MOTION freezes every droplet (rate 0); the colours and glows stay live.
 *
 * GLASS. The magnified node's layers are panes, so that what lies inside them can be seen; the opacities are display choices.
 */

/** Droplets per metre of path. A display choice. */
const PER_METRE = 90;
/** Smallest droplet count a path gets. A display choice. */
const MIN_COUNT = 3;
/** Droplet diameter, metres. A display choice. */
const DROP_SIZE = 0.0018;
/** Display speed at rate 1, metres per second of scene. A display choice, not a lymph velocity. */
const SPEED = 0.03;
/** The rate a resting body's droplets move at, and how much of the duct's activity above rest adds to it. Display choices. */
const REST_RATE = 0.45;
const RATE_GAIN = 2.6;
/** A pale straw lymph colour (hex). A display choice. */
const LYMPH_COLOUR = 0xf4efb4;

const length = (p: LymphFlowPath): number => {
  let l = 0;
  for (let i = 1; i < p.points.length; i++) {
    l += Math.hypot(p.points[i][0] - p.points[i - 1][0], p.points[i][1] - p.points[i - 1][1], p.points[i][2] - p.points[i - 1][2]);
  }
  return l;
};

/** Opacities of the magnified node's panes, so that what lies inside them can be seen. Display choices. */
const PANES: Record<string, number> = {
  lymph_node: 0.2,
  capsule: 0.28,
  subcapsular_sinus: 0.2,
  cortex: 0.22,
  paracortex: 0.3,
  medulla: 0.3,
  hilum: 0.7,
};

const NODE_FLOWS = NODE_FLOW.map((_, i) => `node_flow_${i}`);

/** The ids of the vessel flows, built once: the path list is not cheap and animate runs every frame. */
let vesselFlowIds: string[] | null = null;
const vesselFlows = (): string[] => (vesselFlowIds ??= lymphFlowPaths().map((p) => `flow_${p.id}`));

export const detail: OrganDetailSpec = {
  flows: () => {
    const specs: FlowSpec[] = lymphFlowPaths().map((p) => ({
      id: `flow_${p.id}`,
      path: p.points,
      count: Math.max(MIN_COUNT, Math.round(length(p) * PER_METRE)),
      size: DROP_SIZE,
      color: LYMPH_COLOUR,
      speed: SPEED,
      spread: 0.0003,
    }));
    NODE_FLOW.forEach((path, i) =>
      specs.push({
        id: NODE_FLOWS[i],
        path: path.map((q): [number, number, number] => [q[0] + NODE_AT[0], q[1] + NODE_AT[1], q[2] + NODE_AT[2]]),
        count: 16,
        size: 0.0006,
        color: LYMPH_COLOUR,
        speed: 0.006,
        spread: 0.0004,
      }),
    );
    return specs;
  },

  animate: (ctx) => {
    for (const [id, opacity] of Object.entries(PANES)) ctx.part(id)?.setOpacity(opacity);

    // The droplets in the vessels follow the duct's own activity (exertion above rest), so a resting body is slow and a body at effort is quicker.
    const duct = ctx.activity('thoracic_duct');
    const vesselRate = ctx.reducedMotion ? 0 : REST_RATE + RATE_GAIN * Math.max(0, duct - 0.2);
    for (const id of vesselFlows()) ctx.flow(id)?.setRate(vesselRate);

    // The magnified node's droplets follow the node's own glow (the immune drive): quiet at rest, brisk in an infection.
    const node = ctx.activity('lymph_node');
    const nodeRate = ctx.reducedMotion ? 0 : REST_RATE + RATE_GAIN * Math.max(0, node - 0.15);
    for (const id of NODE_FLOWS) ctx.flow(id)?.setRate(nodeRate);
  },
};
