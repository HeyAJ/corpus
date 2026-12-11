# tests/qa — the measurement toolkit

These are the tools an agent uses to check that a change to CORPUS did what it meant to, without
guessing from a diff. They were scratch scripts in a container that was thrown away, and every one
of the audit rounds in `CLAUDE.md` leaned on them, so they now live in the repository.

They measure the app **as it is**. None of them edits application code; the browser tools drive the
running dev server through the same store actions and intents the interface uses, and the geometry
tool imports the same shell builders the renderer does. Nothing here runs in CI or under vitest, and
nothing here should be run across the whole suite: they are probes, one process at a time.

| file | what it is | needs |
|---|---|---|
| `shot.cjs` | screenshots of named interface states, plus two layout checks | the dev server, `window.__corpus` |
| `metrics.cjs` | font size, contrast and touch-area numbers for every state | the dev server |
| `reveal.cjs` | does every organ show its finer structures when it should | the dev server |
| `geometry.ts` | organ-against-organ penetration and organ-against-glass margin | nothing (no browser) |
| `common.cjs` | the shared plumbing (slot lock, browser, boot, state tokens) | |

The `.cjs` files are outside ESLint on purpose (`.eslintrc.cjs` ignores `*.cjs`) and run under plain
`node`, so they keep working when the TypeScript project is broken, which is when a screenshot is
most wanted. `geometry.ts` is type-checked by `npm run typecheck` and linted like any source file.

## Rules for running them

- **The dev server must already be running** at `http://localhost:5173/` (override with
  `CORPUS_URL`). The tools never start one: several Vite servers at once corrupt `node_modules/.vite`
  (see CLAUDE.md). A **production build has no `window.__corpus`**, so the store-driven states cannot
  work against one; the boot says so rather than photographing the wrong thing.
- **At most two browsers at a time, across all processes.** `common.cjs` takes one of two
  directory locks under the system temp directory (`corpus-qa-slot-0`, `-1`), waits for a free one,
  and removes a lock whose owner process has died. The machine is memory-constrained and a third
  software-GL Chromium has taken everyone's work down.
- **The Vite HMR socket is stubbed** in every page, so another agent saving a file cannot reload the
  page in the middle of a capture.
- Chromium runs with software WebGL (`--use-gl=angle --use-angle=swiftshader
  --enable-unsafe-swiftshader --ignore-gpu-blocklist`). Frames are slow; every wait is generous.
  Retry a timing failure once before believing it.

## shot.cjs — screenshots and layout checks

```
node tests/qa/shot.cjs <phone|desktop|WxH> <state[,state...]> <outDir>
```

`phone` is 390×844 at device scale 2; `desktop` is 1440×900 at 1. Touch emulation applies at widths
of 720 and under; `TOUCH=1|0` overrides. Output is `<outDir>/<p_|d_><state>.png`.

Environment: `CORPUS_URL`, `TOUCH`, `DSF`, `FRESH=1` (do not pre-accept the welcome dialog and the
first-visit hint; needed for the `welcome` state), `STORAGE=<json file>` (more localStorage entries),
`PRE=<abs .cjs>` (`async (page) => {}` once after boot; a layer switched on here is switched OFF again by the reset before the first state, so name the layer in the state instead: `f40+muscles+vessels`), `EACH=<abs .cjs>` (`async (page, name) =>
{}` before each shot), `ORBIT="dx,dy"` (drag the canvas once before the first shot).

**States.** Combine with `+`, for example `organ_heart+panel_anatomy`. Before every state the
interface is put back to the plain stage (no panel, sheet, menu, selection, cut or overlay). The
simulation is NOT reset, so a hurt or changed body stays so; use `reset` to restart it.

