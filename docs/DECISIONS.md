# DECISIONS — architecture decision record

Each entry records a decision, the alternatives that were rejected, and why. Where a
decision departs from `CORPUS_MASTER_PROMPT.md`, that is stated explicitly and the
reasoning is given, per spec §13: *"If something in this spec is wrong,
physiologically or technically, say so and propose the correction."*

---

## ADR-001 — Four strictly separated layers, enforced by ESLint from day one

**Decision.** `src/sim` is pure TypeScript with no `three`, no React, no DOM, no
stylesheets. `src/render` reads snapshots and never writes simulation state.
`src/ui` dispatches intents and never touches the WebGL canvas. `src/data` has zero
logic. The boundaries are enforced by `no-restricted-imports` overrides in
`.eslintrc.cjs`, added before the first module was written.

**Rejected:** enforcing by convention and review. Layer violations are not
discovered, they are *accumulated* — one `import * as THREE` in a physiology file
and the simulation can no longer run headlessly, which silently deletes the
determinism test, the homeostasis test and the pharmacology golden tests along with
it. The rule is cheap; retrofitting it is not.

**Consequence.** `Math.random` and `Date.now` are also banned inside `src/sim` by
`no-restricted-properties`, because either one makes the run non-reproducible.

---

## ADR-002 — Multiply-blend Beer–Lambert absorption instead of OIT

**Decision.** Organs render in two commutative buckets: absorption shells with
`blendSrc: DstColorFactor, blendDst: ZeroFactor` (multiply), and fresnel rims with
additive blending. Both have `depthWrite` and `depthTest` off. No render targets, no
composite pass, no sorting.

**Rejected:** weighted-blended OIT, depth peeling, sorted alpha. All three solve a
problem this aesthetic does not have. The reference look is *tinted glass on a
bright backdrop*: the tissue is darker than the background and overlaps get more
saturated, which is absorption, not emission. Absorption is multiplication,
multiplication is commutative, and therefore the compositing is **exactly**
order-independent rather than approximately so. Per-channel transmittance
`T = exp(−σd)` composited by multiplication gives `T₁·T₂·…·Tₙ = exp(−Σσᵢdᵢ)`, so the
product *is* Beer–Lambert integrated through the whole stack.

**Evidence it is the right reading of the reference.** `docs/VISUAL_AUDIT.md` §2
measures the background at three overlap depths: one layer, two layers and four
layers give per-layer ratios that are constant under *multiplication*, not under
addition. The absorption density in `OrganSet.ts` is calibrated against those three
measurements and reproduces all three.

**What the tests actually guarantee.** `tests/render/order-independence.test.ts`
rasterises the real organ geometry on the CPU with three's `Raycaster`, shuffles the
organ order with a seeded PRNG, and asserts the framebuffers are bit-identical at 8
bits per channel and agree to 1e-12 in float64. Exact float64 equality is *not*
asserted, because floating-point multiplication is commutative but not associative;
claiming otherwise would be claiming something untrue of IEEE-754.

**Correction discovered by that test.** Order independence holds **per bucket**.
Multiplication does not commute with addition, so the boundary between bucket 1 and
bucket 2 is the one ordering that matters. The first version of the test interleaved
an absorption and a rim fragment per hit and failed with a 0.42 discrepancy. The
renderer was always correct — every shell is at `renderOrder` 10 and every rim at 20
— but the distinction is now explicit in `shaderMath.ts`, and a test asserts that
interleaving *does* differ, so "order-independent" can never be read as "order never
matters".

---

## ADR-003 — The ECG oscillator sub-steps at dt/5, not dt/4

**Departs from spec §4.1**, which suggests `dt/4`.

**Decision.** `ECG_SUBSTEPS = 5`, giving an internal rate of 500 Hz, and the 250 Hz
waveform ring is tapped every second sub-step.

**Why.** `dt/4` gives 400 Hz internally, and 400 Hz does not divide evenly into the
250 Hz output the spec also requires — every output sample would land on a
resampling boundary with sub-sample jitter. `dt/5` is both *finer* than the spec asks
and makes the output an exact 2:1 decimation. `tests/sim/waveforms.test.ts` asserts
the tap emits exactly `seconds × 250` samples.

---

## ADR-004 — The circulation is sub-stepped at dt/5 as well

**Decision.** `CV_SUBSTEPS = 5` inside the fixed 10 ms physiology step.

**Why.** The mitral and tricuspid time constant is `R_valve × atrial compliance` ≈
24 ms. Forward Euler at 10 ms sits at the edge of stability for that, and a valve
that rings is a valve that produces a wrong stroke volume. This is an integration
detail *inside* the spec's fixed timestep; the contract with the rest of the system
is unchanged.

**Bonus.** The sub-step grid is shared with the ECG, so the 250 Hz arterial pressure
channel gets a real pulse contour rather than one value held for 10 ms.

---

## ADR-005 — The reference's "health %" becomes SpO₂

**Departs from the reference product, not from the spec.**

The reference HUD's first row shows a percentage (`69.4 %`, `61.5 %`, `65.4 %`) that
is not ejection fraction — EF appears separately on the same screen — and that
degrades far more slowly than EF during arrest. It reads as a composite "health
score" with no stated definition.

**Decision.** That row shows **SpO₂**, which is a real, computed, single-number
readout.

**Why.** Spec §0.4 forbids inventing a physiological number. A composite index with
no definition is exactly that, and it would be the *first* number a user reads.

---

## ADR-006 — The receptor panel sorts by live occupancy

**Follows spec §8.5 over the reference.** The reference sorts by target class (TAAR
at 65 % occupancy sits below DAT at 5 %). Occupancy-descending puts the thing that
is happening at the top, which is more useful and does not change the look. A 500 ms
transform transition makes rows slide rather than teleport.

---

## ADR-007 — `ec50Occupancy` encodes receptor reserve

**Decision.** The occupancy at which a receptor's downstream effect is half-maximal
is a few per cent for heavily amplified GPCRs, not 0.5. `baselineTone` is on the same
scale.

**Why this is not a fudge.** GtoPdb publishes *binding* affinities. For amplified
GPCR signalling those are not functional potencies: adrenaline's β1 binding Ki is
4467 nM while its functional EC₅₀ for inotropy is nanomolar, because occupying a few
per cent of the receptors saturates the response. That is receptor reserve
(Goodman & Gilman ch. 3; Rang & Dale ch. 2, "spare receptors").

**What it looked like when this was wrong.** 1 mg of intravenous adrenaline — a
cardiac-arrest dose — moved systolic pressure by nine millimetres of mercury.

**Why `baselineTone` had to move with it.** Resting plasma noradrenaline is about
1–2 nM against a micromolar β1 Ki, so resting occupancy really is fractions of a per
cent. Keeping it there is also what lets a pure antagonist do anything at all: a
β-blocker has a resting effect precisely because there is a small resting occupancy
for it to displace.

---

## ADR-008 — Central receptor effects are gated by blood–brain barrier access

**Decision.** Each receptor declares a `centralFraction`; each drug carries a
`bbbPenetration` derived from the Pulse substance table's logP. A ligand's
contribution to a receptor's activation is scaled by
`1 − centralFraction × (1 − bbbPenetration)`.

**Why.** α2 has opposite effects depending on location: central presynaptic α2 causes
sympatholysis and sedation, peripheral postsynaptic α2 causes vasoconstriction.
Circulating catecholamines do not cross the blood–brain barrier, so modelling α2 as
one receptor with the central effect made intravenous adrenaline produce central
sympatholysis that cancelled its own pressor response.

**Honesty about the mapping.** `penetration = clamp((logP + 1) / 4)` is a coarse
monotone rule, not a measured permeability, and every emitted value says so. A drug
with no logP gets full access rather than a silent assumption of exclusion, and the
gap is listed in `MISSING_CONSTANTS.md`.

---

## ADR-009 — CPR is a thoracic pump, not a scripted stroke volume

**Decision.** Each compression raises intrathoracic pressure; blood moves through
the valve equations that already exist. Compression rate, volume status and vascular
tone therefore all feed into the output.

**Two corrections this forced.**

1. The compression pressure is applied to the intrathoracic *great vessels* as well
   as to the heart, at `cprArterialTransmission` and `cprVenousTransmission`. Applying
   it to the heart alone made CPR an implausibly good pump — a coronary perfusion
   pressure of 69 mmHg, about four times what optimal manual compressions achieve.

2. Coronary perfusion pressure is computed from the per-beat **minimum** of both
   aortic *and* right atrial pressure. Using a per-beat aortic minimum against an
   instantaneous right atrial pressure gave wildly swinging and even negative values,
   because a compression raises right atrial pressure by the full intrathoracic
   pressure at that instant. Coronary flow happens *between* compressions; the
   clinically measured quantity is diastolic-to-diastolic.

**Unit correction in the spec's own figure.** Spec §9 says compressions inject "a
stroke volume ≈ 25–30 % of normal". The well-supported figure is 25–30 % of normal
cardiac **output**. At 110 compressions per minute against a resting 66 beats per
minute, that is about 13 mL per compression — 17 % of a normal 78 mL stroke volume.
Reading it as 27 % of stroke volume doubles the delivered flow and produces coronary
pressures no manual CPR achieves. `tests/sim/arrest.test.ts` pins the output figure
and says why.

---

## ADR-010 — VF quivers, it does not pump

**Decision.** `mechanicalGain('vfib') = 0.004`.

**Why so small.** Fibrillating myocardium is not weakly contracting myocardium; it
is contracting out of phase with itself, so regional shortening cancels and chamber
volume barely changes. That distinction matters numerically, because *any* periodic
elastance swing against competent valves pumps — it is exactly how the CPR thoracic
pump works. At the initial value of 0.03 the model produced 0.86 L/min of cardiac
output in ventricular fibrillation, which is more than some patients have in
cardiogenic shock.

---

## ADR-011 — An interstitial compartment, added because a test demanded it

**Decision.** `src/sim/systems/fluids.ts` models an interstitial reservoir that
exchanges with plasma over a 30 min time constant, with obligate intake balancing
obligate output at baseline.

**Why it exists.** The 24-hour homeostasis test showed circulating volume falling
from 5000 mL to 3949 mL over a simulated day. The cause was not an integrator bug:
the kidney was correctly removing 1.4 L of urine and nothing was putting any water
back. The body was accurately dying of thirst.

**Why this is the right fix rather than a correction factor.** Plasma volume in a
real body is defended by the interstitium. Adding the compartment that prevents the
drift in reality also buys transcapillary refill after haemorrhage and a mechanism
for diuretic-induced hypovolaemia, both of which are now tested.

**Approximation, stated.** The body drinks to thirst rather than on a schedule:
obligate intake is a constant that matches obligate output at baseline.

---

## ADR-012 — Temperature is defended, not merely equilibrated

**Decision.** Heat loss scales with `1 + regulatoryGain × (T − 37)`, and the loss
coefficient is solved so 37.0 °C is an exact steady state.

**Why.** With a fixed loss coefficient the model has an equilibrium but no *set
point*: core temperature settled at 36.0 °C and drifted 0.6 °C across a simulated
day. A real body sweats above the set point and vasoconstricts below it. Adding the
proportional term is both more correct and what makes the 24-hour test pass.

---

## ADR-013 — ChEMBL was attempted and is not used

Spec §5.6 names ChEMBL as the secondary affinity source when GtoPdb is thin. It was
tried: `https://www.ebi.ac.uk/chembl/api/data/...` returned HTTP 500 for both the
molecule search and the activity endpoints at build time. Rather than ship an
adapter that is always skipped, the pipeline uses GtoPdb (Tier 1) plus the Pulse
pharmacodynamic block (Tier 2) — which is precisely what spec §5.6 says Pulse is
for — and `MISSING_CONSTANTS.md` records which receptor-level affinities are absent
as a result.

---

## ADR-014 — The Pulse PD block fills the gaps GtoPdb leaves, without double counting

**Decision.** A Pulse `EC50` + modifier block is applied **only** for effect targets
that the drug's own receptors do not already reach. `coveredTargets` is computed once
at load.

**Why it is needed.** GtoPdb publishes no GABA-A affinity for propofol or midazolam.
Without the Pulse block, two of the most important drugs in the set would do nothing
at all — and inventing a Ki is forbidden.

**Two translations, both approximations, both named.** Pulse modifies systolic and
diastolic pressure directly because its model exposes them as targets; ours computes
them from a circuit, so the mean modifier is routed to systemic resistance and the
pulse-pressure component to contractility. Recorded in `MODEL_LIMITATIONS.md`.

---

## ADR-015 — The tone curve is a highlight roll-off, not ACES

**Departs from spec §6.6**, which says "ACES-ish tone map".

**Decision.** An identity below 0.86 linear and a smooth shoulder above it.

**Why.** ACES compresses highlights hard, and this entire composition *lives* in the
highlights: the background is 0.86 linear and the tissue only a little below it.
Running it through ACES collapsed a 13 % transmittance difference into five 8-bit
levels and the body nearly vanished. This was found by screenshotting the running
app, not by reasoning.

