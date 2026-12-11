# CORPUS — working notes

Browser-based real-time human physiology simulator. Vite + TypeScript strict + three.js r170 + React 18 + Zustand + Comlink/SharedArrayBuffer + Vitest. Now tracked in git, but generated data and long probes are easy to clobber — read before you overwrite.

**Read this file instead of exploring the repo.** It exists so you do not have to re-derive the architecture from 68 ADRs and 40 source files. If something here is wrong, fix it here as well as in the code.

---

## The four rules that get work rejected

1. **NEVER INVENT A PHYSIOLOGICAL OR PHARMACOLOGICAL NUMBER.** Every constant carries `{value, unit, source, sourceUrl, confidence, note}` or is `null`. Enforced by `tests/data/provenance.test.ts`. **A `null` with a documented reason, or a corrected comment, always beats a plausible guess.** If a drug's `notes` claim something the data cannot do, fixing the prose is a legitimate and preferred outcome.
2. **Everything reaches the body through the EFFECT BUS** — `addEffect(s.effects, target, value)` in `src/sim/core/effects.ts` — never by writing another system's state directly. That is what lets adrenaline-the-infusion and adrenaline-from-fright arrive at `cardio.contractility` by the same path, and lets a beta blocker blunt both without knowing either exists.
3. **`NOT FOR CLINICAL USE — EDUCATIONAL SIMULATION`** stays permanently visible and in the page title. Nothing is framed as clinical or dosing advice. Controlled substances may be modelled pharmacologically, but no synthesis, sourcing, preparation or route-of-use content appears anywhere — *including in comments*. `tools/ingest/drug_manifest_2.ts` models methamphetamine in full clinical detail and holds that line; match it.
4. **Comments explain WHY, at length, and record what went wrong.** This codebase is written in prose. Terse code looks wrong here. Read any file in `src/sim/systems/` for the register.

## Layers (ESLint-enforced, do not cross)

| layer | may import |
|---|---|
| `src/sim` | pure TypeScript only — no DOM, no three, no React |
| `src/render` | three.js only |
| `src/ui` | React + CSS Modules |
| `src/data` | zero logic, data only |

## Traps that have each cost hours

- **The engine SILENTLY REJECTS any dose that is not a declared preset.** A refused dose looks *exactly* like a broken drug. Always read `presetDoses` from `src/data/drugs.json` and use `route`/`amount`/`unit` verbatim, then confirm `e.state.drugs.find(d => d.drugId === id)?.cp > 0` before trusting any measurement. This has fooled several people.
- **Never run `npx vitest` across the whole suite.** The machine is memory-constrained; the worker pool gets OOM-killed and takes concurrent work with it. Use `npx vite-node <script>` for probes (single process, lightest). If you must use vitest: one file, with `--pool=threads --poolOptions.threads.minThreads=1 --poolOptions.threads.maxThreads=2`.
- **`src/data/drugs.json` and `receptors.json` are GENERATED.** Never hand-edit. Change `tools/ingest/*` then run `npm run ingest:offline`. It must still report 152 drugs, 56 receptors, **0 unadjudicated cross-check disagreements** (ADR-018). **The offline cache is not in the repository:** `.cache/` is gitignored, so in a fresh container `.cache/ingest` is absent, `npm run ingest:offline` fails, and CI's idempotence step skips itself. An online `npm run ingest` on 2026-11-27 did NOT reproduce the committed files byte for byte: the upstream sources have changed since they were cached. A data change therefore cannot be regenerated reproducibly from a fresh container. If you try, back up `drugs.json`, `receptors.json` and `docs/MISSING_CONSTANTS.md` first, and restore all three if the output differs anywhere you did not intend.
- **A dead effect-bus target is invisible.** A target written by a drug but read by no system makes that drug silently inert, with every test passing. Ten of these existed. Before adding a target, grep `effect(s, '<target>')` under `src/sim/` and confirm something consumes it.
- **Heredocs mangle TypeScript.** Backticks and `\n` inside `bash <<'EOF'` get eaten. Use the Write tool for any file containing template literals.
- **Several Vite dev servers at once corrupt `node_modules/.vite`.** Two copies of React, "Invalid hook call", a blank page while `tsc` is clean. Delete `node_modules/.vite` and start the servers one at a time, loading a page between starts.
- **Captures of the interface can lie about contrast.** Under software WebGL on a loaded machine a screenshot can photograph a sheet mid-fade (its 300 ms fade had not advanced) and report a false contrast failure: the first audit's Food tab read 1.3:1 and was not a defect. Wait for every finite CSS animation to finish before measuring; `settle()` in `tests/e2e/helpers.ts` does.
- **A failed dynamic `import()` is cached by Chromium.** A Retry button on top of it does nothing, because the same rejection comes back. Anything that must be retryable is `fetch`ed, not imported (the drug database is: `src/ui/drugData.ts`).
- **A git worktree created by the agent tool starts from the DEFAULT branch, not the working branch.** Reset it to the branch head before use.
- **The snapshot's hormone list is runtime data.** `snapshot.endocrine.hormones` has different ids for different bodies; reading only the TypeScript type will make you conclude the sex hormones do not exist. Probe a male, a non-pregnant female and a pregnant female.
- **A resting body is not a body with every signal at zero.** Anatomy state signals are legitimately non-zero at rest (see "The anatomy atlases"); read that before "fixing" one.
- **`npx tsc --noEmit -p .` checks NOTHING.** The root `tsconfig.json` has `"files": []` and only project references, so without `-b` it type-checks zero files and exits 0 whatever the code looks like. The real check is `npm run typecheck` (`tsc -b --force`). The production build (`npm run build` = `tsc -b && vite build`, which is what Vercel runs) fails on any type error AND on any file the node project reaches by import but does not list in `tsconfig.node.json` (TS6307): `tools/placeholder-organs.ts` imports `src/render/organs/placeholder.ts`, so anything that file imports must be listed there. This let a broken production build sit on the branch behind a green "tsc exit 0".
- **A closed enveloping shell revealed or scanned as a region washes out everything inside it.** Meninges, pericardium, pleura, tunica vaginalis and the like are closed surfaces. Two things bit in the 2026-11-22 round: the brain-scan inset loaded every part as a solid region and the meninges made it one blue blob (the scan now maps only level-1 regions, `BRAIN_SCAN_IDS` in `src/render/scan/BrainScan.ts`, ghosts the membrane shells and skips vessels, nerves and sulci); and focusing deep inside an organ revealed other parents' children by proximity (a mitral valve focus revealed the pericardium's three closed shells and the view went pink; a thalamus focus showed 55 children instead of 5), so a focused part now narrows proximity reveal to its own descendants. A new closed shell needs the same thought in both places.

## Running a probe — the standard pattern

```ts
import { Engine } from '../../src/sim/core/engine';
import { P } from '../../src/sim/core/constants';
const DT = P('sim.dt_s');                                  // 0.01 s, 100 Hz fixed step
const e = new Engine(0x5eed);                              // boots ALREADY SETTLED at rest
e.applyIntent({ type: 'IV_ACCESS', on: true } as never);   // required before any IV route
e.applyIntent({ type: 'ADMINISTER', drugId, route, dose, unit, label } as never);
for (let i = 0; i < Math.round(seconds / DT); i++) { e.tick(DT); e.pending.length = 0; }
```
`tests/sim/inert-sweep.ts` is a complete worked example. Always compare against a no-drug control run of the same length.

**Resting baseline — check this after ANY change to `src/sim`:**
HR ~66, MAP ~94, CO ~4.8, RR ~12, SpO₂ ~97–98, PaCO₂ ~36–37, pH ~7.43, HCO₃ ~24, temp 37.0, glucose ~94 (flat from t = 0), cortisol ~17 µg/dL at the 08:00 start, rhythm `nsr`, consciousness 1.0, **no conditions firing — for 24 simulated hours** (`tests/sim/homeostasis.test.ts`).
If a resting body stops looking like this, you broke something. The probe that prints this line is committed: `npx vite-node tests/sim/baseline-probe.ts`. It prints `HR 65.1 MAP 93.0 CO 5.43 RR 12.6 SpO2 98.0 PaCO2 37.3 pH 7.425 T 37.00 glu 94.1 conds 0` after 600 s. `.cache/` is gitignored, so `.cache/probes/*` exists only in the container that wrote it. The `verify.ts` and `newmech.ts` this note used to name exist nowhere now.

## Key concepts you will need

- **Receptor reserve** (`ec50Occupancy`): 5 % occupancy can give 50 % effect. Dose–response curves look wrong until you know this. ADR-007.
- **`activationModel`** on each receptor, three cases in `src/sim/pharma/pd.ts`: `endogenous-agonist` (43) where `intrinsicActivity` is efficacy vs the endogenous ligand; `transporter` (4) where there is no tone to displace; `inhibition` (9) where gains are written for the *inhibited* state and `intrinsicActivity` is a direction, not an efficacy. Getting this wrong inverts a drug's action. A bound receptor contributes `max(0, IA)`: inverse agonists silence what they hold, no more (ADR-025).
- **Central vs peripheral is per EFFECT** (`central` flag on every receptor effect, decided in `tools/ingest/central_effects.ts`). A drug reaches central effects through `bbbPenetration` only — including the tone an antagonist displaces — and peripheral effects fully. `centralFraction` is now descriptive only (ADR-026). If you add a receptor effect whose target is central for one receptor and peripheral for another, add an explicit exception there.
- **Multiply-blend Beer–Lambert absorption** is order-independent *because multiplication commutes*. Buckets: 10 absorption (multiply), 20 rim (additive), 30 solid, 12 vessel walls, 22 flow particles. ADR-002.
- **Fixed 10 ms step**, cardio/ECG sub-stepped at dt/5. Determinism depends on it.

## The wider body (added 2026-09-24) — nine new subsystems, all through the bus

The model grew from a pharmacology bench into a body that has an environment, an
acid–base status, an immune system and a mind. Every one reaches physiology through
the **same effect bus** every drug uses, so a drug and a state argue in one place.