| token | meaning |
|---|---|
| `body` | the plain stage |
| `menu`, `drugs`, `food` | the panels menu, the administration sheet, its Food tab |
| `drugpage` | Morphine's page, reached by typing in the sheet's search field and tapping the row |
| `tool_body`, `tool_procedure`, `tool_defib` | the body card, the resuscitation card, and that card with the pads placed and the shock charged. `ToolMode 'defib'` is declared but nothing sets it; the defibrillator is the pad flow in the procedure card |
| `panel_<status\|physiology\|lab\|endocrine\|impact\|environment\|infection\|receptor\|blood\|reproduction\|anatomy>` | opens that panel (only if closed) |
| `organ_<id>` | selects the organ and waits for `viewer.interiorReady`; a layer organ's layer (bones, muscles or lymph, looked up in a table in `common.cjs`) is switched on first. `organ_lymphatics` used to switch on the muscles instead, and photographed a body with no lymph in it |
| `part_<partId>` or `part_<organ>.<part>` | the organ (found from the atlas files if not already open), the part selected and the camera flown to it |
| `overlays` | vessels, nerves and hormones on |
| `fright` | `FRIGHTEN` 0.9, then 4 s |
| `alarm` | `HAEMORRHAGE` 2000 mL at 30× until three conditions fire, then 1× |
| `arrest` | `FORCE_RHYTHM` vfib |
| `female`, `female28`, `f40` | `SET_BODY`, and `SET_PREGNANCY` at 28 or 40 weeks (`f40` waits for the snapshot to reach 39.5 weeks) |
| `bones`, `muscles`, `lymph` | switches that layer on and waits 3.5 s for its lazily built geometry. `lymph` is the Lymph layer (`lymphVisible`); the reset before every state switches it off again, so name it in the state (`lymph+vessels`) |
| `vessels` | the blood-vessel overlay only (`overlays` is vessels, nerves and hormones) |
| `glassoff` | the glass body switched off |
| `reset` | `RESET` the engine |
| `wait<ms>` as `wait_1500` | wait |
| `welcome` | nothing, but meaningful only with `FRESH=1` |

**Output.** One line per state, `STATE <name> -> <file>  covered=N textHit=M`, then a `COVERED` or
`TEXTHIT` detail line for each finding, and finally `no console errors` or `PROBLEMS: …` (console
errors and uncaught page errors, plus any state that failed to be reached).

- **covered** is a visible button, `[role=button]`, input, select or `a[href]` where one of five
  probe points (the centre and the four corners inset 3 px) is handed by `elementFromPoint` to
  something that is neither the control nor its descendant. Four exceptions, each added after a
  false report: a corner outside the control's own rounded corner is not probed; a corner whose hit
  is an *ancestor* of the control (a clipped first or last row of a rounded list) is not counted; a
  control that is scrolled out of its own scroller is clipped, not covered; and a hit under an
  `aria-modal` element, or under a full-viewport backdrop that is not the canvas (the panels menu's
  scrim), is counted apart as `(under modal scrim: N)`.
- **textHit** is two visible text lines, from different elements neither of which contains the
  other, whose boxes overlap by more than 2×2 px. Each box is clipped to its element's overflow,
  because a line-clamped paragraph's hidden lines still have layout boxes.

**Limits.** It cannot see a control that is technically on top but drawn transparent, nor text that
overlaps a drawing on the canvas (the canvas is one element). `elementFromPoint` ignores elements
with `pointer-events: none`, which is right for covering and is why the HUD is never "the thing on
top". Look at an image or two; the counts say where to look, not whether the interface is good.

## metrics.cjs — readability

```
node tests/qa/metrics.cjs <phone|desktop|WxH>        env TOUCH, STATES=a,b,c
```

`STATES` defaults to 27 states: the plain ones, the eleven panels, one organ, then the simulation
states (`fright`, `alarm`, `female`, `female28`, with a `reset` between), which are applied on top
of the plain stage. It prints one line per state, the offenders grouped by CSS class (hash removed),
an `INFO` line and:

```
RESULT size_offenders=N contrast_offenders=N small_taps=N
```

The counts are **instances summed over states**: a pill that fails in 20 states counts 20, and the
group line says in which. Thresholds:

- **size**: rendered font size under 11 px, where rendered means the CSS size times the accumulated
  transform scale of the ancestors (the HUD's `scale(0.86)` matters).
- **contrast**: under 4.5:1, or under 3:1 for text of at least 24 px or at least 18.66 px and bold.
  Text inside a `disabled` or `aria-disabled` control is exempt. The text colour, its opacity chain
  and the background layers are composited (semi-transparent over semi-transparent, down to the first
  opaque layer).
- **tap**: a control's box united with the boxes of its absolutely positioned `::before` and `::after`
  (the way this code base gives a small drawn control a 44 px hit area), under 44 × 44. The union is
  a bounding box, so two disjoint pseudo-elements would be over-credited; none exist now. Disabled
  controls are *not* exempt from the touch check, and inline links in running text are not either.

**What it will not decide**, both reported on the `INFO` line and neither passed nor failed:

- `over_canvas`: the text sits on layers that are partly transparent over the WebGL canvas, whose
  pixels are not read, and it does not pass over every grey from black to white. A sheet that is 90 %
  opaque passes this test and is not listed; a bare label on the 3D scene is.
- `unknown_background`: the background is an image or a gradient, or the colour is in a form the
  parser does not read.

Also ignored: `backdrop-filter`, `text-shadow`, text drawn into the canvas, and SVG text. The text of
an element is judged once per distinct (class, text, size) per state. The numbers move with the
viewport, so always name it: the audit's tables were `phone` and `desktop` over all states.

## reveal.cjs — fine structures

```
node tests/qa/reveal.cjs <male|female|female28>        env ONLY=id,id
```

For every organ in `src/data/organs.json` that the body has (layer organs too, with their layer
switched on): select it, wait for the interior, wait for the camera to settle, and assert that **no
child part is shown** (every reveal under 0.05); then fly to the parent with the **most direct
children** and assert **every descendant** of it reaches 0.9. A failure is retried once with longer
waits. The line per organ is `PASS|FAIL <id> children=N openMax=… focus <parent> (D direct, T in all)
minShown=…`, and the last is `SUMMARY organs N failures M`.

It reads `Viewer.revealState`, a getter the viewer already documents as "for probes", and the
`parent` fields of the atlas JSON on disk. Limits: the parent relations come from the **week-0 base**
atlas file, so for the uterus at 28 weeks only the children that file names are asserted; a part
that exists in the live interior but not in the file is counted as a child with no parent and is not
focused. An organ with no finer structures passes trivially. Proximity reveal (the camera close
to a parent) is not exercised; this probe is about the selection half of the rule and the
"nothing on open" half, which is where the adrenal bug was.

## geometry.ts — overlap and glass margin

```
BODY=<male|female|f12|f28|f40> [ONLY=id,id] [KINDS=default,bones,muscles] [OUT=file.json] [OPEN_AS_B=1] \
  npx vite-node tests/qa/geometry.ts
```

It builds every organ shell as the renderer does (`buildModel` for the organ's recipe at
`organPosition`, the authored rotation applied, the uterus built at the body's gestational week) and
needs no browser. About 7 s per body on this machine.

- **Pregnancy displacement is applied** for bodies at six weeks or more, by the very functions
  `OrganSet.displace` calls (`fieldForBody` and `displaceOrganVertices` in
  `src/render/anatomy/pregnancyDisplacement.ts`: the neck sphere, the organ rotations, every soft
  organ), so `f28` and `f40` measure what a visitor sees. There is no copy of the arithmetic here
  any more; the old copy went stale and measured shells nobody sees.
- **(a)** non-finite vertices per organ.
- **(b) glass margin**: the worst vertex of each organ against the glass outline, in mm, negative
  inside. The outline is built the way `tests/render/body-outline.test.ts` and `BodyOutline.collect`
  build it (default organs only, no fetus, no uterus from week 6), so a muscle must read −1 mm or
  less (`MUSCLE_SKIN_M`).
- **(c) penetration**: for an organ A and an organ B whose shell is **closed**, the deepest A vertex
  inside B. Inside is decided by ray parity along x, y and z with a majority vote; depth is the
  distance to B's nearest triangle, found through a uniform grid. The table lists the 40 deepest
  pairs: A, B, depth in mm, the number of A's vertices inside B out of its total, and the scene y of
  the deepest point. Pairs at 97 % or more of A inside B (the brain in the skull) are listed apart
  as nested by design. `OUT` writes everything, organs and every pair, as JSON.

**Limits, plainly.**

- Only A's *vertices* are tested, so a long triangle can cut through B between two vertices that are
  both outside it. Depth is the deepest of at most 1,500 evenly strided inside vertices, so it is a
  lower bound, not the maximum.
- **Open shells are never used as B**: the bowel, oesophagus, ureters, spinal cord, diaphragm, testes,
  pharynx, ears, rib cage and several muscle organs have open rims, and parity means nothing across a
  hole. The run prints each with its open-edge count. `OPEN_AS_B=1` uses them anyway; the answer is
  then approximate (a ray down an open end is wrong, and the vote only mostly absorbs it). This is
  the only way to see the ileum opening into the caecum, which is an overlap between two open tubes.
- `ONLY` limits which organs are measured as A (and listed in the pair table); every organ is still
  built and still available as B, because the glass is fitted to all of them.
- The renderer's mirror in x is not applied; everything is in the unmirrored body frame.
- The fetus is skipped (it is fitted into the sac at draw time), and the finer atlas parts are not
  shells and are not measured.
- A shell that touches another along a shared surface reads a depth near 0 and is not printed below
  0.1 mm; it is still in the JSON.