**Related.** `OutputPass` was removed. The dither pass does its own linear-to-display
conversion; `OutputPass` after it applied a second sRGB encode and washed the frame
out.

---

## ADR-016 — No new dependencies, including for XLSX and ZIP

The Pulse substance table ships as `data/Data.xlsx`. Rather than add a spreadsheet
library, `tools/ingest/xlsx.ts` reads it directly: an .xlsx is a ZIP of XML and Node
already has raw-deflate in `zlib`.

**The subtlety worth recording**, because it silently corrupts data rather than
failing: a worksheet is full of self-closing cells (`<c r="AM8" s="89"/>`). A naive
`/<c r="..."[^>]*>(.*?)<\/c>/` regex skips past them and attributes a later cell's
value to an earlier cell's address, shifting entire columns. The first reconnaissance
pass hit exactly this and reported epinephrine's molar mass as 712.

Only `@types/node` was added beyond the §2 stack, and only as a build-time type
dependency for `tools/`.

---

## ADR-017 — `generatedAt` records the upstream version, not a timestamp

Spec §5.6 requires re-running the pipeline to be idempotent and to diff cleanly
against the committed `data/*.json`. A timestamp would make every run produce a diff
and would destroy the only signal that matters, which is whether the upstream data
changed. The GtoPdb version string is recorded instead.

---

## ADR-018 — Drug data is curated *input* to the pipeline, not pipeline *output*, where it must be

Spec §5.6 is emphatic that the pipeline is the deliverable. It is: `tools/ingest/`
fetches, normalises, merges and emits with per-field provenance, and `data/*.json`
is regenerated from scratch by `npm run ingest`.

Two of its inputs are hand-written, and could not be otherwise:

- `receptor_registry.ts` — the effect vectors. GtoPdb can tell you that a ligand
  binds β1 and how tightly. It cannot tell you that β1 occupancy raises cardiac
  contractility, because that is physiology, not a binding assay. Each vector carries
  a textbook citation.
- `pk_literature.ts` — compartmental volumes. Pulse is a PBPK engine and uses tissue
  partition coefficients, so it has no `V1`. Each entry states the quantity, the
  citation, and for a derived value exactly how it was derived.

Both are inputs in the same sense that a target list is an input. Neither contains a
number without a citation.

---

## ADR-019 — Preset doses are a structural guardrail, not a UI convention

There is no dose input field anywhere in the application, and the worker **rejects**
an `ADMINISTER` intent whose amount is not a declared preset for that drug and route
(`engine.ts`, asserted in `tests/pharma/pharmacology.test.ts`). You cannot type a
mg/kg figure into CORPUS because there is nowhere to type one and nothing would
accept it if there were.

---

## ADR-020 — Tests assert against the literature, not against the engine

The pharmacology golden tests check each drug's terminal half-life against the range
its own cited sources give. A drug that cannot reproduce its own citation fails the
build. That is the difference between a model that is self-consistent and one that is
right.

The same principle produced the three-compartment terminal half-life solver: the
two-compartment quadratic gave fentanyl 53 minutes against a published 3–8 hours,
because the slow peripheral compartment is exactly what produces the long tail.

---

## ADR-021 — A Pulse ventilation modifier acts on drive, not on breathing pattern

**Decision.** Pulse's `RespirationRateModifier` and `TidalVolumeModifier` are combined
into a single modifier on `resp.drive`. `bronchodilation` and `neuromuscularBlock`
stay on `resp.tidalVolume`.

**Why.** `resp.rate` and `resp.tidalVolume` are applied where ventilatory drive is
split into a rate and a depth — *downstream* of the chemoreceptor loop. Push on them
and the loop simply undoes it: rate falls, alveolar ventilation falls, PaCO₂ rises, the
central chemoreceptor raises drive, and the rate returns to where it started. Measured
result before the fix: 2 mg of midazolam produced a respiratory trace byte-for-byte
identical to giving nothing, with a −0.17 modifier sitting on the bus the whole time.
Midazolam is the only drug in the set with no receptor targets at all, so it had no
other path to physiology and was, in effect, an inert button.

**The rule is central drive versus mechanical capacity**, and the receptor data already
followed it — `mu` pushes `resp.drive` −0.85 and `gabaa` −0.45, while `beta2`, `m3` and
`h1`, which really are airway calibre, push `resp.tidalVolume`. The Pulse bridge was the
only place that disagreed. A bronchodilator changes airway calibre and a paralytic
changes whether the muscles can answer the drive — a paralysed patient has enormous
drive and no ventilation — so routing either through drive would model them backwards.

**No number was invented.** Minute ventilation is rate × depth, so a drug that
multiplies rate by (1+a) and depth by (1+b) multiplies ventilation by (1+a)(1+b). That
product is the drive modifier, derived from Pulse's own two figures. The model's
existing 0.55/0.45 exponents split it back into a rate and a depth.

**ADR-014 still applies and does the rest of the work.** Because the modifier now lands
on `resp.drive`, the `coveredTargets` check excludes it for every drug whose receptors
already reach drive — fentanyl, morphine and naloxone through `mu`, propofol through its
cited direct effect. Those four are unchanged. The fix reaches exactly the drug that
needed it.

**What it looks like now.** Depressing drive does not abolish the chemoreflex, which is
the physiologically important part: ventilation still settles where it must to clear
metabolic CO₂, but it settles at a higher PaCO₂. Hypercapnia, not a stopped clock, is
the signature of opioid and benzodiazepine respiratory depression, and it is what
`tests/sim/integrity.test.ts` now asserts — against a no-drug control run, because
breathing has a natural ripple of a few per cent and a bare threshold would be either
too loose to catch a real effect or too tight to survive noise.

---

## ADR-022 — The engine settles into its own resting state before t = 0

**Decision.** `Engine` starts from a state obtained by running the model 30 simulated
seconds from `createInitialState` and winding the clock back to zero. The result is
computed once per process, on a fixed seed, and cloned for every engine.

**Why.** `createInitialState` writes down a *plausible* resting body — 72 bpm, 92 mmHg,
both reflex limbs at 0.5 — but not this model's own equilibrium. The baroreflex afferent
is a sigmoid, so a pulsating pressure does not average to the sigmoid of the mean, and
the true fixed point sits nearer 66 bpm at 94 mmHg. Started off it, the loop had to
travel, and with a pure transport delay and a 7 s sympathetic lag it overshot badly:
heart rate fell to 41 bpm within four seconds, mean pressure reached 108 mmHg, and the
rhythm classifier reported **sinus bradycardia**. Every session opened on a bradycardia
alarm made entirely of startup transient, and every test read its "resting" baseline off
the same swinging number.

**Why not just write 66 bpm into the initial state.** Because 66 is not a number anyone
measured. It is an *output* of constants that already carry citations, and hard-coding it
would smuggle an uncited physiological constant into `state.ts` on the authority of a
debugger. Deriving it at runtime keeps the provenance rule intact. This is the same
reasoning as ADR-018: curated input stays input, and anything the model can compute, the
model computes.

**The fixed settle seed is not cosmetic.** A cache filled by whichever engine happened to
be constructed first would make the resting state depend on test ordering — exactly the
silent non-determinism this engine exists to rule out. Noise after t = 0 is driven by the
caller's own seed as usual.

**Cost.** 30 s of warm-up is about 460 ms, which is why it is cached rather than run per
engine; a single test file builds dozens. `structuredClone` round-trips `SimState`
bit-exactly, verified by evolving an original and a clone in lockstep.

---

## ADR-023 — A drug whose principal action has no Ki gets a cited direct effect, not a guessed Ki

**Decision.** Metoclopramide carries a cited `gi.motility` direct effect. Its D2 affinity
is not invented.

**The bug it fixes.** The `d2` receptor in this model already carries `gi.motility` −0.3,
so D2 blockade *is* the prokinetic path and it was wired correctly the whole time. But
GtoPdb publishes no human D2 affinity for metoclopramide, so that target was dropped at
ingestion and the only surviving target was 5-HT₃ at 596 nM — which is constipating.
The drug was therefore modelled **backwards**: a behavioural sweep measured 10 mg given
with a meal in the stomach leaving *more* in it than no drug at all, when accelerating
gastric emptying is its principal clinical use.

**Why not add the Ki.** Because nobody measured it, and inventing one would put a
fabricated number into the receptor panel where every other number is sourced. A direct
effect is the honest shape: it is labelled as a calibrated gain rather than an affinity,
it carries the label citation, and `targetsNote` says in the interface why the receptor
panel shows only 5-HT₃ for this drug. This is the same judgement as the propofol apnoea
effect (see the manifest) — Pulse had propofol's respiratory modifier *positive*, so an
induction agent did not stop anyone breathing until a cited direct effect was added.

**The general rule.** A missing number is allowed to make a drug do *less*. It is not
allowed to make a drug do the *opposite*. When the only surviving mechanism points the
wrong way, the model is not merely incomplete, it is teaching something false, and that
is worth a labelled approximation.

**How it was found.** Not by a test. `tests/sim/inert-sweep.ts` gives every drug its
first declared preset and measures whether any signal moves against a no-drug control.
Nothing in the data was wrong — every field populated, every citation resolving — and
the drug still did the opposite of the right thing. That class of bug is only visible
from behaviour.

---

## ADR-024 — Cerebral flow follows perfusion pressure, and the chemoreflex saturates

**The symptom.** A body in cardiac arrest went on breathing — twelve breaths a minute at
a normal tidal volume, indefinitely, with no pulse. A simulator that shows a pulseless
patient ventilating calmly teaches the most important recognition cue in an arrest
backwards: "not breathing normally" is a criterion for starting CPR.

**Three defects, stacked.** Each was invisible on its own and none would have been caught
by a data check.

1. **Respiratory drive had no perfusion term.** `r.driveScale` existed in the state,
   was initialised to 1, was read in exactly the right place, and was never written by
   anything in the codebase — a hook left for this job and never connected. Now driven
   from cerebral perfusion using the cited syncope threshold the neuro system already
   uses, so no new constant. Keyed to perfusion rather than to `rhythm === 'asystole'`,
   because profound shock fails the same way by the same route.

2. **The chemoreflex was unbounded**, and this is why the gate alone did nothing. Both
   limbs were linear ramps, so a PaCO₂ of 52 manufactured 30 L/min of drive and the two
   together could ask for more than fifty. *An unbounded reflex cannot be overcome by
   anything multiplicative* — not a drug, not a perfusion gate — because whatever
   fraction you multiply by, the reflex climbs until the product is back at baseline.
   Drive was being scaled by 0.14 and the reflex was generating fifty. Now a saturating
   hyperbola against a cited ceiling, so the slope near the origin is still the published
   one: it bends, it does not corner.

3. **Cerebral flow was computed from arterial pressure, not perfusion pressure.** This
   was the root cause. Flow through any bed is driven by the pressure *difference* across
   it. In arrest the arterial pressure decays *toward* the venous pressure, so the
   gradient collapses while the absolute number is still 12 mmHg — which left cerebral
   flow at 7.5 % of normal, enough to sustain a normal respiratory rate once the
   unbounded reflex was multiplied through it. As a gradient it is 0.6 %. This model has
   no intracranial pressure, so central venous pressure is the proxy, and the comment
   says so.

**CO₂ narcosis came with it.** The stimulant and the narcotic are the same molecule at
different tensions. Without the narcotic limb the model says the more CO₂ you retain the
harder you breathe, for ever, which gets the endgame of any hypercapnic respiratory
failure wrong. Cited to GH14: depression begins near 80 mmHg, drive is gone by 120.

**Measured, arrest at t = 30 s:**

| | before | after |
|---|---|---|
| cerebral perfusion pressure | (not computed) | 88 → 3.2 mmHg |
| cerebral flow fraction | 0.075 | 0.006 |
| respiratory rate | 11.6 /min | 1.7 /min |
| tidal volume | 487 mL | 103 mL |
| PaCO₂ | 43.9 | 107 |

Slow and shallow, which is what agonal respiration is — rather than the calm twelve a
minute it showed before.

**What is still not right.** The gasping plateaus rather than ceasing; real agonal
respiration fades over minutes and stops. Recorded in `MODEL_LIMITATIONS.md`.

## ADR-025 — A receptor declares how a drug's occupancy becomes activation

**Cited from `pd.ts` and the registries since it was introduced, and written down here
on 2026-09-25 because it never had been.** Every receptor carries an `activationModel`,
and the same occupancy means three different things under the three values:

1. **`endogenous-agonist`** — the receptor has a resting tone from its own ligand.
   Occupancy displaces that tone, and a bound ligand contributes `max(0, IA)` of full
   activation, where `intrinsicActivity` is efficacy relative to the endogenous agonist.
2. **`transporter`** — the readout is synaptic transmitter. An inhibitor and a releaser
   both raise it, so both signs of IA point the same way.
3. **`inhibition`** — an enzyme or channel with no tone to displace. The effect vector
   is written for the INHIBITED state, and IA is a direction, not an efficacy.

Getting the model wrong inverts a drug, which is why it is the first field to get right
on a new entry.