- **`systems/acidbase.ts`** — pH is no longer a frozen constant. It is Henderson–Hasselbalch on the live PaCO₂ and a metabolic bicarbonate pool; lactate and ketoacids buffer 1:1; the kidney compensates over days. Metabolic acidosis drives ventilation (Kussmaul), calibrated to Winters' formula. `tests/sim/acidbase.test.ts`.
- **`systems/myocardium.ts`** — THE HEART–LUNG LINK. A supply/demand oxygen ratio (arterial O₂ content × coronary reserve × perfusion pressure vs the rate-pressure product). Hypoxaemia and acidaemia weaken the pump; profound myocardial hypoxia degenerates an organised rhythm to PEA then asystole, and re-oxygenation returns a pulse (ROSC). This is why the lungs can now kill the heart, not only the reverse.
- **`systems/respiratory.ts`** was rewritten: oxygen is a STATE (alveolar + arterial + venous stores), so an apnoeic body desaturates on its real timescale instead of freezing. Shunt equation, Bohr shift, altitude/FiO₂ through inspired PO₂. The old apnoea CO₂ bug (dt² rise, 60× too slow) is fixed with a mass-balance CO₂ store.
- **`systems/environment.ts`** — room temperature, altitude, FiO₂, posture (standing pools blood → orthostatic drop). Operator-set; each consumed by the system it changes.
- **`systems/infection.ts`** — was a no-op; now a real pathogen engine reading `src/data/pathogens.json` (10 cited pathogens). Logistic burden checked by innate then adaptive immunity; fever/shunt/leak/diarrhoea/thrombocytopenia/haemolysis all onto the bus; antimicrobials kill via Emax on free concentration vs MIC (only in-spectrum). WBC, CRP, CD4, sepsis flag.
- **`systems/mind.ts`** — consumes the formerly-dead sign targets: pupils, muscle tone (flaccid paralysis stops ventilation), nausea→vomiting (empties stomach, loses acid → alkalosis), seizures (a huge brief metabolic event + lactate).
- **`systems/coagulation.ts`** — `blood.coagulation`/`plateletAggregation`/`plateletCount` now drive INR, aPTT, platelet count and the rate a bleed actually stops (haemostasis, read by pathology's bleed).
- **`systems/airway.ts`** — asthma + anaphylaxis. Histamine raises H1/H2 tone (so an antihistamine competes for it); the non-histamine mediators do the shock and bronchospasm an antihistamine can't touch.
- **Effect-bus attribution** (`core/effects.ts` `setEffectSource`/`effectBreakdown`) records WHO pushed each target, surfaced in `snapshot.effectSources` for the Impact panel. Display-only; the sum is unchanged.

New snapshot blocks: `environment, acidBase, mind, coagulation, infection, fluids, effects, effectSources, notices`. New intents: `SET_ENVIRONMENT, SET_POSTURE, DRINK_WATER, VOID_BLADDER, SET_BRONCHOSPASM, ALLERGEN_EXPOSURE, STOP_ALL_BLEEDING`. New drug data fields: `payload.glucose_g`/`hco3_mEq`, `hormoneAnalogue` (insulin/cortisol/glucagon/ADH/thyroxine given as drugs join the endogenous pool), `antimicrobial`.

**152 drugs** now (was 89): +63 including insulin, glucagon, vasopressin, neuromuscular blockers, vasodilators, anticoagulants, antibiotics/antivirals/antimalarial, dextrose, bicarbonate. Regenerate with `npm run ingest` (still 0 unadjudicated disagreements).

## State as of 2026-09-24

**Recently fixed — do not revert or re-investigate:**
- Receptor binding uses the exact exponential solution. Explicit Euler was unstable at `koff·dt > 2` and pinned occupancy at *exactly zero* for aspirin, paracetamol, caffeine/A1, phenytoin/Naᵥ.
- `directEffects` are normalised to each drug's own reference dose with a saturating ceiling.
- Respiratory drive is gated on cerebral perfusion pressure, the chemoreflex saturates, and CO₂ narcosis exists. ADR-021, ADR-022, ADR-024.
- **Isotonic volume changes no longer concentrate serum electrolytes.** A 1.5 L bleed used to drive serum Na 142→161 in one tick; whole blood is now tagged isotonic and excluded from the concentration step (only free-water fluxes move concentrations).
- **Resting consciousness is 1.0**, not 0.87: the CBF CO₂-reactivity term references the model's own resting PaCO₂ and there is a dead-zone at the top of the perfusion curve.
- **Exercise HR reaches the Karvonen/Tanaka max (~183), not the 240 clamp.** Central command attenuates the baroreflex chronotropy so the two no longer stack, and the baroreflex resets its operating pressure upward during exercise.
- **`neuro.stressAxis` reaches cortisol** — psychological stress now drives the HPA axis.
- **CaCl₂ antagonises hyperkalaemia** at the myocardium; NaN guards on `SET_TIME_SCALE` and `SET_BODY`; refused doses surface in `snapshot.notices`.
- All ten `renal.*`/dead targets from the old note are wired; the 30-odd dead targets the 2026-09-24 testers found are now consumed by the nine new subsystems above.

## State as of 2026-09-25 (round-2 testing)

**Fixed — do not revert:** every intent is refused whole if any numeric field is non-finite (`applyIntent`, four self-guarding intents exempt); 24 h rest is now flat (the evening cortisol trough was driving fever/sweat/plasma leak — cortisol's anti-inflammatory effect is `aboveBaselineOnly`); ADH and aldosterone drivers referenced to the model's own resting osmolality/K; glucose–insulin loop and circadian cortisol settled before t = 0 (ADR-027); consciousness is full above the syncope CBF threshold (no more 25–50 % "sedation" from mild hypocapnia); upright posture lowers brain CPP by a sourced hydrostatic column; vasopressin dosed in mg (label: 530 units/mg — it had been 530× overdosed); hormone drugs with their own receptors act once (receptor), not twice; `metabolic.glycogenolysis` was dead and is now consumed (additive, insulin-independent) with the glucagon gain calibrated to the GlucaGen label (1 mg SC → 136, IM → 138 mg/dL) and SC/IM absorption solved from the label's plasma peaks; adenosine/esmolol/remifentanil/succinylcholine marked `bloodClearance`; per-effect BBB gate + label/PET overrides (caffeine, theophylline, cetirizine); the acetazolamide `resp.drive` shortcut removed. UI: HUD no longer swallows touch gestures (one-finger orbit and pinch now work on phones), drag is direct manipulation, drawer clears the MEASURED bottom bar (`--corpus-bar-actual`), phone dock wraps instead of hiding tools, 44 px touch targets for speed and close buttons. Engine is ~30 % faster (memoised `P()`, no Hill evaluation for receptors at rest).

**Known outstanding / accepted limitations** (all in `docs/MODEL_LIMITATIONS.md`): central antimuscarinic arousal gain too strong (atropine 1 mg → consciousness ~0.57); glucose model's insulin brake is double-counted (glucagon gain is a model calibration); water load barely raises urine (renal water gain tiny); AV-nodal block is a rate cut even in sinus rhythm; no HPA negative feedback; acetazolamide's metabolic acidosis not modelled; psychedelic mydriasis absent (no sourced magnitude); resting H1 vascular tone overstated; circulation is reference-sized for any body mass; exercise consciousness dips slightly with hyperventilation; metabolic-alkalosis respiratory compensation deliberately weak; HIV/thyroxine act too slowly to see in one session (stated, not faked).

## UI layout (2026-09-25, after user review)

The body owns the WHOLE screen and is never resized by a panel. The dock is four floating chips (panels menu | body, procedures, drugs); every other panel is one tap into the menu. **Only one panel is open at a time** (`openOnly` in `store.ts`) in a single floating sheet — a right-hand card on wide screens, a bottom sheet (≤46vh) on phones — so panels can never overlap each other. The drawer and sheet stop above the MEASURED bottom bar. Portrait screens fit the body's MEASURED extent (the head, and the bones and muscles when they are on) into the strip the measured HUD and dock leave free (`OrbitRig.setHomeFraming`, fed by `Viewer.measureViewport`; `maxDistance` 5; round 4), so the whole body sits between HUD and dock. Smoothness rules: React gets snapshots at ≤10 Hz (the viewer gets all 20), the viewer sends organ labels only when they move, and render resolution adapts to hold the frame rate (touch devices start at 1.5×). Do not reintroduce a layout column that shrinks the stage. On phones the HUD folds to its first line while a sheet is open (`data-folded` on `.hud` in `src/ui/App.tsx`, rule in `src/ui/app.module.css`), so the selected organ is not covered (user choice 2026-11-16).

**Vessels are OFF at start** (`vascularVisible: false`, user choice 2026-09-26); since 2026-11-26 the **Vessels** row of the Layers control shows them (it was a corner switch, then a dock chip before that; see "State as of 2026-11-26"). `centrelines.ts` `growFineBranches` grows ~475 deterministic twigs (seeded PRNG, two generations) off the 60 named segments; `VascularSystem` merges them into ONE mesh per blood type (a handful of draw calls, not 475) in the same multiply bucket 12, and gives them sparse flow particles (`FINE_PARTICLE_DENSITY`). The twigs are illustrative microvasculature, not a traced anatomical atlas. The blood-contents legend is now its own panel ("In the blood" in the menu) — it used to auto-show with the overlay and would have owned the sheet. The top HUD is drawn with `transform: scale()` (0.86 at every width; the phone's old 0.78 rendered 12 px text at 9.4 px) so it shrinks without re-wrapping; its layout `max-width` is divided by the scale. **Action toasts** ("Morphine 4 mg IV") leave after 2 s (`LOG_LIFETIME_MS` in `store.ts`, CSS fade inside it); every toast caller also pushes a timeline event, so the record lives in the timeline. The timeline collapses to a small "Timeline N" pill; ticks, traces and the list appear only when it is opened.

**Administration sheet (rebuilt 2026-09-26, phone-first, iOS vocabulary).** `DrugDrawer.tsx` is a navigation stack inside one sheet: LIST (segmented Drugs/Food (the Biologics segment, always empty, was removed in the 2026-11-27 audit round), search, a sideways-scrolling row of group chips, inset-grouped rows with icon + routes subtitle + chevron, a "Running now" card) → DRUG PAGE (hero, every preset as a route card, the dose lever, a full-width predicted curve, About/Receptors/Sources) with ONE Give button pinned in a footer. The lever's state is lifted (`useDose` in `DoseControl.tsx`, keyed on the preset) so the pinned button can read it; quick steps ¼×…4× are multiples of the cited reference inside the worker's 0.1–10× bound. `DoseCurve` fills its container when `width` is omitted (ResizeObserver) — the fixed 420 px overflowed phones. An intravascular route with no IV line shows "needs an IV line · Place IV line" instead of a Give that the engine would refuse (the body STARTS with an IV line, `state.ts`). Drag the handle: up = full, down = half, down again = close; tap toggles. Guardrails unchanged: no dose field, presets only, provenance on every page.

## Deployment (Vercel, 2026-09-27)

Vercel builds the repo's DEFAULT BRANCH (`main`) to the production domain; every other pushed branch gets only a preview URL, so work on a feature branch is not live until it is merged. `vercel.json` sends the same COOP/COEP headers as `vite.config.ts` (without them there is no SharedArrayBuffer and the waveform channel degrades to 50 ms chunks — the footer then says "degraded waveform transport"), and `/docs/*` as text/plain. The `ship-limitations-doc` plugin in `vite.config.ts` copies `docs/MODEL_LIMITATIONS.md` into `dist/docs/` — a static host serves only `dist/`, and the footer's limitations link was a 404 on the live site.

## The anatomy atlases (every organ has an interior)

One **atlas** per organ, as data plus two render files. List them with `ls src/data/anatomy`; the two kidneys share one atlas (`kidney`), so do the two adrenals (`adrenal`), and the uterus atlas is rebuilt per gestational week.

`src/data/anatomy/<atlas>.json` (parts: `id, label, summary, function, color, rest, drives, source`) -> the deriver `src/sim/derive/anatomy.ts` computes `activity = clamp01(rest + sum(weight x signal))` into `snapshot.anatomy.parts['<organId>.<partId>']` (plus `snapshot.anatomy.glands` and `snapshot.anatomy.nerves`) -> the renderer builds part geometry in a worker from `src/render/anatomy/atlas/<atlas>.parts.ts` and animates it with `<atlas>.detail.ts` (`flows(organId)`, `animate(ctx)`) -> `src/render/anatomy/detail/OrganDetail.ts` shows it while the organ is selected -> the Structures panel (`src/ui/panels/AnatomyPanel.tsx`) lists the parts.

- **Glass parts.** A part whose opacity is below 0.98 (`GLASS_BELOW` in `OrganDetail.ts`) stops writing depth and is drawn after the solid parts. Walls, capsules, lobes and lumen-bearing tubes are glass; what they contain is solid. Picking prefers the nearest solid part through glass. Neighbouring organs recede (`RECEDE_DENSITY` = 0.22 in `src/render/organs/OrganSet.ts`) while any organ is selected, except the fetus while the uterus is open. Stream particles are alpha-blended droplets: additive ones were invisible on the pale page. Arterial and venous colours come from one shared ramp, `src/render/anatomy/detail/blood.ts`.
- **Signals are departures from the settled resting body.** `captureAnatomyRest` (defined in `src/sim/derive/anatomy.ts`, called at the end of the engine warm-up in `src/sim/core/engine.ts`) records the rest once, so a resting part sits at its JSON `rest` and anything above it means something happened. Cortisol is referenced to its circadian expectation for the clock hour. **State signals are legitimately non-zero at rest:** night, bladder filling, ADH/dehydration in a body that has not drunk, and the menstrual-cycle state. `tests/sim/anatomy.test.ts` encodes this.
- Part geometry is procedural and illustrative, not a traced atlas; counts such as breast lobes or splenic follicles are schematic.
- The fetus is sized from the cited fetal weight by an isometric drawing rule, (W(w)/W(40))^(1/3), centred in the amniotic sac and clamped to fit it (`fetalFit` / `fetalScale` in `src/render/anatomy/models.ts`). ADR-032.

## State as of 2026-11-15 (organ interiors, reproduction, overlays)

**Reproductive engine** (`src/sim/systems/reproductive.ts`, data `src/data/reproduction.json`, `tests/sim/reproductive.test.ts`, 20 tests). Intents: `SET_BODY` (sex), `SET_CYCLE_DAY`, `SET_PREGNANCY` (`pregnant`, `weeks`), `SET_REPRODUCTIVE_LAPSE` (`days_per_s`), `SET_SEXUAL_STIMULATION` (`level`).
- Male and female bodies; a menstrual cycle replayed from cited daily hormone medians; pregnancy by gestational week; a reproductive clock that can run ahead of real time (time-lapse); a sexual response (arousal, plateau, orgasm, resolution, a 10.8 min male refractory period, oxytocin, a post-orgasmic prolactin state).
- All through the effect bus: `blood.plasmaVolume` and `blood.redCellMass` (consumed in `src/sim/systems/fluids.ts` as an isotonic expansion), `reflex.setpointShift` (consumed in `baroreflex.ts`), `cardio.venousTone`, `cardio.systemicResistance`, `cardio.heartRate`, `cardio.contractility`.
- **`slowClockScale(s)`** makes the kidney's day-scale clocks (renal acid-base compensation, creatinine) follow the reproductive clock in a female body, at 20000x for a 90 s catch-up window after a jump. Side effect, stated plainly: **a jump also corrects, at once, any metabolic acid-base disturbance that happened to be present.** ADR-030.
- **A jump to a gestational age is coherent:** the circulatory terms of pregnancy are scaled by the plasma expansion actually realised, so no condition fires after a jump (a jump to 36 weeks used to show hypotension, tachycardia and renal hypoperfusion for about a minute).
- Acid-base compensation is referenced to the model's own resting PaCO2 (`resp.restingPaco2_mmHg`), not to 40, with a cited chronic respiratory-alkalosis slope of 0.4 mEq/L per mmHg; the acute alkalosis slope is unsourced so the acute term is unchanged. Pregnancy at 24 weeks reads PaCO2 29.6, HCO3 20.9, pH 7.47.
- Sexual response, model vs cited at the start of orgasm (dSBP / dDBP / dHR): male +21.1 / +18.0 / +21.2 vs +21.3 / +18.2 / +21.0; female +11.6 / +11.3 / +19.6 vs +12.3 / +10.2 / +18.8. It is fitted with a baroreflex set-point shift, venous tone and a FALL in systemic resistance, not a forced heart rate (ADR-031). Do not "fix" it by forcing the rate: the excess pressure lands in diastolic.
- **`pregnancy.fetalHeartRate_bpm`** (`fetalHeartRate(w)` in `reproductive.ts`, ADR-034): a replay of cited population means, `null` for a male body, a non-pregnant woman or under 10 weeks. Hyett 1996 line 171 to 156 bpm over 10-14 weeks, then Ursem 1999's -2.52 bpm/week from 14 to 20 (a DERIVED join, 140.88 at 20 weeks against the independent Pildner midpoint 141.348), then Pildner 2013 CI midpoints by band. Display only: not on the effect bus, no variability. The fetal heart part pulses at it (`fetus.detail.ts`, phase accumulated from the rate, display amplitude).
- Hormone ids in `snapshot.endocrine.hormones` depend on the body: always cortisol, aldosterone, adh, thyroxine, glucagon, epo, oxytocin; male adds testosterone; non-pregnant female adds lh, fsh, estradiol, progesterone; pregnant female adds hcg, progesterone, estradiol, prolactin, testosterone. Insulin is `snapshot.metabolic.insulin_uU_per_mL`.

**Overlays and interface.**
- `src/render/nervous/NervousSystem.ts`: somatic, sympathetic and parasympathetic pathways in three colours with travelling impulses whose rate follows autonomic tone. Courses are derived from the vessel centrelines (neurovascular bundles) and are illustrative; impulse speed is a display constant, not a conduction velocity.
- `src/render/endocrine/HormoneTraffic.ts`: gland rings, source-to-target arcs and droplets whose rate follows level over resting level. The arcs are a diagram (hormones travel in the blood); a legend lists the hormones present.
- Four overlays, **Hormones, Nerves, Vessels, Activity**, all off at start, now rows of the one Layers control beside **Bones** (`src/ui/components/LayersControl.tsx`; they were four corner switches in `ToolDock.tsx` until 2026-11-26, see "State as of 2026-11-26"). Activity is described under "State as of 2026-11-19".
- `src/render/scan/BrainScan.ts` with `src/ui/components/BrainScanInset.tsx`: a small rotating "glass brain" while the brain is selected (it can be pinned). A maximum-intensity projection of the activity index through a thermal ramp, captioned "activity index, not temperature"; it prints the region furthest above its own resting level. ADR-033.
- The Structures panel and part labels; the selected organ's own big label is hidden; every organ has a live readout in `src/ui/panels/OrganPanels.tsx`; a Reproduction panel (`src/ui/panels/ReproductionPanel.tsx`).
- With the heart selected, `Viewer.applyVascularVisibility` (`src/render/scene/Viewer.ts`) forces the vascular overlay on, so the blood is seen going round the body.
- The camera frames the selected organ's bounding sphere (`FOCUS_FILL`, `minDistance` 0.07 in `src/render/camera/OrbitRig.ts`), small enough now to get in to an adrenal or a thyroid lobe. `Viewer.measureViewport` measures how much of the stage the open panel covers (right strip on a wide screen, bottom strip on a phone) and hands it to `OrbitRig.setViewport`, so a selected organ is framed in the free part of the stage instead of behind the panel.
- The diaphragm's phrenic streams are gated by the breath (`diaphragm.detail.ts`). The whole organ, shell and parts together, is carried down on inspiration and up on expiration by a rigid display offset from `resp.inflation` in `Viewer.applySnapshotToScene` (`DIAPHRAGM_DISPLAY_TRAVEL_M`, 0.016 m of scene height: a display amplitude, not a measured excursion; frozen at zero under reduced motion, with the lungs). The dome is NOT reshaped, so do not describe it as flattening or contracting.
- The vessel overlay takes its colours from the one shared blood ramp: `src/render/vascular/VascularSystem.ts` imports `bloodColour` from `src/render/anatomy/detail/blood.ts` for both flow particles and vessel-wall tint (its private OXY/DEOXY pair and 0.5-1.0 ramp were deleted), so a vessel and the heart stream that feeds it are the same colour at the aorta and the venae cavae.
- The placenta is NOT part of the uterus's outer shell (`uterus` in `src/render/anatomy/models.ts`; a merged disc read as a white ring and was removed). It is drawn only by the uterus atlas, as a solid dark-red part (`PLACENTA_RED` in `src/render/anatomy/atlas/uterus.detail.ts`), so it is visible only while the uterus is selected, not on the unselected body.
- In dev builds only, `window.__corpus = { viewer, store }` exists for render probes.

## State as of 2026-11-19 (design packages A to E)

Decisions are ADR-035 to ADR-043; stated limits are section 18 of `docs/MODEL_LIMITATIONS.md`.

**Readability contract** (`src/ui/tokens.css`, ADR-038). Seven type steps, used in place of literal font sizes: `--text-xs` 11, `-sm` 12, `-md` 13, `-lg` 15, `-xl` 18, `-2xl` 24, `-display` 32 px (the drug sheet's search input is `max(var(--text-lg), 16px)` so iOS Safari does not zoom on focus). Ink tokens `--ink` #141414, `--ink-mid`, `--ink-dim` #595959 (4.5:1 on every light surface), coloured `--ink-alarm/-warn/-ok/-info`, `--ink-inverse` on dark fills only; **`--ink-faint` is for NON-TEXT only** (hairlines, ticks) and an `--accent-*` is never text. Text holds WCAG AA 4.5:1; every tappable control has a 44 x 44 px effective area (an invisible hit area where the drawn control is smaller). The top HUD is one `transform: scale(0.86)` at every width. Measured over 27 states: text under 11 px 125 -> 0 (phone), contrast failures 206 -> 0, font sizes 18 -> 7, touch areas under 44 px 57 -> 1 (`.more`, since given a 44 px hit area). Panels share `PanelHeader.tsx` (title exactly the menu name, optional `meta` chip, `onClose`, 44 px close hit area); every selected chip/tab is `--accent-selected` #c8433a; blue is kept for venous only. Names: the menu item and panel title are **"Hormone levels"** (`EndocrinePanel.tsx`); the overlay switch is still **"Hormones"**; "Endocrine" remains only for the organ system and the drug class. On wide screens (> 720 px) the drug sheet and the resuscitation card dock to the right like every panel (`data-stage-cover`); on a phone the drug sheet at full height stops below the speed chip.

**Font and first visit.** The UI font is self-hosted, `@fontsource-variable/nunito` imported in `src/main.tsx`, `--font-ui` starting `'Nunito Variable'`; no request leaves for a font host and weights 600 and 800 are real. The welcome dialog is remembered in localStorage `corpus.firstRunAccepted.v1` = "true" (bump the suffix to ask everyone again; the footer banner is separate and always visible). After it, `CoachMark.tsx` shows one pill, "Tap any organ to look inside" (coarse pointer) or "Click any organ to look inside", until the first selection or 12 s (`HINT_MS`), remembered in `corpus.hintTapOrgan.v1`; not drawn while the menu or a sheet is open.

**Three fallbacks** (`src/ui/App.tsx`, `src/ui/components/ErrorBoundary.tsx`): no WebGL 2 -> "The 3D body cannot be shown on this device." (the simulation keeps running, readouts and panels work); context lost -> "The 3D view stopped." + Reload (reloading restarts from rest); render error -> "Something went wrong", the message, Reload and the NOT FOR CLINICAL USE line.

**Organ colour and Activity** (ADR-035). `REST_TINT_MIX` 0.45 and `ACTIVE_TINT_MIX` 0.2 in `src/render/organs/OrganSet.ts` (were 0.84 / 0.5: everything read pink). The fourth overlay, **Activity** (`viewer.setActivityVisible`, store `activityVisible`) colours every unselected shell from ONE amber ramp, `ACTIVITY_RAMP` in `src/render/organs/activityRamp.ts` (no three.js import), by eased engagement above rest (the below-rest arm, a teal ramp, is added under "State as of 2026-11-22"); density 0.55 + 0.9 x activity; liver luminance falls strictly 230 -> 127 over activity 0 to 1. Not red (alarms, arterial) and not blue (venous). `ActivityLegend` says it is an index, not a measurement. The stomach used to read as deaf (never above 0.05 in fright, exertion, a 2 L bleed or arrest) because all its responses are decreases and the index counted only rises; that is fixed by the suppression arm (ADR-044).

**Alarm pulse** (`src/render/organs/alarmOrgans.ts`, ADR-036). `CONDITION_ORGANS` maps afib/arrest/asystole/bradycardia/pea/tachycardia/vfib/vt to the heart, hypoxemia/hypercapnia/resp_depression to both lungs, renal_failure to both kidneys, unconscious to the brain; `SYSTEMIC_CONDITIONS` (hypovolemia, hypotension, hypertension, hypoglycemia, hyperglycemia, hyperkalemia, hypokalemia, lactic_acidosis, hyperthermia, hypothermia) light no organ. warn/critical pulse at about 1 Hz (a display rhythm, not the heart rate), `watch` never; steady under reduced motion. **`tests/render/activity.test.ts` fails if a condition id is in neither table**, so a new condition in `conditions.ts` needs a line in one of them.

**Glass body outline** (`src/render/body/`, ADR-037). `outlineModel.ts` is a pure SDF fitted to THIS body's organ vertices and vessel centrelines (not typed-in proportions); built in the geometry worker, drawn by `BodyGlass.ts`, on by default (the Layers control's Glass body row switches it off, see "State as of 2026-11-27, audit round 1"), never picked, fades to 0.33 while an organ is open. Illustrative: no face, legs fade out, no notch between the thighs. The floor shadow was tried and removed. `tests/render/body-outline.test.ts`.

**Camera and slice** (`Viewer`, `OrbitRig`, ADR-039). Orbit = one-finger or left drag; pan = two-finger, right-drag or Shift + left-drag (clamped to the body bounds); zoom = pinch or wheel; double-tap on an organ selects it and moves to 55 % of the distance, on empty space resets the view. `setSlice(axis: 'front'|'side'|'top'|null, depth 0..1)`: **'front' removes from the patient's front; 'side' removes from the patient's LEFT (scene +x, the body is mirrored in x; orbit to azimuth +90 degrees to face it); 'top' removes from the top down.** Selected organ only, never the outline; picking ignores cut-away tissue; cut edges are redrawn dark by `src/render/materials/sliceCut.ts`. `focusPart`, `resetView`, `viewAtHome`, `onViewChanged`, `onHoverChanged` also exist.

**Drug database on demand** (`src/ui/drugData.ts`, ADR-040). `loadDrugData()`, `drugDataIfLoaded()`, `useDrugData(enabled)`; prefetched 3 s after the first snapshot at idle; `causeOf` is synchronous because a drug can only be in the blood once the data has loaded. It is **fetched as a JSON asset (`drugs.json?url`), not imported**, because a failed dynamic import is cached. Main script 1,764.63 -> 867.22 kB. The simulation worker still bundles all 152 drugs; `tests/sim/scenarios.test.ts` stubs `fetch`.

**Exploration** (ADR-042, ADR-043). `src/ui/search.ts` (pure) builds a catalogue of the organs (51 in the registry, `src/data/organs.json`, after the lymphatic system of 2026-12-11; fewer for a body that lacks some) and parts THIS body has (the 49 atlas files in `src/data/anatomy/*.json` hold 1,739 part entries in total after the lymphatic system (1,683 after the 2026-11-27 audit round, 1,670 after the muscles, 1,442 after the 2026-11-26 round, 963 before it); which exist depends on the body, and children are searchable too); `SearchBox.tsx` sits at the top of the panels menu ("Find an organ or structure"; Enter opens, Escape clears then closes) and choosing a part selects organ, then part, then `viewer.focusPart` once `viewer.interiorReady` (App re-applies the part because selecting an organ clears it). The Structures panel's **Cut** row (Off / Front / Side / Top, depth slider default 50 %): Front removes the front half, Side removes the patient's LEFT half, Top removes the top half; store `cutAxis`, `cutDepth`, `setCut`, reset with the selection. The **Reset view** pill (`ResetViewButton.tsx`) shows only while store `viewAtHome` (from `viewer.onViewChanged`) is false; hidden on a phone while a sheet or menu is open. Hover (mouse only) sets store `hoveredOrgan` and a pointer cursor; a second name tag was built and removed because the viewer already draws the hovered organ's big label. Store `pendingFocusPart` carries a part to fly to. **Share links** (`src/ui/shareLink.ts`, `buildShareHash`, `parseShareHash`): `#v=1&sex=&weeks=&organ=&part=&layers=&cut=axis:depth`, a STRICT WHITELIST (v must be 1; unknown or duplicate keys, values over 64 characters, any bad layer name, any organ or part this body lacks are dropped), applied once the engine is ready, on load and on `hashchange`; it restores body and view, NEVER drugs or events. Tests: `tests/ui/search.test.ts` (8), `tests/ui/shareLink.test.ts` (38).

**Tests and CI** (ADR-041). `.github/workflows/ci.yml`: `verify` (lint, typecheck, build, ingest idempotence, placeholder budget), `test` in six shards (`npm test -- --shard=N/6`, files hashed to shards), `e2e`. Browser tests: `playwright.config.ts` (projects `desktop` and `phone`, software GL, `vite preview` on 4173) and `tests/e2e/*.spec.ts` (boot, welcome, select, layout, nogl); run locally with a build then `E2E_BASE_URL=<preview url> npx playwright test --workers=1`. The nutrition tests are split: `tests/sim/nutrition-helpers.ts` plus `nutrition-glycaemic`, `-absorption`, `-ethanol`, `-caffeine` `.test.ts` (the old single file took ~19 min).

## State as of 2026-11-22 (textbook depth)

Decisions are ADR-044 to ADR-047; stated limits are section 19 of `docs/MODEL_LIMITATIONS.md`. Every organ atlas was deepened to textbook level, and the Activity display learned to show suppression.

**Activity is diverging** (ADR-044). `snapshot.anatomy.organsBelow[id] = clamp01(1.6 x max over parts of (rest - activity))` beside the unchanged `organs[id]` (`src/sim/derive/anatomy.ts`, typed in `src/bridge/types.ts`); `OrganSet.setActivityBelow`. Above rest is the amber `ACTIVITY_RAMP`; below rest is the teal `ACTIVITY_RAMP_BELOW` in `src/render/organs/activityRamp.ts` (shares the pale at-rest stop, #f6ece0 to #0f5855). An organ shows the larger of its two departures, because an organ can have parts both above and below rest. The legend title is now "Change from rest" (ends "suppressed", "at rest", "engaged"; still says it is an index, not a measurement). The stomach and bowel were deaf because every response of theirs is a decrease, so GI parts got NEGATIVE `sympathetic` drives (source `GH14`, display weights: stomach body and antrum -0.3, small and large bowel parts -0.2). At rest every `organsBelow` is under 0.05.

**Structures within structures** (ADR-045). Optional `parent` on an atlas part (same atlas id), `MAX_PART_DEPTH = 3` in `src/data/anatomy-types.ts`; deeper chains are flattened to siblings. The reveal rule is the pure `src/render/anatomy/detail/reveal.ts`: a child shows when the selected or flown-to part is its parent, an ancestor, itself or a sibling, OR the camera is within `max(0.13 m, min(6.5 x parent radius, 3.5 x organ radius))` of the parent AND `zoomedIn` (camera closer to the open organ's centre than `REVEAL_ZOOM_FRACTION` 0.75 x the distance the rig framed that organ at on open, `rig.framingDistance`, passed by `Viewer` each frame). The second condition exists because the 0.13 m absolute floor revealed all nine children of the right adrenal on open. A focused part narrows proximity to its own descendants. A level-3 child also needs its parent shown. Fade in 0.35 s, out 0.25 s (instant under reduced motion); the parent's glass drops 55 % while its children show; hidden children are not picked or labelled; a child with no drives inherits its parent's activity and rides its parent's pose. The Structures panel is a tree (`src/ui/anatomyTree.ts`, `AnatomyPanel.tsx`: count, disclosure, indentation; selecting a parent selects, flies and unfolds); search and share links include children (search subtitles name the parents). Triangle guideline: an organ's new triangle count stays within about 2x its old one (the heart, 24,276 before, is guarded by a test; the kidney, eyes and liver sit at roughly 2.0x).

**Close-look legibility** (ADR-046). Cause: stream and vessel particles were sized in world units, so near the camera they became giant rings over the cusps. Now organ-stream droplets are capped at `MAX_POINT_PX` 14 and vessel-overlay particles at `MAX_VESSEL_POINT_PX` 12, both faded out between 0.07 m and 0.03 m from the camera. A close look (`isCloseLook`: the selected or focused part has children or is a child; eased `closeLookAmount`) sends non-family, non-ancestor parts to faint glass (`FOCUS_FAINT_OPACITY` 0.12), thins the focused parent (`FOCUS_PARENT_GLASS_DROP` 0.8), cuts streams to `FOCUS_STREAM_FRACTION` 0.3, thins the vessel overlay inside 1.15 x the organ radius (`setFocusDim`), dims an ancestor to `FOCUS_ANCESTOR_OPACITY` 0.25, and cuts the neighbours' recede density and rim by `CLOSE_LOOK_RECEDE_CUT` 0.75 (open organ's own shell by `CLOSE_LOOK_SHELL_CUT` 0.85). `focusPart` frames the part plus its descendants (`familySphere`) and the rig never comes closer than `FOCUS_MIN_RADII` 4 x that radius. All are display constants.

**Other changes.** The brain scan maps level-1 regions only (`BRAIN_SCAN_IDS`; the readout that names the most active region reads the same set). The panel header `meta` chip ellipsises (a phone chip "Small Intestine · 17 parts · 25 finer" ran into the title). Shared drawing helpers: `src/render/anatomy/atlas/gi_shared.ts` (oesophagus, stomach, both intestines), `gland_shared.ts` (adrenal, thyroid, thymus, spleen: seeded rejection sampler, bead/cord/ribbon/fibonacci helpers), and the kidney helpers exported from `kidney.parts.ts` and imported by ureters, bladder, prostate, testes and penis.

**Parts per atlas** (`src/data/anatomy/*.json`; 1,739 entries in all, the ten head-and-neck and skeleton atlases of 2026-11-26, the seven muscle atlases of 2026-11-27, the female pelvic floor (13) of the audit round and the lymphatics (56) of 2026-12-11 added after the list below): brain 137, heart 52, eyes 57, lung_r 47, kidney 46, lung_l 45, uterus 41 (week 0 base file), liver 39, spinal_cord 37, small intestine 36, stomach 35, testes 33, trachea 28, ovaries 27, vagina 27, oesophagus 26, penis 26, large intestine 24, fetus 22, pancreas 19, prostate 19, adrenal 17, breasts 17, spleen 18, gallbladder 18, thyroid 18, diaphragm 15, bladder 13, thymus 13, ureters 11. The deeper structures are schematic (counts and sizes chosen to be seen), which `docs/MODEL_LIMITATIONS.md` section 19 says per group. The ten new atlases (2026-11-26; level-1 plus children where the notes give the split): mouth 69 (14 + 55), salivary_glands 27 (10 + 17), pharynx 32 (16 + 16), nasal_cavity 38 (24 + 14), ears 61 (26 + 35), skull 65 (29 + 36), vertebral_column 64, thoracic_cage 25 (10 + 15), upper_limb_bones 32 (7 + 25), lower_limb_bones 66 (16 + 50); section 20 says what they do not do. The seven muscle atlases are listed under "State as of 2026-11-27".

**The systematic probe** (idea, not checked in): for every organ in the body it belongs to (male; female; pregnant 28 weeks for the fetus), open it and assert no child is shown, then focus the parent with the most children and assert all are shown. The first run was 31/32 and caught the adrenal bug above; the re-run was 32/32. Do this again after any change to `reveal.ts`.

## State as of 2026-11-26 (head, neck and skeleton)

Decisions are ADR-048 to ADR-053; stated limits are section 20 of `docs/MODEL_LIMITATIONS.md`. Ten organs were added, so the registry then held 42 (it held 32; 49 after the muscles of 2026-11-27).

**The ten organs.** Five are ordinary default-load organs of the head and neck: **mouth** (69 parts), **salivary_glands** (27), **pharynx** (32; axial, warped like the oesophagus), **nasal_cavity** (38; titled "Nasal Cavity and Sinuses") and **ears** (61; both ears are one organ). Five are the skeleton and are LAYER organs (`layer: 'bones'`, body system `skeletal`): **skull** (65), **vertebral_column** (64), **thoracic_cage** (25; "Rib Cage"), **upper_limb_bones** (32; "Shoulder and Arm Bones") and **lower_limb_bones** (66; "Hip and Thigh Bones"). `OrganPanel` gained the groups `headneck` and `skeletal`. The atlases use the `parent` mechanism of ADR-045 and the textbook-depth standard of ADR-047.

**The layer-organ contract** (ADR-048; `src/render/organs/layers.ts`, pure, `tests/render/layers.test.ts`). A layer organ carries `layer` in `organs.json`. It is drawn and picked while its layer is on OR it is itself the selected organ (`layerOrganVisible`); selecting one never changes the layer flag, so deselecting hides it again. It is built lazily on first need (`layerBuildNeeded`) and cached; a selected organ not yet built defers its camera flight and interior until the geometry arrives (`openPending`). With Bones off nothing of the skeleton is built (32 pick targets; 37 with it on). Layer organs are EXCLUDED from the glass body-outline fit, because the outline is built in the worker from the default organs and must not wait for, or change with, a lazy build (the muscles are kept inside the glass by a landmark table, see 2026-11-27). Bones are therefore kept inside the glass by landmark samples (`src/render/body/organSamples.ts`; the occiput is a brain-carried sample at (0, 0.4086, -0.0871), r 0.009), and the placeholder budget is split: layer organs are outside `TOTAL_BUDGET` 240,000 (the default load) and have their own `LAYER_BUDGET` for bones, 60,000, plus per-organ entries in `tools/placeholder-organs.ts` (lower limb 16,000, upper limb 12,000). All three are load and performance choices, not anatomy. Bone look is `LAYER_LOOK`: `BONE_TINT` 0xe9dcb4, `BONE_DENSITY` 0.62 (0.42 was set on the stub bones to keep organs legible; once the real skeleton existed its thin rib tubes and single limb shafts read as faint ivory lines at 0.42, with pelvis and arms barely visible, so it was raised, which keeps lungs, heart, liver and bowel legible through the rib cage while the skeleton reads at a glance), `BONE_ACTIVITY_COLOUR_MIX` 0.35, all display constants.

**The Layers control** (`src/ui/components/LayersControl.tsx`, ADR-048). One chip, showing a count of layers on, replaces the four corner switches (at 390 px they already reached mid-abdomen over the body). It opens an anchored popover, not a sheet, so it lives OUTSIDE `openOnly`; rows are Glass body (added in the audit round of 2026-11-27, on at start and not counted by the chip), Bones, Muscles (added 2026-11-27, see below), Lymph (added 2026-12-11), Vessels, Nerves, Hormones, Activity, each with a one-line description; it closes on an outside press, Escape or a panel opening. Each row keeps the old switch's accessible name and `aria-pressed` ("Show blood vessels" and so on; the chip is named "Layers" or "Layers, N on"), which the e2e tests rely on. Popover width 320 px is a display choice. Store: `bonesVisible`, `toggleBones`, `layersOpen`, `setLayersOpen`; the share-link layer name `bones` restores Bones.

**Head alignment, each measured against the neighbours.** The mouth opens into the oropharynx through the isthmus of the fauces, a doorway cut flush by the pharynx's front wall (worst gap 1.36 mm). The auditory tube's pharyngeal end sits at scene (+-0.0082, 0.435, 0.0009) and descends monotonically 15 mm from the ear. The olfactory cleft is carried up so the cribriform plate, epithelium, glands and fila sit at scene y 0.4695, 1.0 mm below the brain's olfactory bulbs. The nasolacrimal duct (a path in `eyes.parts.ts`) ends at the inferior meatus. The ears were first placed at eye-centre height and sat 4.8 to 19.4 mm inside the brain shell; they are now placed by Gray's landmarks (Frankfort plane: the top of the external acoustic meatus level with the lowest point of the infraorbital margin; the pharyngotympanic tube descends anteromedially), 24 mm lower, and the inner ear is outside the brain shell (worst +1.25 mm). Moving the ears forced the jaw and parotid to follow: the temporomandibular joint is a stack in front of the meatus (condyle, disc, fossa roof; condyle 16.7 mm anterior to the meatus, tympanic plate between, `CONDYLE_Z` 0.0055), the parotid lies below the meatus wrapping the ramus (top 3.7 mm below the canal axis, deliberately: higher cuts the canal wall), its duct ends 1.2 mm from the buccal wall opposite the upper second molar crown, and the facial nerve leaves through `STYLOMASTOID_FORAMEN` 4.6 mm from styloid and mastoid.

**The neck reconciliation** (ADR-051). The model's neck was too shallow front to back: the cervical cord ran at z -0.026 to -0.05 against the oesophagus back wall at -0.029, so C1 to C7 overlapped the oesophagus and pharynx by 5 to 14.7 mm. The cervical cord path was moved back about 3.5 cm. **`SPINAL_CORD_PATH` now lives in `src/render/anatomy/paths.ts`** (it was in `models.ts`, which still re-exports it; moving it broke the `models.ts` / vertebral-column import cycle). `bodyFrontAt(y)` (in `shells/vertebral_column.ts`) gives the front of the vertebral bodies; the pharynx back wall sits `RETRO_GAP` 4 mm in front of it and blends above y 0.384 to a skull-base anchor, so it does not ride back with the spine; the three cervical sympathetic ganglia sit at `bodyFrontAt(y) - 0.004` instead of at an offset from the cord.

**Live drives** (everything else in these organs is drawn, not simulated). The swallow gesture plays once on the rising edge of the engine's `swallowing` signal (display timings `SWALLOW_DISPLAY_S`, `WAVE_S`, `SQUEEZE`); vomiting drives only the soft palate; saliva droplet speed and density follow parasympathetic drive, with a sympathetic weight of 0.08 on the glands (display rates `BASE_RATE`, `RATE_GAIN`); nasal airflow and pharynx airflow follow the breath (`resp.inflation`); `vertigo`, the engine's pathology state, drives the vestibular apparatus (weight 0.4, GH14); red marrow follows `epo` (weight 0.6, rest 0.25) at the sites GH14 names: vertebral bodies, sternum, ribs, proximal humeri and ilia. The ribs, cartilages and sternum rise and move forward with `resp.inflation` (`RIB_DISPLAY_RISE_M` 0.0035, `RIB_DISPLAY_FORWARD_M` 0.003: display amplitudes). The skull has no drive and no marrow part, which is not a claim that it has none: Guyton and Hall do not name it.

**Shared helpers.** `src/render/anatomy/atlas/stub_shared.ts` (`blob`, `rod`, `ringAt`, `bothSides`) for the head-and-neck atlases; `src/render/organs/layers.ts` for the layer gate and look. Magnified illustrations (taste bud, tooth section, acinus, tonsil section, an enlarged typical vertebra, bone tissue in the right femur) float beside their parent and are not true size or place.

**Leftovers fixed by Gray's landmarks** (ADR-053). The brain is shaped over the orbits, so it no longer enters the eyeballs: `orbitalRoofCutter()` in `models.ts` (the skull orbit cone grown by `ORBIT_ROOF_GROW` 0.0100 m, smooth-subtracted from the cerebrum) is copied into `hemisphereBase` and `brainHull` in `brain.parts.ts`, and the three must change together. The skull's cranial floor is a hand-held table, `FLOOR_MM` in `skull.ts`, regenerated from the new brain shell. The conus ends at the L1/L2 disc (`CONUS_TIP_Y` 0.013 in `paths.ts`, hand-kept equal to a literal in `models.ts`), the filum terminale runs to the coccyx, the dural sac ends at S2, the coccyx takes the sacrum's shift (`SACRAL_SHIFT` -0.025 in `shells/vertebral_column.ts`), the sacroiliac surfaces align (`WING_BACK_Z`), and the submandibular and sublingual glands sit in their fossae (`SUBMANDIBULAR`, `SUBLINGUAL`). Remaining: the carve lifts the brain's underside about 20 mm over each orbit, and the parotid overlaps the ramus by 0.29 mm (section 20).

**Traps from this round.**
- Two things must be changed in step. The brain's orbital carve exists in `models.ts` AND `brain.parts.ts`; and `FLOOR_MM` in `skull.ts` does not follow the brain, so redrawing the brain means regenerating it. `CONUS_TIP_Y` and the conus literal in `models.ts` are likewise kept equal by hand.
- A layer organ is excluded from the glass-outline fit. A bone found outside the glass needs a landmark sample in `organSamples.ts`, never a fit to lazily built meshes (the occiput was 9.9 mm outside until it had one).
- `SPINAL_CORD_PATH` is read by several things: the cord shell and the cord atlas, the vertebral column (`COLUMN_PATH` is built from it), the rib cage, the nervous overlay, and through `bodyFrontAt` the pharynx. Anything placed at a fixed offset from the cord moves when the cord moves; the cervical ganglia did, and ended in the pharynx.
- An organ that spans the cranial band must carry `axialWarp` (the pharynx does), or its centreline does not match the warped skull and neck.
- The dev server dies with a worker restart. Start exactly one (`setsid nohup npx vite --port 5173 --strictPort`) and load a page before trusting it.

## State as of 2026-11-27 (muscles)

Decisions are ADR-054 to ADR-056; stated limits are section 21 of `docs/MODEL_LIMITATIONS.md`. Seven muscle organs were added: the registry now holds 49 (it held 42) and the atlas files hold 1,670 part entries (they held 1,442; the seven muscle atlases add 228).

**The Muscles layer** (ADR-054). `LayerId` is now `'bones' | 'muscles'` (`LAYER_IDS` in `src/render/organs/layers.ts`), with the same gate, lazy build and cache as Bones (see the layer-organ contract above). Its look is `LAYER_LOOK.muscles`: `MUSCLE_TINT` 0xb5524a, `MUSCLE_DENSITY` 0.5, `MUSCLE_ACTIVITY_COLOUR_MIX` 0.55, all display constants. Store: `musclesVisible`, `toggleMuscles`; the share-link layer name is `muscles` (the whitelist is now six names: bones, muscles, vessels, nerves, hormones, activity). In the Layers control the Muscles row sits between Bones and Vessels, with accessible names "Show muscles" / "Hide muscles". Budgets: `LAYER_BUDGET.muscles` 64,000 in `tools/placeholder-organs.ts` (a load choice, the sum of the per-organ figures: back 10,000, shoulder and arm 10,000, hip and thigh 12,000, the other four at the 8,000 default); measured 48,696 / 64,000, with the default load 233,184 / 240,000 and bones 47,160 / 60,000 unchanged. Revise by measuring on a phone with both layers on.

**The seven organs** (level-1 plus children; all layer organs with `layer: 'muscles'`): `head_neck_muscles` 35 (6 + 29), `chest_wall_muscles` 39 (8 + 31), `abdominal_wall_muscles` 22 (10 + 12), `back_muscles` 30 (12 + 18), `shoulder_arm_muscles` 58 (13 + 45), `hip_thigh_muscles` 33 (9 + 24), `pelvic_floor_muscles` 11 (4 + 7). The old stub ids were kept as level-1 group parents, with the muscles one level down; a child is drawn at 0.82 of its parent's radius (`CHILD_SLIM`).

**How muscles attach to THIS skeleton.** Each muscle is routed origin to insertion on the model's own bones: landmarks are taken from the bones' parameters (tubercles, glenoid, coracoid, sulcus, iliac crest, rib levels) and snapped to the nearest bone surface, bellies are routed round bones, and every vertex is pressed out of bone (`BONE_MARGIN` 0.3 mm in the shoulder and arm; the back and hip use sphere-traced bone fields and `declip`). Raw routes had penetrated bone by up to 6.89 mm before this. Attachments land within 3.6 mm of bone at worst (sternocleidomastoid clavicular head 3.53 mm), and mostly well under 1 mm. The skeleton has no radius, ulna or lower leg, so arm muscles end in a short tendon at the elbow and thigh muscles just below the knee. The abdominal wall uses a blend of the continuous warp above y 0.03 and the pelvic rigid shift (-0.045) below y -0.03. Shared helpers are exported from `shells/head_neck_muscles.ts` (`seat`, `routed`, `belly`, `ruled`, `slab`, `localFrame`, `groupsOf`, `polySdf`).

**Drives.** Paralysis and rigidity reach the muscles through the one signal path every other effect uses. `neuro.muscleTone` (effect bus) is read by `mind.ts` (`s.mind.muscleTone` = the effect plus `seizing`, clamped to -1..1) and derived in `src/sim/derive/anatomy.ts` as `rigidity` = clamp01(muscleTone) and `paralysis` = clamp01(-muscleTone), beside `seizure`, `exertion` and `shivering`. **Rocuronium, succinylcholine, neostigmine and dantrolene write `neuro.muscleTone`**, so a neuromuscular blocker DOES reach the paralysis signal and the muscles show it; it is NOT true that the blockers act only through tidal volume (propofol's `neuromuscularBlock` is a separate path that does push `resp.tidalVolume`). All groups follow rigidity, paralysis and seizure, the locomotor groups also exertion and shivering, and the perineal muscles also `orgasm` (0.4, from the sentence already in `vagina.json`). The macroscopic muscles change colour and glow and do not move, except the display motions: the intercostals follow `resp.inflation` (rib-cage display constants) and the hyoid group lifts on swallowing (`HYOID_LIFT_M` 0.003, `HYOID_FORWARD_M` 0.0015). There is no shiver tremor: `shivering` drives colour only.

**The sarcomere slides, and the junction** (ADR-056). The right biceps holds six magnified schematics (fascicle, muscle fibre, sarcomere, neuromuscular junction, muscle spindle, Golgi tendon organ). The sarcomere animation moves per vertex (`slideY`): thin filaments with troponin and tropomyosin translate rigidly with their Z disc, thick filaments and the A band stay fixed, and the I band, H zone and titin change length because the filaments slide (`SHORTEN` 0.18, a display constant for Z-disc travel). The junction's vesicle shuttle (`RELEASE_TRAVEL_M` 0.0006, `RELEASE_HZ` 0.8) and the sarcomere follow one muscle-activity signal; its summary names mechanisms only (competitive blocker, depolarising blocker, acetylcholinesterase inhibitor) and gives no dosing.

**The glass now always encloses the muscles** (ADR-055). Muscle organs are still excluded from the glass-outline fit (no muscle mesh is built at boot), so `src/render/body/organSamples.ts` carries a 21-row table, `BODY_WALL_MUSCLE_ROWS` (the outermost muscle vertex per 24 mm height band and side, mirrored and inset, carried by the diaphragm), with `MUSCLE_SKIN_M` 0.001 m as the display skin thickness. The default silhouette is slightly fuller with the layer off. `tests/render/body-outline.test.ts` holds a CONTAINMENT test (male, female, female 28 weeks): every muscle organ's worst vertex must be 1 mm or more inside the glass. It replaced an 8 mm regression bound that had failed (hip and thigh muscles 13.3 mm out).

**Traps from this round.**
- If a muscle builder is thickened, rerun the containment test and extend `BODY_WALL_MUSCLE_ROWS`: the test is the proof, and nothing else notices a muscle poking through the skin.
- (Obsolete since the audit round of 2026-11-27.) The large intestine used to lie on the iliac bone, so the iliacus could not clear it. The colon has since been redrawn clear of the bone, and the iliacus now lines the fossa at 3.0 mm; see "State as of 2026-11-27, audit round 1".
- The containment test runs male, female and 28-week bodies because the margins differ by body (chest wall -1.4 mm male against -8.9 female; hip and thigh -8.1 male against -12.0 at 28 weeks); the tightest is the one that matters.

## State as of 2026-11-27 (whole-project audit, round 1)

Decisions are ADR-057 to ADR-061; stated limits are section 22 of `docs/MODEL_LIMITATIONS.md`.

Four read-only auditors went over the whole project:
- every interface state at six viewports;
- a scripted walk through every feature;
- the simulation and data, including 24 simulated hours in three bodies;
- the geometry of every organ, bone and muscle in four bodies.

The findings are fixed in rounds by agents that each own a disjoint set of files. Round 1, below, is verified. The organ-against-organ geometry findings are round 2.

**Glass body switch** (ADR-057).
- The see-through skin is now the first row of the Layers control, ON at start: `glassVisible` and `toggleGlass` in the store, and `Viewer.setGlassVisible` (renamed from `setBodyOutlineVisible`, which had no other callers).
- Off hides it completely, including the one-third ghost it keeps while an organ is open: BodyOutline's fade target is 0.
- The chip's count leaves the glass out, so it still counts only the six layers a visitor adds.
- Share links: key `glass`, `0` or `1` only. Absent means on, so it is written only as `glass=0`. It is not part of `layers`.
- The popover's `max-height` is the viewport less the measured bar, the chip, two gaps and a 130 px HUD allowance (a display choice). Past that it scrolls.

**The female pelvic floor** (ADR-058).
- `pelvic_floor_muscles_female` (sex female, layer muscles, 13 parts, with the compressor urethrae and the sphincter urethrovaginalis) is a twin of `pelvic_floor_muscles`, which is now sex male.
- The male geometry is byte-identical: the shell and all 11 part hashes were checked against the commit before.
- A layer organ now honours `sex` (`layerOrganInBody` in `src/render/organs/layers.ts`; `OrganSet.syncLayerOrgans`), so the registry holds 50 organs.
- In the female body the urethra and the vagina pass through the urogenital hiatus (the levator clears them by 9.1 and 8.6 mm). The sphincter rings encircle the urethra (0.02 mm off its axis), and both pierce the perineal membrane.
- After a sex switch, a selected organ the new body lacks is cleared, and the pelvic floor swaps to its twin (`App.tsx`).

**The colon on the iliacus.**
- `src/data/organs.json` `giCentrelines` is now the ONE path of the gut. The colon shell, its atlas and the food bolus all read it (an override in `models.ts` was deleted), and the bolus adds the same abdominal warp the shell has.
- The caecum and the ascending, descending and sigmoid colon were redrawn clear of the iliac bones: 13.8 mm on the right and 5.3 mm on the left. They had been 5.5 and 5.3 mm inside the bone.
- The colon is about 12 % slimmer. Display calibres: caecum 0.0205, ascending 0.0185, descending 0.0145, sigmoid 0.013 m.
- The iliacus lines the fossa at `ILIACUS_T` 3.0 mm (a display thickness).
- The terminal ileum opens into the caecum's posteromedial wall, 0.86 mm into it.
- A glass landmark row `[0.083, -0.15, -0.082, 'z', -1, 'trunk']` in `organSamples.ts` keeps the back muscles inside the glass after the move.

**Fluids keep their water with their salt** (ADR-059).
- `applyPayload` in `src/sim/pharma/dosing.ts` mixes a payload's water and solute together into an extracellular pool of 0.2 × body mass: c' = (cE + m)/(E + V) for Na, K, Cl, HCO3 and Ca.
- The water stays tagged isotonic, so the concentration step does not dilute it a second time. Glucose enters once.
- In `fluids.ts`, plasma leaving the vessels (outward refill, capillary leak) is tagged, so it no longer concentrates sodium.
- Inward refill is deliberately untagged. The kidney has no sodium excretion, so inward refill is what balances urine water; tagging it drifted resting Na to 156.6 in 24 h.
- One litre of normal saline now takes serum Na from 142 to 143.4 at 60 min (it reached 157.3 before), Cl 104 to 107.9, and osmolality 294 to 297. Encoded in `tests/sim/fluids-payload.test.ts`.

**Tranexamic acid leaves the clotting tests normal** (ADR-060).
- In `coagulation.ts` the negative direction of `blood.coagulation` sets factor activity, which drives the INR and the aPTT.
- The positive direction becomes `clotStability`, which multiplies only the bleed-stopping ceiling. Only tranexamic acid writes it, and its data note calls it antifibrinolytic.
- Tranexamic acid: INR 0.60 → 1.00, aPTT 18.1 → 30.0 s. With it, a 10 mL/min bleed's haemostasis at 9 min rises from 0.596 to 0.797.
- The other anticoagulants read as before.

**No effect target may be silently dead** (ADR-061).
- `src/data/notModelled.json` lists, each with a plain reason and no numbers, the 12 targets that something writes and nothing reads:
  - cholesterol and lipid synthesis, uric acid production, basal metabolic rate, ketone production, protein breakdown, fat breakdown;
  - renin release, the kidney's erythropoietin drive, red-cell production, bone breakdown;
  - two duplicate labels: histamine release and general vascular tone.
- `tests/sim/effect-targets.test.ts` reads the source text. It fails if a target is written but neither read nor listed, or listed but read.
- The drug page shows "Not simulated in this model: <label>. <reason>" for each such effect. Atorvastatin and allopurinol, whose only effects are not modelled, say so.
- `resp.cough` is now live as a DISPLAY signal: `cough` in the anatomy deriver, driving the larynx (0.5) and the tracheal mucosa (0.4), display weights. Influenza shows it from about 48 h, and codeine lowers it.

**Interface.**
- At 721 to 1100 px wide, docked cards and alarm tags start below the speed pill (`--card-top`; the 1100 px bound is a display choice). The 300× button is no longer covered on a tablet.
- On a short landscape screen (at least 721 px wide, at most 560 px high), the Layers chip stands in the dock row (`--corpus-dock-bottom`, measured).
- The speed pill and the disclaimer footer have a `--sheet-bg` backing, so nothing drawn behind them lowers their contrast.
- The Biologics segment of the drug sheet was removed: it was permanently empty, and it returns with the first sourced entry.
- The dead tool mode 'circulation' was removed.
- Measured after the round over 26 states plus the Layers popover:
  - 390×844, 430×932, 768×1024 (touch and not) and 1440×900 are clean: covered 0, textHit 0, no console errors.
  - Contrast failures are 0 everywhere.
  - On 360×740 and 844×390, alarm tags and the Layers popover still overlap other elements (round 2).

**Traps from this round.**
- The glass is fitted to the default organs' vertices, so moving or reshaping ANY organ can move the glass. The colon move left the back muscles 0.24 mm from the skin until a landmark row was added. Run `tests/render/body-outline.test.ts` after any organ change, not only after a muscle change.
- `giCentrelines` is the one path of the gut. Do not add an override in `models.ts`: the last one put the bolus up to 18 mm off the bowel.
- The dead-target guard reads source text, so a target read through a computed name is invisible to it. Read targets by their literal name.
- An online ingest is not reproducible (see the generated-data trap at the top).

## State as of 2026-12-10 (whole-project audit, rounds 2 and 3)

Decisions are ADR-062 to ADR-065; stated limits are section 23 of `docs/MODEL_LIMITATIONS.md`. Round 2 moved organs out of one another in the thorax, the head and the upper abdomen. Round 3 re-measured everything with a rebuilt toolkit and fixed what remained: the pregnancy displacement, the head, neck and thorax contacts, the pelvic contacts and the phone layout. After it, every organ's pairs in the four bodies are anatomical junctions or contacts under about 4 mm, the reveal sweep has no failure in three bodies, and the phone sizes are clean.

**The measurement toolkit lives in the repository** (`tests/qa/`, read `tests/qa/README.md`; ADR-062).
- `shot.cjs`: named interface states, "covered" controls and overlapping text, console errors.
- `metrics.cjs`: rendered text size, WCAG contrast against the painted background, effective touch areas.
- `reveal.cjs`: no finer structure shows on open; all of the busiest parent's children show on focus.
- `geometry.ts`: non-finite vertices, each organ's glass margin and pairwise penetration depth, about 8 s per body.
- `common.cjs`: a two-browser lock, the stubbed HMR socket, boot and the state tokens.

The scratch tools of the earlier rounds were lost with a replaced container, which is why these are committed. None of them runs in CI or under vitest. "X in skull" rows of `geometry.ts` are the skull's SOLID envelope holding the brain, eyes, ears and nose: anatomy, not a defect. Two faults this note first carried were fixed in round 4: `geometry.ts` now calls the renderer's own displacement function (`fieldForBody`, `displaceOrganVertices`), and `shot.cjs` names layers as state tokens (`bones`, `muscles`, `vessels`, `glassoff`, `f40`, e.g. `f40+muscles`).

**Organs press on one another instead of passing through** (ADR-063).

*Thorax.*
- The lungs are cut by the heart's own shape grown 8 mm (`heartMassLocal`, `heartCavity` in `src/render/anatomy/paths.ts`), which gives the left lung its cardiac notch. The heart had sat 33 mm inside it.
- The trachea follows `TRACHEA_CENTRELINE` to `CARINA` (0, 0.254, -0.0185). Nothing above y 0.30 moved.
- The thoracic oesophagus follows `OESOPHAGUS_PATH` behind the left atrium. It is flattened front to back there by `OESOPHAGUS_FLATTEN` (0.55–0.6, a display choice sized to the room). The bolus, `AirwayCue.ts` and the breast hormone anchors follow these paths.
- The female breasts are draped onto the chest wall from the hand-held table `CHEST_WALL_FRONT_MM` (`breastDrape`).
- A shoulder landmark row `[0.176, 0.269, -0.015, 'x']` in `organSamples.ts` holds the glass out after the heart cut.

*Head and neck.*
- The skull's solid shell had a blind foramen-magnum pit inside the medulla; its roof is now at scene y 0.3856. Its orbit cones end at skull-local z 0.0255, and `ORAL_CAVITY_PROXY` is carved from it.
- The pharynx's top is at scene y 0.4195 (`BODY_Y1` 0.394, `PROFILE_TOP` 0.4). The auditory tube opens 0.61 mm from its lateral wall.
- The submandibular and sublingual glands lie lateral to the larynx. The sternothyroid passes in front of the thyroid lobe.
- The thyroid's isthmus is 4 mm forward and its lobes 2 mm out. The thymus is 3 mm forward. The nasal cavity's frontal sinus (`FRONTAL_SINUS_Y`) and olfactory roof are lower.
- The diaphragm's dome is lifted by a GENERATED table, `LIFT_MM10` (11 × 19), fitted to the liver and stomach the way `FLOOR_MM` is fitted to the brain. Its crura follow `crusPath` to `SPINE_FACE_Z` (hand-held, measured); the old crura ran through the vertebral canal.

*Upper abdomen.*
- The stomach is 12–18 mm further forward and its lower body 10–16 mm higher; the cardia and the pylorus did not move.
- The pancreas has `layoutOffset` z +0.012. The transverse colon hangs lower; the splenic flexure (-0.088, -0.013, -0.016) stays higher and more posterior than the hepatic one. The adrenals moved up 4–5 mm onto the kidneys.
- Contacts are pressed in by `seenFrom` / `pressedBy` in `models.ts`, with a 0.8 mm display gap:
  - the liver by the stomach, the right kidney, the right adrenal and the gallbladder;
  - the spleen by the stomach and the left kidney;
  - the pancreas by the stomach, the left kidney, the spleen and the duodenum.

*Pelvis.*
- The bladder's lower half is compressed (`bladderFloorWarp`), so its floor rests on the prostate and its neck enters the gland about 3 mm. The bladder is about a fifth smaller.
- The ampullae and the seminal vesicles lie behind the bladder, and the sigmoid's end and the lower rectum moved back.
- The male external urethral sphincter is pushed out of the penis and the prostate.
- Gluteus maximus arches over the sacrum (`GMAX_ARCH_M` 0.028, a display choice).

**Pregnancy moves every soft structure through ONE fold-free field** (ADR-064; `src/render/anatomy/pregnancyDisplacement.ts`, `tests/render/pregnancy-displacement.test.ts`, 12 tests).
- It is one radial map from a source low and back inside the uterus. Its reach is shortened for rays pointing backward, down, sideways and a little up (`REACH_UP` 2.1, `REACH_LOWEST_Y` 0.07), and a neck sphere clears the lower segment.
- `OrganSet` applies it to every organ except the bones, the uterus and the fetus: the muscles, kidneys and spleen included, within a 2.5 ms-per-frame budget. The vessel and nerve overlays apply the same field in their vertex shaders (`displaceArray`, the GLSL chunk), and the hormone overlay displaces its anchors.
- **Why one field:** a continuous injective map applied to everything cannot make two shapes overlap that did not overlap before. The earlier version moved a LIST of organs into the ones it did not move: at 40 weeks the diaphragm sat 34 mm inside the right lung and the stomach 17 mm inside the heart.
- At 28 and 40 weeks the pairs more than 0.5 mm deeper than in the non-pregnant body went from 46 and 49 to 0 and 0. What remains at 40 weeks is junctions (the ureters in the bladder wall 9.0 mm, the oesophagus at the cardia 6.9, the cervix in the vault 5.6) and contacts of 3.8 mm or less.
- The tests check the Jacobian on a 3D grid, order along 288 rays, no backward push and no push down. They also check the cited fundal heights, the uterus out of the bony pelvis, and the non-pregnant uterus resting on the bladder.
- Every magnitude comes from the model's own uterus. The diaphragm rises 28 mm at term, against 1.5–4 cm (LoMauro et al. 2019) and about 5 cm (LoMauro and Aliverti 2015), which serve as cross-checks only.
- A week change costs a median 16 ms (25 ms at worst) on the main thread, with the muscles on. The vessels and nerves cost nothing there.

**Phone layout** (ADR-065).
- `ConditionStack.tsx` measures the free room for the alarm tags (below the HUD, beside any open sheet or card, above the bottom bar, clear of the brain scan). It shows the most severe first, then a "+N more" chip in the colour of the worst hidden alarm, which opens a scrollable "All conditions" list. No alarm is hidden by CSS any more. The tags used to run over the disclaimer footer on a landscape phone and over a sheet's Close button on a small one.
- On short landscape screens:
  - the Layers chip comes first in the DOM, so its popover opens upward and the chip stays put;
  - the popover has two columns;
  - the legends sit in the dock row;
  - the menu folds the HUD's rows;
  - the brain scan is 84 px.
- `--pad-limit` keeps the defibrillator pads above their card. `--ink-on-accent` is the text colour on accent tiles (the drug-group letters were 4.34:1).
- Measured after (18 states each): 844×390, 360×740 and 390×844 are clean (covered 0, textHit 0, no console errors), and the metrics at 360×740 and 844×390 read 0 / 0 / 0. On a 1440×900 drug page, the quick-dose row's lower edge sits under the pinned Give bar at the first scroll position; it scrolls and is accepted.

**Traps from these rounds.**
- More hand-held or generated tables must follow what they were fitted to:
  - `LIFT_MM10` follows the liver and stomach;
  - `CHEST_WALL_FRONT_MM` follows the chest-wall muscles and the ribs;
  - `heartMassLocal` follows `heart()`;
  - the penis and prostate fields are copied by hand into `shells/pelvic_floor_muscles.ts`, because an import would make a cycle.
- Never move a LIST of organs out of a growing one: apply one field to everything soft, and measure against the bones, which do not move.
- The diaphragm's breathing display offset used to move only the diaphragm, so over a breath it dipped up to 16 mm into the still liver and stomach. Since round 4 the liver, gallbladder, stomach and spleen ride the same offset; the kidneys and the vessel overlay do not.

## State as of 2026-12-11 (audit round 4 and the lymphatic system)

Decisions are ADR-066 to ADR-068; stated limits are section 24 of `docs/MODEL_LIMITATIONS.md`.

**The lymphatic system is a layer** (ADR-066). The Lymph row of the Layers control (after Muscles; "Show lymphatic system") shows one layer organ, `lymphatics` (`layer: 'lymph'`, axial, 56 parts).
- *Node groups:* cervical, axillary, mediastinal and hilar, para-aortic, mesenteric, iliac and inguinal, with their nodes as children.
- *Vessels:* the jugular, subclavian, bronchomediastinal, intestinal and lumbar trunks, the cisterna chyli, the thoracic duct and the right lymphatic duct.
- *Magnified schematic:* one lymph node (capsule, afferent vessels, sinuses, follicles with germinal centres, paracortex, medulla, hilum), floating beside the inguinal group and not at true size or place.

The lymphoid organs it joins already lived in other atlases (spleen, thymus, tonsils, Peyer's patches, appendix) and are not duplicated.

Its placement:
- The thoracic and right lymphatic ducts end on the jugular centrelines (0 mm). The overlay has no subclavian vein, so the "venous angle" is the lowest jugular sample lateral to the trachea.
- The cisterna chyli lies between L1 and L2 against the column front (`columnFront` in the shell, because `bodyFrontAt` covers C1–T3 only).
- The axillary nodes sit in the free axillary fossa, because the overlay's axillary vessels run through the lung and ribs.
- No lymph structure lies deeper than 0.3 mm in any closed shell.

Its drives are display only (GH14 for the mechanisms): the node groups follow `immune`, and the duct flow (`src/render/lymph/LymphFlow.ts`, pale droplets toward the venous angles, frozen under reduced motion) follows `exertion`.

Its plumbing:
- `LAYER_BUDGET.lymph` 24,000 (measured 19,584). The registry holds 51 organs.
- The share-link whitelist gains `lymph`.
- The chip counts seven layers a visitor can add.
- `tests/render/lymphatics.test.ts` (7 tests); the containment test covers the lymph layer.

**The pregnancy field reaches an opened organ's interior** (ADR-064). `OrganDetail` displaces every part and stream path of an opened organ by the same field (`displaceOrganVertices`): a new interior at build, a cached one on activation, a week change within the 2.5 ms-per-frame budget. Base vertices are copied only when a field first touches a part, so non-pregnant geometry is never written. At 40 weeks the liver's part vertices outside its own displaced shell went from 65.5 % to 0.3 % (0.3 % when not pregnant). `OrganSet` and `tests/qa/geometry.ts` call the same exported `fieldForBody` and `displaceOrganVertices`, so the tool measures exactly what is drawn: its output equals the probe it replaced, pair for pair.

**The organs under the diaphragm ride the breath** (ADR-067). The diaphragm, liver, gallbladder, stomach and spleen share ONE rigid display offset in `Viewer.applySnapshotToScene`: the diaphragm's 16 mm, a display amplitude. Their contact therefore holds through the breath (0.0000 mm difference). The kidneys are not carried, because no excursion ratio was found to cite. Reduced motion zeroes all five.

**The phone frames the whole body** (ADR-068). On portrait screens (aspect under 0.55), `OrbitRig.setHomeFraming(yMin, yMax, insetTop, insetBottom)` fits the body's measured extent into the strip between the HUD's measured rects and the bottom bar. The extent comes from every drawn organ's geometry, so the bones and muscles count when on. The head and the HUD now overlap by 0 px² at 390×844, 360×740 and 430×932, with or without the layers (9,460 px² before at 390×844). The desktop camera distance is unchanged (3.2242).

**Vessels.** The left gastric artery's end now lies on the lesser curvature, 0.48 mm outside the stomach; it was 20.2 mm inside.

**Traps from this round.**
- A layer organ with `axial` gets the exploded-stack warp, but the vessel overlay does not. A structure placed by sampling the vessel centrelines and THEN warped lands up to 25 mm off the drawn vessels in the abdomen. The lymph nodes have this fault; it is being fixed.
- `tests/qa/common.cjs`'s `organ_lymphatics` used to toggle the wrong layer, and there was no `lymph` token. Use an `EACH` hook until it is fixed.

## Docs worth reading, when relevant

`docs/DECISIONS.md` (68 ADRs — the reasoning behind every non-obvious choice) · `docs/MODEL_LIMITATIONS.md` (what the model does *not* do; §15 is the tone for any new limitation) · `docs/MISSING_CONSTANTS.md` (generated; every unsourced field and every adjudicated data disagreement) · `docs/VISUAL_AUDIT.md` (the reference frames the renderer is calibrated against).