**Amended 2026-09-25: the floor at zero is per bound receptor, not per receptor.** The
engine used to add `occupancy x IA` and clamp the total, so an inverse agonist (IA = -1)
subtracted a whole full-agonist unit for every receptor it held. At high occupancy that
is indistinguishable from the floor; at low occupancy it is wildly too strong: 12 % brain
H1 occupancy by cetirizine (the PET value) removed 80 % of histaminergic tone. A bound
receptor cannot signal below nothing, so it now removes exactly its own share of tone.
Five drugs changed (four antipsychotics at serotonin receptors, and cetirizine); the
antipsychotics kept their sedation ranking.

## ADR-026 — Blood-brain barrier penetration gates central EFFECTS, not receptors

**The symptom.** Glycopyrrolate, a quaternary amine given precisely because it stays out
of the brain, took as much consciousness away as atropine. Adrenaline sedated. A 10 mg
tablet of cetirizine, a non-sedating antihistamine, dropped consciousness to 0.35.

**Two defects.** Each drug had ONE access factor per receptor,
`1 - centralFraction x (1 - penetration)`, applied to every effect of that receptor - so
a drug that cannot cross kept a quarter of the central action and lost part of its
peripheral one. And for antagonists the factor was never applied at all, because the
tone a blocker displaces was computed from raw occupancy.

**The decision.** Every receptor effect carries a `central` flag, decided in
`tools/ingest/central_effects.ts` by target (sedation, arousal, anxiety, dependence,
seizure threshold, analgesia, respiratory drive) with explicit, argued exceptions where
the same target is central for one receptor and peripheral for another (alpha-2's fall in
resistance is brainstem sympatholysis; its insulin suppression is pancreatic). Central
effects see each ligand scaled by its penetration - including the tone it displaces -
and peripheral effects see it fully. `centralFraction` survives as a descriptive number.

**The cost.** Penetration data now matters more, and the physicochemical rule was wrong
for three more drugs, each overridden with its source: caffeine and theophylline cross
freely (labels: CSF approximates plasma), cetirizine barely does (PET: 12.6 % brain H1
occupancy at 10 mg, penetration derived as 0.14).

## ADR-027 — Slow loops are settled before t = 0, from the model's own equations

ADR-022's thirty-second warm-up settles the circulation, but two loops run on clocks of
tens of minutes to hours, and both booted out of equilibrium. The glucose–insulin loop
started at textbook basal values with hepatic output already flowing, so every body's
glucose climbed from 93 to 100 mg/dL in its first quarter hour. Cortisol started at its
daily mean at 08:00 and spent three hours climbing to the morning peak.

Both are now settled from the model's own equations rather than from typed-in numbers:
`settleGlucoseInsulin` runs `stepMetabolic` itself for twelve simulated hours with the
warmed-up effect vector frozen (so the settle cannot disagree with the step), and a
circadian hormone is seeded at the exact periodic steady state of a first-order pool
driven by a sinusoid - 17.3 µg/dL for cortisol at 08:00, which is where a 24-hour run
arrives on its own. Every hormone driver is also referenced to the model's own resting
value (osmolality, potassium), so a hormone at rest stays at the baseline its basal
secretion is solved for.

**What the 24-hour test found on the way.** The cortisol trough was being read as an
inflammatory stimulus: cortisol's anti-inflammatory effect was applied symmetrically, so
every afternoon a resting body ran a low fever, sweated, leaked plasma and was
tachycardic by 21:00. Suppression by excess is now applied only above baseline.

---

## ADR-028 — Organ interiors are data-driven atlases, and walls are glass

Selecting an organ used to show a shell with telemetry beside it. Every organ now has an
interior, and there are thirty of them, so a per-organ bespoke pipeline was never an option.

**The decision.** One atlas per organ (`src/data/anatomy/<atlas>.json`), with the same
fields everywhere: part id, label, summary, function, colour, a resting activity, a list of
weighted drives and a source. Geometry and animation sit in two render files per atlas
(`src/render/anatomy/atlas/<atlas>.parts.ts` builds the parts in a worker,
`<atlas>.detail.ts` supplies the flow streams and the per-frame animation) and
`OrganDetail.ts` shows them while the organ is selected. The Structures panel is generated
from the same JSON, so the text a person reads and the part they see cannot disagree. The two
kidneys share one atlas and so do the two adrenals; the uterus atlas is rebuilt per
gestational week. Part geometry is procedural and illustrative.

Any part with opacity below 0.98 is GLASS: it stops writing depth and is drawn after the
solid parts. Walls, capsules, lobes and lumen-bearing tubes are glass, and what they
contain is solid, so a chamber can be seen into and a stream seen inside it. Picking prefers
the nearest solid part through glass. Neighbouring organs recede while one is selected.
Stream particles are alpha-blended droplets, and arterial and venous colours come from one
shared ramp (`detail/blood.ts`) so no organ draws its own.

**Rejected.** Hand-writing each organ's panel: thirty copies of the same logic, each able
to drift from the model. Additive-blended particles: they were invisible on the pale page.
Depth-writing walls: they hid the very thing the interior exists to show. Traced anatomical
meshes: the repository deliberately has no binary assets (see `CREDITS.md`), so the
geometry is stated to be a drawing, and counts such as breast lobes or splenic follicles are
schematic.

## ADR-029 — Anatomy activity is a departure from the settled resting body

Each part's activity is `clamp01(rest + sum(weight x signal))`. If the signals were
absolute levels, a perfectly healthy resting body would light parts up, because a resting
body is not a body with every quantity at zero.

**The decision.** Signals are departures from the settled resting body. `captureAnatomyRest`
records them once at the end of the engine warm-up (ADR-022), so a resting part sits at its
JSON `rest` and anything above it means something happened. Cortisol is referenced to its
circadian expectation for the clock hour, as the hormone drivers were in ADR-027. Some
signals are legitimately non-zero at rest and are left so: night, bladder filling,
ADH and dehydration in a body that has not drunk, and the menstrual-cycle state.
`tests/sim/anatomy.test.ts` encodes this.

**Rejected.** Absolute signals with a per-part fudge: it hides, rather than states, what the
body is being compared with. Forcing every signal to zero at rest: it would erase real state
(it is night; the bladder is filling). **The cost.** The reference is the boot-time body
(male, 08:00), so a change of sex, a pregnancy or a cycle day reads its difference from that
body as activity. This is recorded in `docs/MODEL_LIMITATIONS.md` section 17.

## ADR-030 — The reproductive clock, `slowClockScale`, and a jump that is coherent

A menstrual cycle is a month and a pregnancy is forty weeks. Watching either at real
time is impossible, so `src/sim/systems/reproductive.ts` keeps a reproductive clock that
`SET_REPRODUCTIVE_LAPSE` can run ahead of real time. Two things followed.

**The kidney.** Renal acid-base compensation and creatinine run on a day-scale clock. A
pregnancy that arrives in seconds with a kidney that notices in days is an incoherent body.
`slowClockScale(s)` makes those clocks follow the reproductive clock in a female body, and
runs them at 20000x for a catch-up window of 90 s after a jump. **The side effect, stated
plainly:** a jump also corrects, at once, any metabolic acid-base disturbance that happened to
be present. Related, the kidney's compensation is now referenced to the model's own resting
PaCO2 (`resp.restingPaco2_mmHg`) rather than 40, because the 40-referenced version made a
healthy resting body drift over simulated days, which the time-lapse made visible within
seconds.

**The jump.** Plasma expansion is paced over seconds, while vasodilation, venous capacity,
the heart-rate trim and the renal vascular terms used to apply at once, so a jump to
36 weeks presented hypotension, tachycardia and renal hypoperfusion for about a minute.
The circulatory terms are now scaled by the plasma expansion actually realised, and drain
with the volume after a pregnancy ends.

**Rejected.** Running the day-scale clocks at real time (the body would be wrong for days of
simulated time). Applying the catch-up factor permanently (it would break every
non-reproductive scenario). Applying the pregnancy terms at their settled size from the first
tick: that was the bug.

## ADR-031 — The sexual response is fitted through the set point, venous tone and vasodilation, not a forced heart rate

The cited response to orgasm raises systolic and diastolic pressure and heart rate
together. The first calibration wrote heart rate directly, against a baroreflex that was
trying to slow it; mean pressure then rose above the shifted set point and the excess landed
in diastolic.

**The decision.** The response reaches the body the way exercise does: a baroreflex
set-point shift (`reflex.setpointShift`), sympathetic venous tone (`cardio.venousTone`), a
FALL in systemic resistance, with the direct heart-rate gain kept small. The reflex then
holds mean pressure at the shifted set point and supplies the tachycardia itself. At the
start of orgasm, model against cited (dSBP / dDBP / dHR): male +21.1 / +18.0 / +21.2 against
+21.3 / +18.2 / +21.0, female +11.6 / +11.3 / +19.6 against +12.3 / +10.2 / +18.8.

**Rejected.** Forcing the rate (diastolic too high). Vasodilation alone (heart rate above
200). A more negative resistance or larger venous push to cure the remaining male diastolic
error (about 12 mmHg high at the peak): it only moves heart rate out of the cited band, so
the best fit is reported rather than forced. See `docs/MODEL_LIMITATIONS.md` sections 16
and 17.

## ADR-032 — The fetus is sized by an isometric rule from the cited weight, and is not shrunk silently

The repository cites fetal WEIGHT by week and no fetal length. The fetus is therefore drawn
at a linear scale of (W(w) / W(40))^(1/3): isometric scaling, a drawing rule derived from
the cited weight and not a measured length. Before 10 weeks the weight table does not apply,
so the fetus is held at the 10-week size rather than extrapolated. It is centred in the
amniotic sac and clamped to the largest uniform scale at which it lies inside the sac. The
scale asked for and the scale allowed are both kept, so the shortfall can be reported
(`docs/MODEL_LIMITATIONS.md` section 17). The fetus stays at full density while the uterus
is selected, because it is the uterus's content.

**Rejected.** A term-sized fetus at every week: it hung out of a smaller uterus. Shrinking
the fetus to fit without saying so. Inventing a length-by-week table that the data does not
hold.

## ADR-033 — Overlays and the brain scan are honest diagrams

The nerve, hormone and scan displays are the easiest place to show a measurement that
does not exist.

**The decision.** Each is labelled for what it is. Nerve courses are derived from the vessel
centrelines and are illustrative, and impulse speed is a display constant, not a conduction
velocity; rate follows autonomic tone. Hormone arcs are a diagram, since hormones travel in
the blood, and droplet rate follows level over resting level. The brain scan is a
maximum-intensity projection of the activity index (ADR-029) through a thermal ramp, cool at
rest and warm when active, captioned "activity index, not temperature", with nothing on the
card in degrees. Hormones, Nerves and Vessels are three labelled switches, all off at start (a fourth, Activity, was added in ADR-035).

**Rejected.** A ramp that reads as a temperature or BOLD signal: neither is simulated.
Showing a conduction speed: none is modelled. Always-on overlays: they would bury the body.

## ADR-034 — The fetal heart beats at a cited mean rate, replayed

The fetal heart used to be drawn still because no cited rate was in the data. Three studies,
each read on the retrieved source, now supply one.

**The decision.** `fetalHeartRate(w)` in `src/sim/systems/reproductive.ts` returns null for a
male body, a non-pregnant woman and gestational age under 10 weeks. From 10 to 14 weeks it is
the straight line between the two Hyett (1996) means, 171 bpm at 10 weeks and 156 bpm at 14
(6903 normal singleton pregnancies). From 14 to 20 weeks it is 156 plus Ursem's (1999) slope of
-2.52 per week times the weeks since 14 (55 healthy women; the paper prints no unit, and weeks
is the only reading that is physiologically possible). From 20 weeks it is the midpoint of the
Pildner (2013) 95 percent confidence interval of the mean baseline rate for the band
containing the week (13,015 cardiotocograph tracings); the paper prints the interval and not
the mean, and the midpoint of a symmetric interval is the sample mean. The last band
continues past 42 weeks. The result is a snapshot field, `fetalHeartRate_bpm`, shown in the
Reproduction panel and as an FHR chip for the uterus and the fetus, and the fetal heart part
pulses at it with a quick contraction and a slower filling, its phase accumulated from the
rate so a change of rate never makes the beat jump. The amplitude is a display amplitude, not
a wall motion. It is not on the effect bus, because nothing in the mother consumes it.

**Why the 14-20 join is acceptable.** It is two cited numbers combined, labelled derived in the
code. It reaches 140.88 bpm at 20 weeks, and the independent Pildner band that starts there has
midpoint 141.348: they differ by less than 0.5 bpm, and a test asserts that they differ by
less than 1. Two studies of different design that meet within that margin are better evidence
than either alone.

**Why nothing is shown below 10 weeks.** No source retrieved covers 9 to 10 weeks, and
extending Hyett's line backwards would be an invented number. The fetus is drawn at its
10-week size below 10 weeks (ADR-032) for the same reason.

**Rejected.** Simulating a fetal circulation: nothing here would constrain it. Beat-to-beat
variability or accelerations: no cited model of them is in the data. Putting the rate on the
effect bus: the mother does not read it. A sine beat: a heart contracts faster than it fills.

## ADR-035 — Organ colour is a pale tint, and Activity mode is one amber ramp

The unselected organs were pink. `REST_TINT_MIX` was 0.84, so an organ's own hue was mixed
almost completely into the page-coloured shell, and the body read as one pink mass in which the
organs could not be told apart; the active tint, `ACTIVE_TINT_MIX`, was 0.5. Both are in
`src/render/organs/OrganSet.ts`.

**The decision.** The mixes are now 0.45 at rest and 0.2 when active. Three pairs were rendered
before this was chosen: 0.6 and 0.3 was still pink, 0.45 and 0.2 kept each organ's identity
without saturating, and 0.3 and 0.1 went muddy and lilac. A fourth overlay switch, **Activity**,
is off at start. While it is on, every unselected shell takes its colour from ONE sequential
amber ramp, indexed by the organ's eased engagement above its own rest
(`snapshot.anatomy.organs[id]`, which is `clamp01(1.6 x max over parts of (activity - rest))`
and was not changed). The ramp lives in `src/render/organs/activityRamp.ts` with no three.js
import so that a test and the legend can read it: 0 is #f6ece0, 0.2 #f4d8b0, 0.4 #efbd78, 0.6
#e29a3a, 0.8 #c0731a and 1 #8a4a0a. Density in Activity mode is 0.55 + 0.9 x activity, so an
engaged organ is both darker and denser. The legend, then titled "Activity above rest" (it is now "Change from rest", ADR-044), carries the ramp bar
and says in words that the colour is an index of how far each organ is from its own resting
state, not a measurement.

**Why one amber hue.** Red is already the alarm colour and the colour of arterial blood, and
blue already means venous; a red or blue activity ramp would be read as a warning or as a
vessel. A single hue also lets the eye rank organs by lightness alone. The ramp is a display
choice, not a measured quantity.

**Why tint and density, not glow.** The page is pale. An additive glow brightens toward white
and therefore vanishes on it, which is the same reason the stream particles stopped being
additive (see the anatomy notes in `CLAUDE.md`). Darkening a tint and raising the density of the
multiply-blended absorption (ADR-002) is the direction in which a pale page can show a change.

**Measured.** The liver's rendered centre luminance at activity 0, 0.25, 0.5, 0.75 and 1 was
230.3, 212.2, 185.3, 154.9 and 126.7, strictly falling, so a darker organ always means a more
engaged one.

**Rejected.** A red-to-yellow thermal ramp (it reads as temperature and as an alarm; the brain
scan already uses a thermal ramp and has to say it is not a temperature, ADR-033). Additive glow,
for the reason above.

## ADR-036 — The alarm pulse is a table from condition to organ, and an unlisted condition fails a test

A condition that fires should be visible on the body as well as in the pills, but the body must
not be lit by guesswork.

**The decision.** `src/render/organs/alarmOrgans.ts` holds two explicit tables. `CONDITION_ORGANS`
maps a condition to the organs that carry it: the heart for afib, arrest, asystole,
bradycardia, pea, tachycardia, vfib and vt; both lungs for hypoxemia, hypercapnia and
resp_depression; both kidneys for renal_failure; the brain for unconscious.
`SYSTEMIC_CONDITIONS` lists the ones that belong to no single organ and therefore light none:
hypovolemia, hypotension, hypertension, hypoglycemia, hyperglycemia, hyperkalemia, hypokalemia,
lactic_acidosis, hyperthermia and hypothermia. (`oxygen`, `glucose` and `lactate` appear in
`transport.ts` as blood-channel ids and are not conditions.) A warn or critical condition makes
its organs pulse at about 1 Hz, mixing 0.75 toward `ALARM_HEX` (#c8433a, copied from
`--severity-critical-bg`) with a density gain of 0.6; a `watch` condition never pulses, and
under reduced motion the pulse is a steady 0.6. The 1 Hz is a display rhythm, not the heart rate,
and a tachycardic heart does not pulse faster. `viewer.alarmOrgans` lists the organs pulsing now.

**The guard.** `tests/render/activity.test.ts` reads `conditions.ts` and fails if a condition id
is in neither table. A new condition therefore cannot ship silently unlit, and cannot be put on
an organ without someone deciding that it belongs there.

**Rejected.** Pulsing the whole body for a systemic
condition: hypotension has no single organ, and a pulsing body would hide the one organ that
is failing. Defaulting an unlisted condition to some organ: that is a plausible guess, and the house
rule is that a documented absence beats one.

## ADR-037 — The glass body outline is fitted to the model's own organs and vessels

The organs float in empty space, and a visitor cannot tell which way up they are or where the
body ends.

**The decision.** `src/render/body/outlineModel.ts` is a pure signed-distance model built
from THIS body: a loft of ellipses, one per 12 mm of height, fitted to the organ vertices and
vessel centreline points (`organSamples.ts`), with the arms and legs as capsule chains along the
subclavian and brachial and the femoral and popliteal centrelines, joined by a smooth union and
checked by an enclosure guard that evaluates the field at every point it is meant to enclose
(a 6 mm margin).
`outlineMesh.ts` polygonises it (15k triangle cap, per-vertex fade), `BodyOutline.ts` owns the
scene object, and `src/render/materials/BodyGlass.ts` draws it as a Fresnel-alpha ink. It is
built in the geometry worker, rebuilt at most every 500 ms and one at a time, fades to 0.33
while an organ is open and is never picked. Margins are display choices: 0.03 m of skin on the
trunk, 0.014 m on the head and neck. In a pregnancy the abdomen follows the week only through
the uterus model's own `gravidBody(weeks)`; no growth curve was added. The trunk loft ends at the
pelvic floor; the external genitalia have their own blob; the thighs are separate capsule chains
offset outward so that their outer edge meets the hip's; the legs fade over the lower half of the
femoral centreline with a linear ramp.

**Why fitted.** Typed-in body proportions would be a second description of the body that
disagrees with the first one wherever the organ layout differs from them, and would then cut
through organs. Fitting to the model's own geometry means the outline cannot contradict it, and
the enclosure guard checks it (`tests/render/body-outline.test.ts`).

**The floor shadow.** A contact shadow under the figure was tried and removed. A torso that
dissolves at mid-thigh touches no floor, and the shadow read as a smudge about 4 cm below the
fade.

**Rejected.** A smoothstep leg fade: it was nearly flat at its top. The outline has no interface
switch; it is always on.

## ADR-038 — A readability contract: one type scale, ink tokens, WCAG AA, 44 px touch areas

The interface had grown 16 to 18 different font sizes, text as small as 9 px rendering at 2:1
contrast, and controls too small to tap. Each panel had been right locally.

**The decision.** `src/ui/tokens.css` defines the contract. Seven type steps, `--text-xs` 11,
`--text-sm` 12, `--text-md` 13, `--text-lg` 15, `--text-xl` 18, `--text-2xl` 24 and
`--text-display` 32 px; the older `--size-chip/tag/label/body` point at them so there is one scale
and not two. Ink tokens: `--ink` #141414, `--ink-mid` #4a4a4a, `--ink-dim` #595959 (it was
#6e6e6e, which failed), `--ink-inverse` #fff for dark fills only, and the coloured inks
`--ink-alarm` #a8322c, `--ink-warn` #8a5a00, `--ink-ok` #1f6b3a and `--ink-info` #1d5fa8.
`--ink-faint` #a8a8a8 is for NON-TEXT only (hairlines, ticks), because it does not reach 4.5:1.
An `--accent-*` is never used as text. Text meets WCAG AA, 4.5:1 on every light surface. Any
tappable control has a 44 x 44 px effective area; where the drawn control is smaller, an
invisible hit area supplies the rest. Hierarchy is carried by size and weight, not by paleness.
The top readouts are one block drawn with a single `transform: scale(0.86)` at every width,
because the phone's earlier 0.78 rendered 12 px text at 9.4 px; the smallest readout text is
`--text-md`, which renders at 11.2 px. Panels share `PanelHeader.tsx` (title exactly as in the
menu, an optional meta chip, a close button drawn at 32 px with a 44 x 44 hit area), and every
selected chip, segment and tab is `--accent-selected` #c8433a (white on it 4.86:1). Blue is kept
only where it means venous.

**How it is measured.** A script walks 27 interface states and reports, for the phone (390 x
844) and the desktop (1440 x 900), text rendered below 11 px, WCAG AA failures, distinct font
sizes and touch areas under 44 x 44. Before: phone 125, 206, 18 and 57; desktop 196, 281 and 16
sizes. After: 0, 0, 7 and 1 on the phone (the one touch offender, `.more` in the Structures panel, has since been given a 44 px invisible hit area), and 0, 0
and 7 on the desktop. The Playwright layout checks (ADR-041) also fail on any covered control
and any text painted over text.

**The measurement had a false positive.** The first audit's Food tab reported 1.3:1 contrast.
That was not a defect: under software WebGL on a loaded machine the sheet's 300 ms fade had not
advanced, so the capture photographed it mid-fade. Both capture tools now wait for every finite
CSS animation to finish before measuring (`settle` in `tests/e2e/helpers.ts`).

**Rejected.** A per-panel size for each need (the cause of the 18 sizes). Making the faint ink
darker: it exists so that hairlines can be quiet, and its rule is that text never uses it.
Keeping 11 px for reference ranges, units, sources and the Structures summaries: it
measured 10.8 to 10.9 px rendered, so they are `--text-sm`, 12 px.

## ADR-039 — The slice plane: semantics, picking through the cut, and a cut-edge contour

An organ's interior is easier to read in section, and a glass organ cut open shows nothing
unless the cut is marked.

**The decision.** `Viewer.setSlice(axis, depth)` with `axis` one of `'front'`, `'side'`, `'top'`
or null and `depth` from 0 to 1. It applies to the selected organ's parts, streams and shell and
never to the body outline, and it returns to null on any selection change. Depth 0 removes
nothing, 0.5 passes through the centre of the organ's bounding sphere and 1 removes everything.
`'front'` removes from the patient's front, a coronal section. `'side'` removes from scene +x,
which is the patient's LEFT, because the body is mirrored in x; orbit to azimuth +90 degrees to
face the cut. `'top'` removes from the top down; orbit over the top to face it. The plane is
fixed when it is set, so a beating heart moves slightly against it. Picking ignores cut-away
tissue: a click inside a cut kidney picks `renal_pelvis` or `renal_cortex`, not the part that
was removed. Back faces of cut solid parts are drawn flat at 0.55 x the part's colour so that a
hollow organ reads as hollow.

**The cut-edge contour.** `src/render/materials/sliceCut.ts` patches each fragment shader: the
original `main` becomes `cutMain`, and a wrapper redraws kept-side fragments that lie within
`uCutEdge` of the plane at `SLICE_EDGE_DARKEN` 0.35 x their colour with alpha 1, for parts, walls
and the organ shell; streams opt out. The width is the larger of `SLICE_EDGE_WIDTH` (1.2 percent of
the organ's bounding radius) and `SLICE_EDGE_MIN_PX` (3 px at the framing distance), computed in
`Viewer.setSlice`. A glass organ cut open needed this: its walls are drawn after the solids at
low opacity, so the cut had no visible edge and the wall appeared to end for no reason. With the
contour, the kidney's capsule and cortex boundary read as rings. The dither pass makes the
contour dotted rather than solid; that is stated as a limitation.

**Accepted costs.** The plane does not follow the heart, and the contour is dotted by the
dither pass. Both are stated in `docs/MODEL_LIMITATIONS.md`.

## ADR-040 — The drug database is loaded on demand, and fetched, not imported

The entry chunk carried all 152 drugs although most visits never open the drug sheet.

**The decision.** `src/ui/drugData.ts` holds `loadDrugData()`, one shared promise that is
memoised on success only, `drugDataIfLoaded()` and `useDrugData(enabled)`, so a closed sheet
loads nothing. The first engine snapshot arms a prefetch that runs 3 s later at browser idle
(`requestIdleCallback`, 10 s timeout, a `setTimeout` fallback); boot never waits for it. The
sheet shows "Loading the drug list..." while it waits and "The drug list could not be loaded"
with a Retry button on failure. `causeOf` in `explanations.ts` reads the loaded map and skips
the drug-group step if it is absent; the invariant, kept in a comment, is that a drug can only be
in the blood after the sheet or a scenario has loaded the data, so `causeOf` stays synchronous.
`resolveIntents(sc)` in `scenarios.ts` awaits the loader, and the Body panel's `runScenario`
awaits it before RESET. The simulation worker still bundles all 152 drugs.

**Measured.** The main script went from 1,764.63 kB (346 kB gzip) to 867.22 kB (255.69 kB gzip).
The data is its own file, `drugs-<hash>.json`, 1,178.84 kB (103.36 kB gzip), served as
application/json with the COOP and COEP headers.

**Why fetch and not `import()`.** The first version was a dynamic `import()` and it worked until a
download failed. After one failed download Retry did nothing, because Chromium caches a failed
dynamic import of a module and returns the same rejection. The data is now
`import drugsUrl from '../data/drugs.json?url'` and a `fetch`, which is not cached on failure.
Anything that must be retryable is fetched. The orchestrator reproduced it by failing the download
once and pressing Retry, and the list then appeared.

**Rejected.** Leaving it in the entry chunk (the size above). Importing it dynamically (the
cached failure). `tests/sim/scenarios.test.ts` stubs `fetch` to read `src/data/drugs.json` from disk,
because the asset URL does not exist under node.

## ADR-041 — CI is split into shards, and the built app is tested in a browser under software GL

One CI job ran the whole suite in about 36 minutes, and no test ever loaded the production build.
A page that was blank while `tsc` was clean has happened before (see the Vite cache trap in
`CLAUDE.md`).

**The decision.** `.github/workflows/ci.yml` has three jobs. `verify` runs npm ci, lint,
typecheck, build, the ingest idempotence check and the placeholder triangle budget. `test` is a
six-way matrix running `npm test -- --shard=N/6` with `fail-fast: false`; Vitest assigns each file
to a shard by a hash of its path, so a new test file is always picked up. `e2e` installs
Chromium, builds, runs `npm run e2e`, and uploads `playwright-report/` and `test-results/` for
7 days on failure. A run takes about 15 minutes end to end (the slowest shard was 14), against
about 36. To make the shards balance, `tests/sim/nutrition.test.ts` (45 simulated hours, about
19 minutes on one runner) was split into `nutrition-glycaemic`, `nutrition-absorption`,
`nutrition-ethanol` and `nutrition-caffeine` test files with shared helpers in
`nutrition-helpers.ts`: 11 tests and 21 assertions, moved verbatim.

**The browser tests.** `playwright.config.ts` has a `desktop` project (1440 x 900) and a `phone`
project (390 x 844, touch), Chromium with software-GL flags (`--use-gl=angle
--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`), 120 s per test, one
retry and two workers on CI, and `vite preview` on port 4173. `@playwright/test` is pinned to
1.63.0 to match the browser preinstalled in the cloud sandbox. The specs are `tests/e2e/*.spec.ts`
(Vitest collects only `*.test.ts`, so neither runner sees the other's files): boot (title, banner,
cross-origin isolation, no "degraded waveform transport", clean console), welcome (shown once),
select, layout (no covered control, no text over text, over rest, the menu, panels, the drug sheet
and a selected organ) and nogl (the fallback card). `settle()` in `helpers.ts` waits for every
finite CSS animation first, because on a loaded runner a 300 ms fade was still at opacity 0
after 1.5 s. Two local runs of the final code passed 9 tests with 1 skipped (nogl runs on the
desktop project only), in about 4.4 minutes with one worker.

**Why the production build.** The tests run against `vite preview`, so they see the built
chunks and the COOP and COEP headers that the boot spec asserts; the dev server would not.

## ADR-042 — A share link restores the body and the view, through a strict whitelist

A visitor should be able to send someone the same body, looking at the same organ, and the
address bar is the only thing both browsers share. It is also text that anyone can edit by hand
and that a stranger can send, so every value in it is untrusted input to a simulation.

**The decision.** `src/ui/shareLink.ts` is pure: `buildShareHash(state)` writes the link and
`parseShareHash(hash, catalogue)` reads it. The format is
`#v=1&sex=female&weeks=28&organ=uterus&part=placenta&layers=vessels,nerves,hormones,activity&cut=front:0.5`.
The parser is a whitelist, and a value that fails its rule is dropped, never repaired:

- `v` must be 1. Without `v=1` nothing at all is applied, so a link from a future format is
  ignored instead of half understood.
- `sex` is `male` or `female`.
- `weeks` is an integer from 0 to `pregnancy.maxWeeks`, read from `reproduction.json` and not
  typed again here, and only for a female body.
- `organ` must exist in the catalogue of that body (a prostate in a female link is dropped), and
  `part` must belong to that organ's atlas.
- `layers` must be a subset of the four overlay names; one bad name drops the whole key.
- `cut` is `axis:number` with the number in [0, 1].
- Unknown keys are ignored, a duplicated key is dropped, any value longer than 64 characters is
  dropped, and values are limited to a safe character set.

A link is applied once the engine is ready, on load and again on `hashchange`, in this order:
`SET_BODY`, then `SET_PREGNANCY` with the parsed numbers only, then the layers, the organ, the
part and the cut. A field that is absent leaves that part of the view as it was. The welcome
dialog still shows to a first-time visitor who arrives by a link, because the not-for-clinical-use
notice must be read before anything. "Copy link to this view" sits at the end of the panels menu
(the clipboard, with a read-only field as the fallback). The toasts say what a link is:
"Link copied. It opens this body and this view, not what has happened to it." and "Link opened. It
restores this body and this view, not what has happened to it."

**A link restores the body and the view, never the history.** Drugs given and events are not in
it. The toasts say so in words, so that two people opening the same link do not expect to see the
same history. Nothing in a link can carry a dose.

**Rejected.** Applying a link before the engine is ready: it is applied once the engine is ready, so
its intents reach a running engine. A permissive parser that clamps a bad number: a clamped value is a
body nobody asked for, and a dropped one leaves the visitor's own state. Encoding the whole
snapshot: it would be long, and most of it is not the visitor's to set. `tests/ui/shareLink.test.ts`
has 38 tests, 28 of them malformed inputs, and none throws.

## ADR-043 — Search finds organs and structures, and Reset view appears only when the view has moved

With 32 organs and 301 parts in the atlases (the count when this was decided; the 2026-11-22 round, ADR-045, took the atlas files to 963 entries), finding the renal medulla meant opening the kidney
and scrolling.

**The decision.** `src/ui/search.ts` is pure and builds a catalogue of the organs and parts THIS
body has, because sex and pregnancy decide which exist. Paired organs list a part once per side
("Medullary Pyramids, left kidney"). Ranking is label prefix, then word start, then substring; on
a tie an organ comes before a part; at most 8 results; matching ignores case and accents
(`tests/ui/search.test.ts`, 8 tests). `SearchBox.tsx`, "Find an organ or structure", is at the
top of the panels menu and its results replace the list while it has text. Arrows move, Enter
opens the highlighted result, Escape clears the text and a second Escape closes the menu.
Choosing a part selects its organ, then the part, then flies the camera to it
(`viewer.focusPart`) once `viewer.interiorReady`; `App` re-applies the part because selecting an
organ clears the picked part.

**Reset view.** `ResetViewButton.tsx` is a pill shown only while `viewer.viewAtHome` is false
(store `viewAtHome`, fed by `viewer.onViewChanged`), so it appears when the camera has been moved
and offers the way back, and is absent when there is nothing to reset. On a phone it is hidden
while a sheet or the menu is open; on a wide screen it stays visible beside an open sheet.

**Hover.** A mouse hover sets the store's `hoveredOrgan` (from `viewer.onHoverChanged`) and the
canvas cursor becomes a pointer. A separate name tag beside the pointer was built and removed:
the viewer already draws the hovered organ's name as its big label, and the two names sat side
by side.

**Rejected.** Searching only the organ names (the parts are the reason to search). Showing the
Reset view pill always (it would be a control that does nothing at rest). A second name tag, for
the reason above.

## ADR-044 — Activity is diverging: suppression is shown in teal, from a second index

The Activity switch of ADR-035 colours an organ by how far it has risen above its own rest.
Testing found the stomach never rose above 0.05 in fright, exertion, a 2 L bleed or cardiac
arrest, and the model's limitations page recorded that as unexplained. It was explained once
looked at: every response the stomach and bowel have to stress is a decrease (sympathetic
inhibition, vagal withdrawal), and `organs[id]` counted only rises. The display was deaf to half
of physiology, and a viewer watching a bleed saw the gut stay pale while it was being shut down.

**The decision.** `snapshot.anatomy.organsBelow[id]` is a second index,
`clamp01(1.6 x max over parts of (rest - activity))`, computed beside `organs[id]` in
`src/sim/derive/anatomy.ts` and typed in `src/bridge/types.ts`; `organs` is unchanged. Above rest
the shell keeps the amber `ACTIVITY_RAMP`; below rest it takes the teal `ACTIVITY_RAMP_BELOW`
in `activityRamp.ts` (t 0, .2, .4, .6, .8, 1 = #f6ece0, #cde6dc, #9dd0c4, #5fb2a7, #2a8680,
#0f5855). The two ramps share the pale at-rest stop, so a resting organ is the same colour
either way and the two arms leave it in opposite directions. `OrganSet.setActivityBelow` takes
the suppression arm and an organ shows its LARGER departure, because an organ can have parts
both above and below rest (in arrest the brain reads 0.44 up and 0.47 down). The legend is
titled "Change from rest" and is labelled "suppressed", "at rest", "engaged"; it still says it is
an index and not a measurement. Rendered liver luminance falls strictly with the index on both
arms (engaged 219.2, 194.5, 162.9, 128.3, 100.4; suppressed 221.5, 196.7, 160.2, 124.0, 98.0 at
0, .25, .5, .75, 1), so the eye can still rank by lightness.

**The gut needed drives to suppress.** Its parts had no negative drive, so there was nothing to
show. Stomach body and antrum got a `sympathetic` weight of -0.3, and the small-bowel and
colonic parts -0.2, source `GH14`. These are display weights, not measured gains: at -0.2 the
stomach in exertion stayed below the 0.15 visibility threshold, which is why it is -0.3. Measured
after the change (departures over 0.15): fright, stomach 0.40, small bowel 0.35, large bowel
0.32; exertion, stomach 0.17; a 2 L bleed, stomach and kidneys 0.40; arrest, stomach 0.36 and
kidneys 0.40. At rest every `organsBelow` is under 0.05.

**Why teal.** Red is the alarm and arterial colour and blue means venous (ADR-035), so a cold
colour for "less" that is blue would read as a vein. Teal is neither, is far from amber in hue,
and the two arms stay distinguishable to a viewer who cannot tell hues apart because the
below-rest arm also darkens.

**Why a twin index and not one signed number.** A signed index would cancel inside an organ with
parts moving both ways, and would show an organ whose parts rose and fell as at rest, the
opposite of a departure. Two non-negative indices keep `organs` meaning what every existing
reader, test and the alarm logic took it to mean.

**Rejected.** Raising the stomach's rest value so a fall reads as a rise (it would break the
"a resting part sits at its JSON rest" contract of the atlases). Making the stomach respond by
inventing an excitatory drive (rule 1: a decrease is what the physiology says). A blue
below-rest ramp (above). Raising the gain on the existing index so a small rise shows (the
stomach had no rise to amplify).

## ADR-045 — Structures within structures: a `parent` field, a depth of three, and a reveal rule

Textbook depth means the papillary muscles inside the left ventricle, the nephron inside the
kidney and the lobule inside the liver. Drawn all at once they hide each other and cost too many
triangles; the atlases (one flat list of parts per organ) had no way to say "inside".

**The decision.** A part has an optional `parent`, another part id in the same atlas, and
`MAX_PART_DEPTH = 3` in `src/data/anatomy-types.ts` caps the chain. Where a real hierarchy is
deeper it is flattened to siblings: airway generations are siblings under `bronchial_tree`,
alveolar cells sit under the alveolar sac, and breast TDLU, alveoli and myoepithelial cells are
siblings under `breast_lobule`. The atlases grew from a few hundred parts to 963 entries; the heart
17 to 52, the brain 21 to 137.

**The reveal rule** is the pure `src/render/anatomy/detail/reveal.ts`. A child is visible when the
selected or flown-to part is its parent, an ancestor, itself or a sibling, or when the camera is
near the parent: within `max(0.13 m, min(6.5 x parent radius, 3.5 x organ radius))`, constants
measured at 1280 x 860 where the rig frames the left ventricle at about 9 radii. A level-3 child
also needs its parent shown. Children fade in over 0.35 s and out over 0.25 s (instant under
reduced motion), the parent's glass drops 55 % while its children show, hidden children are
neither picked nor labelled, a child with no drives shows its parent's activity, and children ride
their parent's pose. These are display constants.

**What went wrong, twice.** (1) The proximity floor was an ABSOLUTE distance. The systematic
probe (every organ opened, expecting no child shown) passed 31 of 32 and failed the right
adrenal: the rig frames a small organ so closely (0.119 m) that opening it already sat inside the
0.13 m floor, and all nine children appeared at once (the left, at 0.135 m, did not). The fix is
the organ-relative `zoomedIn`: proximity also requires the camera to be closer to the open
organ's centre than `REVEAL_ZOOM_FRACTION` 0.75 x the distance the rig framed it at on open
(`rig.framingDistance`, passed by `Viewer` each frame). Re-run 32 of 32. (2) Focusing deep inside
an organ still revealed OTHER parents' children by proximity: a thalamus focus showed 55 children
instead of 5, and a mitral focus revealed the pericardium's three closed shells, washing the view
pink. A focused part now narrows proximity reveal to its own descendants.

**The panel and search.** The Structures panel is a tree (`src/ui/anatomyTree.ts`,
`AnatomyPanel.tsx`) with a count, a disclosure and indentation; selecting a parent selects it,
flies to it and unfolds it. Search and share links include children, and a search result's
subtitle names its parents so it is clear where a part sits.

**Triangle guideline.** An organ may grow to about twice its previous triangle count and no more,
so that a deepened organ does not cost the renderer an unbounded amount more; the figure is a guideline chosen in this round, not a measured budget. The heart (24,276 before) is guarded by a test;
the brain went 39,922 to 79,594 against a ceiling of 79,844, the kidney is 2.01x with perirenal
fat and renal fascia drawn as single closed surfaces to hold it, and the eyes are about 0.5 % over
after the sclera and retina caps were thinned.

**Rejected.** Revealing children only on selection (a visitor who zooms by hand would never find
them). Revealing by camera distance alone (the adrenal bug). An absolute floor with a smaller
number (it moves the failure to the next small organ). Unlimited depth (the cell-level chains are
schematic anyway, and the panel tree becomes unreadable). Showing all children always (the
structures hide each other and the count rises past the triangle budget).

## ADR-046 — Close-look legibility: particles are capped in pixels, and what is not in focus recedes

Zoomed to a mitral valve, the stream and vessel particles became huge red rings that hid the
cusps. The children were also faint behind glass shells and the forced vessel overlay.

**The decision.** The cause was world-sized particles: a droplet sized in metres grows without
limit as the camera comes close. Organ-stream droplets (`FlowField.ts`) are now capped at
`MAX_POINT_PX` 14 px and vessel-overlay particles (`VascularSystem.ts`) at
`MAX_VESSEL_POINT_PX` 12 px, and both fade out between 0.07 m and 0.03 m from the camera. In a
**close look** (`reveal.ts` `isCloseLook`: the selected or focused part has children or is a
child; the amount is eased over `FOCUS_EASE_S` 0.15 and instant under reduced motion) non-family
and non-ancestor parts go to faint glass without depth write (`FOCUS_FAINT_OPACITY` 0.12), the
focused parent thins (`FOCUS_PARENT_GLASS_DROP` 0.8), organ streams fall to
`FOCUS_STREAM_FRACTION` 0.3, the vessel overlay is thinned inside 1.15 x the organ radius
(`setFocusDim`, `FOCUS_OVERLAY_DIM` 0.85), an ancestor dims to `FOCUS_ANCESTOR_OPACITY` 0.25, and
the neighbours' recede density and rim are cut by `CLOSE_LOOK_RECEDE_CUT` 0.75 while the open
organ's own glass shell is cut by `CLOSE_LOOK_SHELL_CUT` 0.85 (`OrganSet.closeLook`). Parts below
`PICK_MIN_OPACITY` 0.05 are not picked. `focusPart` frames the part with its descendants
(`familySphere`) and the rig never comes nearer than `FOCUS_MIN_RADII` 4 x that radius
(`OrbitRig.ts`), a framing floor so that a small part is not approached to the point where its
children fill the lens. Every one of these is a display constant.

**What it achieved, and what it did not.** A left ventricle focus shows its papillary muscles and
chordae without a cut and a mitral focus has no particle rings with a crisp annulus. The mitral
leaflets, however, are thin and faint in their open pose behind a remaining pink wash: partly
legible, not clearly so. That is recorded as a limit, not as fixed.

**Rejected.** Hiding the particles entirely in a close look (a part with a stream, such as a
valve, then looks dead). A smaller world size for every particle (they would vanish at the
framing the rest of the interface is calibrated to). Cutting the neighbours altogether (the
visitor loses where they are).

## ADR-047 — The textbook-depth content standard

Deepening 31 atlases to textbook level is a large amount of anatomy to draw, and the greatest
risk in it is the one rule 1 exists for: a plausible number that is not a number anyone measured.

**The decision.** Structure and naming come chiefly from the two reference texts cited in the atlases,
`GRAYS42` (Gray's Anatomy, 42nd edition) and `GH14` (Guyton and Hall, 14th edition), and every
new part carries a source. No number appears unless it is cited: counts of glands, villi,
cavernous spaces, follicles, lobules, alveoli and the like are layout choices (stated as
"schematic counts"), layer depths and radii are drawing proportions, and a cell-level part is a
magnified single example, never a map. A part that is a schematic is labelled as one in the
atlas, and `docs/MODEL_LIMITATIONS.md` section 19 says so per group. A display rhythm (the cilia
sweep, the aqueous circuit) is a display rate.

**OpenStax is excluded.** Its anatomy and physiology texts are licensed CC BY-NC-SA and its terms
forbid ingestion into AI systems without permission. Its licence is non-commercial and share-alike and its terms forbid ingestion into AI systems without permission, so it was not used as a source, even for naming.

**Rejected.** Typing in textbook dimensions for the sake of realism (rule 1; a plausible figure
without a source is worse than a drawing proportion plainly called one). Leaving the cell-level
parts out (the depth is the point). Calling the schematics anatomy (a visitor could read a bead
scatter as a count of cells).

## ADR-048 — Layer organs, and one Layers control

Ten organs were to be added, five of them the skeleton (about 46,800 triangles of shells alone, and
far more in their interiors). The default load was already close to its triangle budget (218,172
of 240,000 before this round), and most visitors never look at a bone. The four overlay switches
in the bottom-left corner were also already reaching mid-abdomen over the body at 390 px, and a
fifth would have covered more of it.

**The decision.** An organ may carry `layer: 'bones'` in `organs.json`. The rule, in the pure
`src/render/organs/layers.ts` (`layerOrganVisible`, `layerBuildNeeded`): a layer organ is drawn
and picked while its layer is on OR it is itself the selected organ; it is built lazily the first
time it is needed and cached; selecting one never changes the layer flag, so deselecting hides it
again; and if the selected organ is not yet built, its camera flight and interior wait for the
geometry (`openPending`). Layer organs do not count against the default `TOTAL_BUDGET` 240,000;
bones have their own `LAYER_BUDGET` 60,000 and per-organ entries (lower limb 16,000, upper limb
12,000), all load and performance choices. They are excluded from the glass body-outline fit,
because that outline is built in a worker from the default organs and must not change when a
visitor switches Bones on; a bone that would otherwise poke through the glass is held in by a
landmark sample (`organSamples.ts`). One **Layers** control (a chip with a count of layers on)
replaces the four corner switches and adds Bones: an anchored popover with rows Bones, Vessels,
Nerves, Hormones, Activity, each with a one-line description, closing on an outside press, Escape
or a panel opening. It is deliberately outside `openOnly` (a layer is not a panel, and a visitor
must be able to leave Vessels on while a sheet is open). Each row keeps its old accessible name
and `aria-pressed`. The popover is 320 px wide (display).

**What went wrong on the way.** `BONE_DENSITY` 0.42 was set on the stub bones to keep organs
legible. Once the real skeleton existed, its thin rib tubes and single limb shafts read as faint
ivory lines at 0.42 (pelvis and arms barely visible), so it is now 0.62, which keeps lungs, heart,
liver and bowel legible through the rib cage while the skeleton reads at a glance (front and side
views checked).

**Rejected.** Building the skeleton at start like every other organ (it would have spent the load
budget on something most visitors do not open). A fifth corner switch (it covered the body). A
Layers sheet that joins the one-panel rule (turning a layer on would close the panel the visitor
was reading). Fitting the glass outline to the bones once built (the silhouette would change under
the visitor's hand, and the fit would wait on a lazy build).

## ADR-049 — Head-and-neck organs are ordinary organs, and say what they do not simulate

Mouth, salivary glands, pharynx, nasal cavity and ears had no organ. Giving them organs makes the
swallow, the breath, saliva and vertigo something to look at; it also invites the reading that
taste, hearing and balance are simulated.

**The decision.** They are ordinary default-load organs with the textbook-depth standard of
ADR-047 (parts of 14, 10, 16, 24 and 26 at level 1, with 55, 17, 16, 14 and 35 children). What is
driven is stated, and nothing else is: the swallow gesture plays once on the rising edge of the
engine's `swallowing` signal (a display gesture; its timing is not simulated); vomiting drives
only the soft palate (Guyton: it lifts to close the posterior nares); saliva droplets follow
parasympathetic drive, with a small sympathetic weight of 0.08 (Guyton: a small, thick
secretion); nasal and pharynx airflow follow the breath; and the vestibular apparatus follows
`vertigo`, the engine's pathology state. **Why vertigo is the right drive:** vertigo is the
vestibular system reporting a movement that is not happening (GH14), so the part that reports
movement is the part that lights, at a weight (0.4) that is a display choice. Mucus flow and the
cilia sweep run at a fixed display rhythm, since clearance is not simulated. Hearing, balance,
taste, smell and chewing are stated as not simulated in `docs/MODEL_LIMITATIONS.md` section 20.
Magnified schematics (taste bud, tooth section, acinus, tonsil section, hair cells, otoconia) are
drawn as enlarged samples, never as counts. The ears have no auricle: it would have pulled the
glass head outward, because the glass is fitted to organ shells.

**What went wrong.** The pharynx panel first said the swallow is not simulated while the organ
drew one; the copy now says the swallow is a display gesture on the engine's signal. The pharynx
spans the cranial band, so it carries an `axialWarp` like the oesophagus; its first anchor at the
oesophagus join pinned it while the vertebral stub intruded 4.5 to 17 mm.

**Rejected.** A drive on the ears from heart rate or posture (nothing cited ties them). A
sympathetic drive on the nasal mucosa (no citation was found). Leaving the organs as labels on
the head (nothing for a swallow or a vertigo state to act on).

## ADR-050 — The skeleton is five regional organs, stacked, warped and contained

**The decision.** The skeleton is five layer organs (ADR-048), not one: skull (65 parts), vertebral
column (64), rib cage (25), shoulder and arm bones (32), hip and thigh bones (66). The ribs and the
spine need the same exploded view as the viscera, each region wants its own camera framing and
Structures tree, and one organ of about 250 parts would have been neither pickable nor
budgetable (each region has its own triangle entry). The vertebral column is an exploded stack:
each of the 24 vertebrae is a rigid piece, tilted to the cord tangent (capped at slope 0.5,
`MAX_TILT_SLOPE`, because a 45 degree tilt put C2 back in the pharynx) and shifted by the warp
offset at its centre, with discs opening the gaps; the sacrum follows the continuous warp.
**Containment rules**, each measured: the brain lies inside the cranial cavity (worst 0.5 mm), the
eyes inside the orbit cones (worst 1 mm), the cord inside the canal at every level, the lungs and
heart inside the rib cage (closest right lung 7.7 mm, heart 13.7 mm), the scapula standing off
the ribs (`SCAPULA_STANDOFF` 0.0135), and every bone inside the glass outline (worst bone vertex
2.4 to 10.8 mm inside across both sexes, after the landmark samples of ADR-048). **Red marrow**
is the only live part: `epo` drives it (weight 0.6, rest 0.25) at the sites Guyton and Hall name,
the membranous bones (vertebrae, sternum, ribs, ilia) and the proximal humeri, the exception to
long-bone marrow turning fatty after about 20; this body ends at the knee, so the tibiae are not
drawn. The skull has no marrow part (the texts do not name it; that is silence, not a claim).
Calcium handling and remodelling are not simulated. Rib movement with `resp.inflation`, the skull
wall (`SKULL_WALL` 0.0065), the bone tissue in the right femur (magnified, cortex thicker than
real) and the enlarged vertebra are display choices.

**Rejected.** One skeleton organ (above). Marrow in every long bone (against GH14 for an adult).
A calcium or remodelling model (no sourced magnitudes in this project). Fitting bones loosely
inside the glass without measuring (the occiput stood 9.9 mm outside the glass until it got a
landmark sample).

## ADR-051 — The neck is reconciled by moving the cervical cord back

Bones exposed what the soft organs had hidden: the model's neck was too shallow front to back.
`SPINAL_CORD_PATH` ran the cervical cord at z -0.026 to -0.05 against an oesophagus back wall at
-0.029, leaving no room for vertebral bodies, and C1 to C7 overlapped the oesophagus and pharynx
by 5 to 14.7 mm (worst C3).

**The decision.** Move the cervical cord path back about 3.5 cm (the points now run from z -0.0255
at y 0.39 to -0.0655 at y 0.29, unchanged from y 0.22 down), and let every dependant follow. The
path moved to `src/render/anatomy/paths.ts` (it had to leave `models.ts` to break an import cycle
with the vertebral column; `models.ts` re-exports it). The 4 mm clamp on the vertebral body depth
was removed. `bodyFrontAt(y)` gives the front of the bodies; the **pharynx is re-anchored** to it
(its back wall `RETRO_GAP` 4 mm in front, blending above y 0.384 to a skull-base anchor so it does
not ride back with the spine); the oesophagus's extra top point was dropped (it put oesophagus
vertices inside the trachea) and the pharynx takes over above y 0.352. The three **cervical
sympathetic ganglia**, which had been placed at a fixed offset behind the cord (cordZ + 0.036,
0.032, 0.028) and so followed it back into the pharynx, are anchored to the bone instead,
`bodyFrontAt(y) - 0.004`, now 8.0 mm behind the pharynx. Measured after: oesophagus clearance 2.6
mm at C2 rising to 11.2 mm at T3, pharynx 2.2 to 5.2 mm at C1 to C3, cord within the canal at every
level, no trachea or oesophagus vertex inside the other.

**Rejected.** Moving the anterior neck forward (the trachea, thyroid, oesophagus and the glass
all hang from it, so every one of them would have to move and be re-checked). Accepting the
overlap (bone through the airway is not a limitation to put in a limitations file; it reads as a
bug). Shrinking the vertebral bodies (that hides the fault, and the cord would still pass through
the oesophagus wall).

**What it cost.** The upper-neck cord path is now steep, because the brain atlas's brainstem sits
far forward (medulla axis 13.8 degrees from vertical, the next cord segments 52.4 and 42.0), and
the pharynx is squeezed to about 4 mm front to back at C2. Both are limitations in section 20.

## ADR-052 — The ears are placed by Gray's landmarks

The scaffold put the ears at the eyes' height (scene y 0.446) while the brain floor beside them
is at 0.436 to 0.439, so the inner ear sat 4.8 to 19.4 mm inside the brain shell.

**The decision.** Place them by the landmarks of Gray's Anatomy: on the Frankfort horizontal the
top of the external acoustic meatus (porion) is level with the lowest point of the infraorbital
margin (orbitale), and the pharyngotympanic tube runs anteromedially and downward. The ears
organ moved 24 mm down (y 0.386 to 0.362); the tube descends monotonically 15 mm; the lateral
canal and the endolymphatic duct and sac moved forward and down to clear the cerebellar floor;
the skull's meatus is a bony canal on the canal axis with a temporal-bone mass round it
(`TEMPORAL_EAR_MASS`, a drawing choice; the skull surface had stopped 22 mm short of the canal).
Measured: the inner ear is outside the brain shell (worst +1.25 mm, the vestibular apparatus),
porion within 1.3 mm of orbitale, the tube opening level with the posterior end of the inferior
concha.

**The jaw and parotid had to follow.** Moving the ears put the canal through the mandible's
condyle and ramus, and left the parotid about 24 mm above the ear. Gray's puts the condyle in the
fossa in front of the meatus with the tympanic plate between, so the joint was rebuilt as a stack
(condyle, disc, fossa roof; the fossa had been a cup under the condyle) and the condyle moved from
z -15.5 to +5.5 mm (`CONDYLE_Z`; condyle 16.7 mm anterior to the meatus, canal clearing the mandible
by 2.9 mm). The parotid (superficial, deep and bridge lobes) lies below the meatus wrapping the
ramus; its top is 3.7 mm below the canal axis on purpose, because any higher cuts the canal's lower
wall. Its duct ends opposite the upper second molar crown, and the facial nerve leaves through
`STYLOMASTOID_FORAMEN`, 4.6 mm from styloid and mastoid.

**Rejected.** Pushing the brain shell up (it is the reference for the cranial cavity and the
skull). Shrinking the inner ear to fit (the vestibular envelope was reduced only where the
landmarks called for it). Leaving the overlap as a limitation (the cause was a placement error,
not a modelling limit).

## ADR-053 — The leftovers of the head and spine are resolved by Gray's landmarks

After ADR-050 to ADR-052 the measurements still showed overlaps that the texts do not allow: the
brain shell 5.8 mm inside each eyeball, the conus tapering from inside T12 (Gray's: the L1/L2
disc), the sacroiliac surfaces 7.7 mm apart, the sacrum and coccyx 23 mm apart, the dural sac
ending at S1, and the submandibular and sublingual glands and their ganglion cord inside the
mandible by 1.6 to 3.15 mm.

**The decision.** Each was moved to where Gray's puts it, not hidden. The orbital surface of the
frontal lobe rests on the orbital plate, so the brain is carved over each orbit: the skull's orbit
cone grown by `ORBIT_ROOF_GROW` 0.0100 m (a drawing choice, made of the cone skin, the cranial-floor
margin and the bone) is smooth-subtracted from the cerebrum (`orbitalRoofCutter`, `models.ts`, with
copies in `brain.parts.ts`), and the skull's hand-held `FLOOR_MM` table was regenerated from the new
shell. The conus moved to y 0.013, the filum runs to the coccyx, the dural sac ends at S2, the
coccyx takes the sacrum's shift (`SACRAL_SHIFT`, gap 23 mm to 0.63 mm), the ilium is carried back by
`WING_BACK_Z`, and the lower salivary glands were refitted into their fossae. Afterwards the eye
parts lie 7.04 mm clear of the brain shell, and the sacroiliac centres agree to 0.2 mm.

**What it costs.** The skull's orbit cone is much taller than the globe, so the carve raises the
brain's underside about 20 mm over each orbit: a smooth lift, not a gouge, but larger than life.
The same hand-kept coupling (the carve in two files, `FLOOR_MM`, `CONUS_TIP_Y`) is a trap, recorded
in CLAUDE.md. The parotid still overlaps the ramus by 0.29 mm.

**Rejected.** Moving the eyes (the eyes were not wrong: the skull's orbits and the optic nerves are
placed around them, so moving them would shift those to relieve one overlap, and Gray's has the
brain resting on the orbital roof, not the globe beneath the brain). Accepting the overlaps (a
brain inside an eye reads as a bug, and the limitations file is for what cannot be drawn, not what
was not corrected). Shrinking the orbit cone to the globe (the skull's orbit would no longer match
the orbit the rest of the skull is built around).

## ADR-054 — The Muscles layer: regional groups attached to this skeleton, driven through muscle tone

The skeleton (ADR-050) made a muscle layer possible and showed what it must not be: a set of
free-floating slabs. Seven scaffold stubs existed (each under 1,500 triangles); a visitor who
switches Muscles on expects to see where each muscle runs and what it does when a drug acts.

**The decision.** Muscles are a second layer, `'muscles'`, under the contract of ADR-048 (drawn while
the layer is on or the organ is selected, built lazily, cached), with its own look (`MUSCLE_TINT`
0xb5524a, `MUSCLE_DENSITY` 0.5, `MUSCLE_ACTIVITY_COLOUR_MIX` 0.55, display constants) and its own
budget, `LAYER_BUDGET.muscles` 64,000 (the sum of the per-organ figures; measured 48,696). The Layers
control gains a Muscles row between Bones and Vessels, the store a `musclesVisible` flag and the
share link the name `muscles`. They are seven REGIONAL organs, not one (the same reasoning as the
skeleton: each wants its own framing, tree and triangle entry): head and neck, chest wall,
abdominal wall, back, shoulder and arm, hip and thigh, pelvic floor, 228 parts in all. Each muscle is
routed from its origin to its insertion on THIS model's bones, with landmarks snapped to the
nearest bone surface and every vertex pressed out of bone, so the muscles agree with the skeleton
the visitor can switch on beside them. **Drives go through muscle tone, not through a new path.**
`neuro.muscleTone` already reached `mind.ts`, the lungs (flaccid paralysis stops ventilation, rigidity
stiffens the chest wall) and shivering, and rocuronium, succinylcholine, neostigmine and dantrolene
already write it; the anatomy deriver turns it into `rigidity` and `paralysis`. So the layer needed
no engine change, and a neuromuscular blocker shows on the muscles by the same bus as everything
else (rule 2). (A claim that the blockers act only through tidal volume was made earlier in the
round and was wrong; propofol's separate `neuromuscularBlock` path is the one that pushes tidal
volume.) The macroscopic muscles change colour and glow and never move; the display motions are the
intercostals with the breath and the hyoid group with the swallow.

**What went wrong on the way.** The first pass left the iliacus 17.3 mm into the large intestine and
the psoas major 7.4 mm into the pancreas, and the vertex-level bone clearance hid large sheet
triangles whose centroids dip into bone (up to 5.9 mm). Shaping by Gray's descriptions brought the
iliacus to 12.2 mm and the psoas major to 1.5 mm; the iliacus remainder is a conflict between the
stylised colon and the pelvis that no muscle can fix (section 21).

**Rejected.** One muscle organ (about 230 parts could be neither picked nor budgeted). Moving the
organs to give the muscles room (the iliacus conflict is the colon lying on the iliac bone, and
moving the colon would reopen every neighbour measured in the last two rounds). A per-muscle
force, fatigue or metabolism model (no sourced magnitudes in this project; stated in section 21).
Giving each blocker its own muscle path (the one tone signal already carries them all).

## ADR-055 — The glass always encloses the muscles

With the Muscles layer on, the hip and thigh muscles stood 13.3 mm outside the glass body, the back
7.5 mm, the abdominal wall 5.5 mm and the chest wall 4.8 mm: an écorché figure wearing a skin too
small for it. The old regression bound (8 mm) had been written to tolerate overshoot, and it failed.

**The decision.** The glass encloses the muscles whether or not the layer is on. Muscle organs stay
out of the outline fit, because the outline is built in a worker at boot and no muscle mesh exists
then; instead `organSamples.ts` carries a 21-row table, `BODY_WALL_MUSCLE_ROWS`, derived in prose
from the outermost muscle vertex per 24 mm height band and side (pectoral region, costal margin,
rectus, back, the hip edge and the neck at the head margin), mirrored across the midline and inset
by the margin minus 1 mm, with `MUSCLE_SKIN_M` 0.001 m as the display skin thickness. The thighs
follow the hip width through the existing outline rule, and `outlineModel.ts` is unchanged. The
test is a containment test in three bodies (male, female, 28 weeks): each muscle organ's worst
vertex is at least 1 mm inside the glass (worst margins from -1.4 mm to -12.0 mm). The default
silhouette is slightly fuller; it was looked at and reads as a human torso, not a bloated one.

**Rejected.** Growing the glass only while the layer is on (the silhouette would change under the
visitor's hand, and the glass would have to be rebuilt in the worker on each toggle). Tolerating
overshoot, with a larger bound (it hides exactly the regression the test exists to catch).
Fitting the outline to lazily built muscle meshes (the reason layer organs are excluded in
ADR-048).

## ADR-056 — The sarcomere slides: filaments keep their length

The first sarcomere animation, in the magnified biceps, SCALED the thin filaments as the muscle
became active. That is the opposite of the sliding-filament account in Guyton and Hall: the
filaments do not change length, they slide past each other, and a diagram that shows them
shortening teaches the wrong mechanism in an organ whose purpose is to teach the right one.

**The decision.** The animation is per vertex (`slideY` in the detail file). The Z discs approach
the M line; the thin filaments, with troponin and tropomyosin, translate rigidly with their Z disc;
the thick filaments and the A band stay fixed; and the I band, the H zone and titin change length
because the filaments slide and not because anything was scaled. `SHORTEN` 0.18 is the display
constant for Z-disc travel. Measured from rest to full activity on the schematic (mm): A band
6.0000 to 6.0000, thick filament 6.0000 to 6.0000, thin filament 4.0000 to 4.0000, I band (half)
2.20 to 1.26, H zone 2.40 to 0.53, titin 2.23 to 1.29. The junction's vesicle shuttle follows the
same muscle-activity signal, and its summary states mechanisms only, with no dosing. Exertion
reached only 0.27 activity in the render, so the visible shift between rest and exercise is subtle.

**Rejected.** Keeping the scaling and calling it a diagram (a learner cannot tell it from the
mechanism). Freezing the sarcomere (the point of the junction and sarcomere pair is that a
blocker and a contraction change what is drawn). Exaggerating `SHORTEN` to make exercise visible
(the figure would no longer resemble the measured proportions of the bands).

## ADR-057 — The glass body is a layer a visitor can switch off, on by default

The see-through skin (ADR-037) was always drawn. A visitor who wanted to see only the organs had
no way to remove it, and with the Muscles layer off the glass was the one thing left between them
and the viscera.

**The decision.** The glass becomes the first row of the Layers control, "Glass body", ON at start,
so the first view is unchanged. Switching it off hides it completely, including the one-third
ghost it keeps while an organ is open. The outline's own fade target becomes 0, so it eases out
rather than popping. The chip's count leaves it out and still counts only the layers a visitor
adds, so the default view still reads "Layers". Share links carry it as a separate strict key,
`glass`, which may be only `0` or `1`. It is written only as `glass=0`, and an absent key means on.

**Rejected.**
- Counting it in the chip: the untouched default would read "Layers, 1 on" although nothing had
  been added.
- Making it a member of `layers`: every link made before the change carries a `layers` list
  without it, so opening an old link would switch the glass off.
- A separate corner switch: the corner switches were folded into this one control for the room
  they took on a phone (ADR-048).

## ADR-058 — A sex-specific layer organ is a twin organ, not a branch inside one builder

The pelvic floor had one geometry for both bodies. In a female body its external urethral
sphincter sat at the male membranous urethra and surrounded nothing. The perineal membrane was
two wings with the midline open, so it was pierced by neither the urethra nor the vagina.

**The decision.** The codebase already gives a body its own organs with `sex` in `organs.json`
(prostate, testes, penis, uterus, ovaries, vagina). The female pelvic floor is therefore a twin
organ, `pelvic_floor_muscles_female`, placed on this female body's own urethra, vagina and anal
canal. It has two female-only parts, the compressor urethrae and the sphincter urethrovaginalis.
The existing organ gets `sex: male` and stays byte-identical. Layer organs now honour `sex` the way
default organs do (`layerOrganInBody` in `src/render/organs/layers.ts`). After a sex switch, a
selected organ the body lacks is cleared, and the pelvic floor moves to its twin.

**Rejected.**
- A body-dependent branch inside one builder: layer meshes are built lazily and cached, so a
  cached mesh would go stale on a sex switch, and the builder would need the body at build time.
- Reshaping the shared geometry into a compromise that fits neither body.

## ADR-059 — A fluid enters the body with its water

The whole-project audit found that 1 L of normal saline drove serum sodium from 142 to 157 mEq/L
and chloride from 104 to 118 in an hour. A payload's solute was added to the pools, while its
water, tagged isotonic, was kept out of the concentration step that mixes it. So the salt
arrived without the water it is dissolved in.

**The decision.** `applyPayload` mixes water and solute together into an extracellular pool of
0.2 × body mass: c' = (cE + m)/(E + V) for sodium, potassium, chloride, bicarbonate and calcium.
The water stays tagged isotonic, so it is not diluted a second time, and glucose still enters
once. Plasma leaving the vessels (outward refill and capillary leak) is tagged too, so it no longer
concentrates sodium. Inward refill is left untagged on purpose: this kidney excretes no sodium,
and inward refill is what balances its urine water. One litre of saline now moves sodium from
142 to 143.4 and chloride from 104 to 107.9. The Adrogué–Madias formula is a cited check in the
test, not a model constant.

**Rejected.**
- Mixing into total body water: the infusate stays extracellular in this model, which has no
  intracellular water shift.
- Tagging inward refill as well: resting sodium then drifted from 142 to 156.6 in 24 h, and the
  homeostasis potassium test failed.

## ADR-060 — The antifibrinolytic direction is clot stability, not clotting-factor activity

Tranexamic acid is the only drug that writes `blood.coagulation` with a positive sign. Its data
note calls the positive direction antifibrinolytic. `coagulation.ts` turned any positive value
into factor activity above normal, so the drug read INR 0.60 and aPTT 18 s, results an
antifibrinolytic never produces.

**The decision.** The negative direction of the effect sets factor activity (INR, aPTT). The
positive direction becomes `clotStability`, which multiplies only the ceiling of the
bleed-stopping process. Tranexamic acid now reads INR 1.00 and aPTT 30.0 s. A 10 mL/min bleed
treated with it reaches haemostasis 0.797 at 9 min, against 0.596 without it.

**Rejected.**
- A separate fibrinolysis target with tranexamic acid moved onto it. This is the cleaner model,
  but it needs regenerated drug data. An online ingest on 2026-11-27 did not reproduce the
  committed data byte for byte, so the data could not be regenerated reproducibly.
- Clamping factor activity at 1: that would hide the antifibrinolytic effect on bleeding
  entirely.

**Cost.** Heparin given with tranexamic acid nets on one effect, so its aPTT reads shorter than
heparin alone (section 22 of the limitations).

## ADR-061 — No effect target may be silently dead

The audit found twelve effect targets that data or code wrote and nothing read. That was the
trap CLAUDE.md had warned of, and every test still passed. Atorvastatin and allopurinol, whose
only effects are on such targets, did nothing at all. Thyroxine's metabolic effect was described
as slow when it was absent.

**The decision.**
- `src/data/notModelled.json` lists each such target with a plain label and a one-sentence reason
  (what the model lacks), with no numbers.
- `tests/sim/effect-targets.test.ts` reads the source text and the data files. It fails when a
  target is written but neither read nor listed, when a listed target is in fact read (so the
  list cannot go stale), and when a registry target is none of these.
- The drug page shows "Not simulated in this model: <label>. <reason>" for each of a drug's
  effects on a listed target.
- `resp.cough` was made live instead of listed. It is a display signal of the anatomy deriver,
  shown on the larynx and the tracheal mucosa, because a cough is a sign the body visibly gives.

**Rejected.**
- Wiring each target with a plausible gain: that breaks the first rule, which forbids an
  invented number.
- Deleting the writes: they live in generated data, and a drug's receptor pharmacology is worth
  showing even where its downstream effect is absent.
- A runtime read-tracker: it cannot prove a read that happens only in a rare state, and a static
  scan sees every literal reader.

## ADR-062 — The measurement toolkit lives in the repository

Every audit round measured the app with scratch scripts: screenshots with layout checks,
readability metrics, the reveal probe and organ-overlap geometry. They lived in the
session's scratch folder. When the cloud container was replaced, they went with it, and the
second round's agents could not verify their own work until the tools were rebuilt.

**The decision.** The tools live in `tests/qa/` with a README that says what each number
means and where it can mislead:
- `shot.cjs`, `metrics.cjs`, `reveal.cjs` and `common.cjs` are browser tools under plain node.
- `geometry.ts` runs under vite-node.

They measure the app as it is and never change it. The `.cjs` files are outside ESLint and keep
working when the TypeScript project is broken, which is when a screenshot is most wanted.
`geometry.ts` is type-checked and linted like any source. None of them runs in CI or under
vitest: they are probes, run one process at a time, with at most two browsers across all
processes.

**Rejected.**
- Running them in CI: software WebGL on a shared runner makes their timings and screenshots
  unreliable, and a flaky gate is worse than none.
- Keeping them out of the repository: a replaced container erases them.

## ADR-063 — Organs press on one another; a contact is carved, not overlapped

The geometry audit found organs drawn inside one another:
- the heart 33 mm inside the left lung;
- the liver and stomach 29 mm into each other;
- the right adrenal mostly inside the liver;
- the bladder 13 mm into the prostate.

Each organ had been drawn on its own. Gray's describes these organs as touching, with
impressions where they meet: the cardiac notch, the gastric and renal impressions of the liver,
the spleen's gastric and renal impressions.

**The decision.** Where two organs meet, the smaller or less connected one is cut by the other's
own shape, with a 0.8 mm display gap (`seenFrom`, `pressedBy` in `models.ts`).
- The lungs are cut by the heart grown 8 mm, which gives the cardiac notch.
- The liver is cut by the stomach, the right kidney, the right adrenal and the gallbladder.
- The spleen and the pancreas are cut by their neighbours.
- The breasts are draped on the chest wall.

Where the resting surface must follow another organ, a generated table holds it, as `FLOOR_MM`
holds the skull's floor under the brain: `LIFT_MM10` holds the diaphragm's dome on the liver and
stomach, and `CHEST_WALL_FRONT_MM` holds the breasts' drape. Contacts that are anatomy are kept
and argued: the ureter in the bladder wall, the cervix in the vaginal vault, the oesophagus at the
cardia.

**Rejected.**
- Shrinking organs until they stop touching: that loses the impressions that teach how the
  organs lie.
- Moving the heart or the brain: too much hangs on them (vessels, conduction, the brain's carve
  over the orbits).

**Cost.** Each generated table must be regenerated when the organ it was fitted to is redrawn.
CLAUDE.md lists them.

## ADR-064 — Pregnancy moves every soft structure through one fold-free field

The first pregnancy displacement pushed a LIST of abdominal organs out of the growing uterus.
The organs it moved were driven into the ones it did not: at 40 weeks the diaphragm sat 34 mm
inside the right lung and the stomach 17 mm inside the heart. It also drove organs back into the
spine, and the vessel and nerve overlays stayed where they were.

**The decision.** One continuous, injective field is applied to EVERY soft structure in its
reach: every organ except the bones, the uterus and the fetus, the muscles, the vessels, the
nerves and the hormone anchors. An injective map cannot make two shapes overlap that did not
overlap before, so the only new contacts possible are against the bones, which do not move. Those
are measured.
- **Direction.** The field is radial from a source low and back inside the uterus, with its reach
  shortened for rays pointing backward, down and sideways. The uterus grows forward and up, not
  into the spine.
- **Overlays.** The vessels and nerves apply it in their vertex shaders, so a week change
  rebuilds nothing.
- **Size.** It comes from the model's own uterus. The diaphragm's resulting 28 mm rise at term is
  checked against, not fitted to, the cited 1.5–4 cm and about 5 cm.
- **Result.** At 28 and 40 weeks the pairs deeper than the non-pregnant body by more than 0.5 mm
  went from 46 and 49 to none.

**Rejected.**
- A list of displaced organs, however long: every organ left off it becomes a collision.
- A physics simulation of soft tissue: it is far beyond a 10 ms frame, and no sourced tissue
  constants were available.
- Shrinking the uterus to fit: the fundal heights are cited.

**Not yet done** (being fixed): an opened organ's interior parts still sit where the undisplaced
organ was.

## ADR-065 — Alarm tags measure their room, and an alarm is never hidden

On small and landscape phones the column of condition tags ran over the permanent disclaimer
footer and over an open sheet's Close button. CSS rules hid the tags in some layouts to avoid
this, which is worse: an alarm that is not shown.

**The decision.** `ConditionStack` measures the free room for the tags: below the HUD, beside any
open sheet or card, above the bottom bar, and clear of the brain scan. It shows the most severe
tags that fit, then a "+N more" chip in the colour of the worst hidden alarm. The chip opens the
full list in a scrollable popover. The CSS that hid tags was removed. Accessible names and
severity order are kept.

**Rejected.**
- Shrinking the tags below the type scale (ADR-038).
- Letting them scroll in place: a scrolled-away alarm is as hidden as a hidden one, and nothing
  says it is there.

## ADR-066 — The lymphatic system is a layer, laid along the vessels

The body had lymphoid organs (spleen, thymus, tonsils, Peyer's patches, appendix) but not the
system that joins them: no nodes, no trunks, no thoracic duct. A visitor who switched on the
infection model saw fever and white cells rise, but nothing between the infected tissue and the
blood.

**The decision.** The lymphatic system is one layer organ, `lymphatics`, under a Lymph row of the
Layers control. It obeys the same contract as Bones and Muscles: lazy build, its own budget,
landmark rows for the glass.
- **Placement.** The regional node groups are laid along this model's own vessel centrelines,
  as Gray's places nodes along vessels.
- **The ducts.** The cisterna chyli lies at L1–L2. The thoracic duct runs up through the aortic
  hiatus and the posterior mediastinum to the left venous angle, and the right lymphatic duct
  ends at the right one.
- **The magnified node.** A schematic lymph node shows its internal architecture, as the biceps
  shows a sarcomere.
- **The drives** are display signals through the one signal path. The nodes follow the immune
  activation the infection model already computes. The duct flow follows exertion, the muscle
  pump of Guyton and Hall. No lymph flow or node size is simulated, and the weights are display
  choices.

**Rejected.**
- Redrawing the spleen, thymus and tonsils inside the layer: they exist, and two copies would
  disagree.
- Simulating lymph flow from the fluid model: its "inward refill" lumps lymph with capillary
  reabsorption, and splitting it would need constants that are not sourced here.
- A node count per group from a textbook: counts vary widely between bodies. The groups are
  schematic, and the data says so.

## ADR-067 — The organs under the diaphragm ride the breath with it

The diaphragm is carried down 16 mm on inspiration by a display offset, while the liver,
gallbladder, stomach and spleen stood still. After the contact fixes of rounds 2 and 3, the
dome dipped up to 16 mm into those organs at every breath. In a real body they descend with it.

**The decision.** The diaphragm and those four organs share ONE rigid display offset, so their
contact holds through the whole breath. The amplitude stays a display amplitude. The kidneys
are not carried, because no excursion ratio was found to cite, and a guessed one would break
the first rule. Reduced motion freezes all five.

**Rejected.**
- Shrinking the dome's travel until it stops entering the liver: the breath would no longer
  read at a glance.
- Moving the kidneys by the same amount: they move less than the liver, and the size of that
  difference is unsourced here.

**Not done.** The vessel overlay does not follow the breath, so at full inspiration the
vessels at those organs are up to 16 mm off.

## ADR-068 — The phone's home view fits the body as measured

CLAUDE.md promised that portrait screens pull the camera back so the whole body sits between
the HUD and the dock. The body has since grown a skull, ears and neck organs, and the bones and
muscles layers add width and height. In the home view the HUD's readout card covered the head
(9,460 px² at 390×844).

**The decision.** On portrait screens, `OrbitRig.setHomeFraming` fits the body's MEASURED
extent into the strip that the MEASURED HUD and bottom bar leave free, and aims at that strip's
centre. The extent is taken from every drawn organ's geometry, so a layer that is on counts.
The HUD rects are read the way `Viewer.measureViewport` already read the open panel's. Wide
screens keep their framing, and the desktop distance is unchanged.

**Rejected.**
- A fixed pull-back per phone size: the next organ or layer would break it again.
- Shrinking the HUD further: it is already at the smallest legible scale (ADR-038).
