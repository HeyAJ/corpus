'use strict';
/*
 * THE REVEAL PROBE: do an organ's finer structures show and hide when they should?
 *
 *   node tests/qa/reveal.cjs <male|female|female28>      env ONLY=id,id  CORPUS_URL
 *
 * The rule under test (src/render/anatomy/detail/reveal.ts, ADR-045): a child part is shown when its
 * parent or a sibling is the selected or flown-to part, or when the camera is close to the parent
 * AND zoomed in past the framing distance. Opening an organ must therefore show NO child, and
 * flying to the parent that has the most children must show ALL of them.
 *
 * WHY IT EXISTS. The first run of this probe over every organ was 31 of 32 and caught the right
 * adrenal revealing all nine of its children the moment it opened (an absolute 0.13 m floor reached
 * from the framing distance); the re-run was 32 of 32. CLAUDE.md asks for it after any change to
 * reveal.ts, and the script that did it was lost with its container.
 *
 * HOW IT READS THE SCENE. `Viewer.revealState` (a getter documented "for probes") returns the open
 * organ's every child part and how far it is revealed, 0 to 1, after the fade. The parent of each
 * child comes from the atlas JSON on disk (src/data/anatomy/<atlas>.json, the `parent` field), so the
 * probe never reaches into the renderer's private state and adds nothing to the app.
 *
 * WHAT COUNTS. "None shown on open" means the largest reveal among all children, after the camera
 * has settled, is under OPEN_MAX. "All shown" means every descendant of the chosen parent reaches
 * SHOWN_MIN. A failure is retried once with a longer wait before it is counted, because under
 * software WebGL a frame can take a second and a fade that has merely not advanced yet looks like a
 * wrong answer.
 */
const C = require('./common.cjs');

/** A child counts as hidden below this reveal (a fade that has not started is exactly 0). */
const OPEN_MAX = 0.05;
/** A child counts as shown at or above this reveal (the fade-in takes 0.35 s, so 1 is reached). */
const SHOWN_MIN = 0.9;

async function reveal(page) {
  return page.evaluate(() => window.__corpus.viewer.revealState);
}

/** Poll until `pred(state)` is true or the time is up; returns the last state read. */
async function pollReveal(page, pred, timeoutMs) {
  const end = Date.now() + timeoutMs;
  let state = await reveal(page);
  while (!pred(state) && Date.now() < end) {
    await page.waitForTimeout(250);
    state = await reveal(page);
  }
  return state;
}

async function openOrgan(page, def, ctx) {
  await C.resetUi(page);
  await C.applyToken(page, 'organ_' + def.id, ctx);
}

/** One attempt at one organ. `slow` lengthens every wait for the retry. Returns a result object. */
async function probe(page, def, slow) {
  const ctx = { organ: null };
  await openOrgan(page, def, ctx);
  // The open organ's camera flight and any proximity reveal need a few frames to finish.
  await page.waitForTimeout(slow ? 8000 : 3000);
  const open = await reveal(page);
  const ids = Object.keys(open);
  if (ids.length === 0) return { kind: 'none', children: 0 };

  const maxOpen = Math.max(...Object.values(open));
  const shownOnOpen = Object.entries(open).filter(([, v]) => v >= OPEN_MAX).map(([k]) => k);

  // Parent relations from the atlas file, restricted to the children this body actually built.
  const parentOf = new Map(C.atlasParts(def.atlas).filter((p) => p.parent).map((p) => [p.id, p.parent]));
  const kids = new Map();
  for (const id of ids) {
    const parent = parentOf.get(id);
    if (!parent) continue;
    if (!kids.has(parent)) kids.set(parent, []);
    kids.get(parent).push(id);
  }
  if (kids.size === 0) return { kind: 'noparents', children: ids.length, maxOpen, shownOnOpen };
  // The parent with the most direct children; ties keep the first in file order.
  let best = null;
  for (const [parent, list] of kids) if (!best || list.length > best.list.length) best = { parent, list };
  const descendants = [];
  const walk = (p) => {
    for (const c of kids.get(p) || []) {
      descendants.push(c);
      walk(c);
    }
  };
  walk(best.parent);

  await page.evaluate((id) => window.__corpus.viewer.focusPart(id), best.parent);
  const after = await pollReveal(page, (st) => descendants.every((d) => (st[d] ?? 0) >= SHOWN_MIN), slow ? 25000 : 10000);
  const missing = descendants.filter((d) => (after[d] ?? 0) < SHOWN_MIN);
  return {
    kind: 'ok', children: ids.length, maxOpen, shownOnOpen, parent: best.parent, direct: best.list.length,
    descendants: descendants.length, missing, minShown: Math.min(...descendants.map((d) => after[d] ?? 0)),
  };
}

function verdict(r) {
  if (r.kind === 'none') return { pass: true, text: 'no finer structures' };
  if (r.kind === 'noparents') return { pass: r.shownOnOpen.length === 0, text: 'children=' + r.children + ' but the atlas file names no parent for them; open max ' + r.maxOpen.toFixed(2) + (r.shownOnOpen.length ? ' SHOWN ON OPEN: ' + r.shownOnOpen.slice(0, 5).join(',') : '') };
  const openOk = r.shownOnOpen.length === 0;
  const focusOk = r.missing.length === 0;
  const text = 'children=' + r.children + ' openMax=' + r.maxOpen.toFixed(2) +
    (openOk ? '' : ' SHOWN ON OPEN: ' + r.shownOnOpen.slice(0, 6).join(',') + (r.shownOnOpen.length > 6 ? ',+' + (r.shownOnOpen.length - 6) : '')) +
    '  focus ' + r.parent + ' (' + r.direct + ' direct, ' + r.descendants + ' in all) minShown=' + r.minShown.toFixed(2) +
    (focusOk ? '' : ' NOT SHOWN: ' + r.missing.slice(0, 6).join(',') + (r.missing.length > 6 ? ',+' + (r.missing.length - 6) : ''));
  return { pass: openOk && focusOk, text };
}

async function main() {
  const bodyArg = process.argv[2];
  const bodies = { male: null, female: 'female', female28: 'female28' };
  if (!(bodyArg in bodies)) {
    console.error('usage: node tests/qa/reveal.cjs <male|female|female28>   (env ONLY=id,id)');
    process.exit(2);
  }
  const only = process.env.ONLY ? new Set(process.env.ONLY.split(',').map((s) => s.trim())) : null;
  const release = await C.acquireSlot();
  // A phone-sized touch viewport would add the sheet's framing; a desktop one is the common case.
  const { browser, page, problems, url } = await C.openPage(C.parseSize('desktop'));
  let failures = 0;
  let count = 0;
  try {
    await C.boot(page, url);
    if (bodies[bodyArg]) await C.applyToken(page, bodies[bodyArg], { organ: null });
    const sex = bodyArg === 'male' ? 'male' : 'female';
    const weeks = bodyArg === 'female28' ? 28 : 0;
    const organs = C.organList().filter((o) => (!o.sex || o.sex === sex) && (!o.pregnancyOnly || weeks >= 8));
    console.log('REVEAL body=' + bodyArg + ' organs=' + organs.length + (only ? ' (ONLY ' + [...only].join(',') + ')' : ''));
    for (const def of organs) {
      if (only && !only.has(def.id)) continue;
      count += 1;
      let r;
      let v;
      try {
        r = await probe(page, def, false);
        v = verdict(r);
        if (!v.pass) {
          // A failure is retried once with longer waits before it counts.
          const first = v.text;
          r = await probe(page, def, true);
          v = verdict(r);
          if (!v.pass) v.text = v.text + '   [first try: ' + first.slice(0, 80) + ']';
          else v.text = v.text + '   [passed on retry]';
        }
      } catch (e) {
        v = { pass: false, text: 'ERROR ' + String(e && e.message ? e.message : e).split('\n')[0] };
      }
      if (!v.pass) failures += 1;
      console.log((v.pass ? 'PASS ' : 'FAIL ') + def.id.padEnd(30) + v.text);
    }
  } catch (e) {
    problems.push('run: ' + String(e && e.message ? e.message : e).slice(0, 300));
  } finally {
    await browser.close().catch(() => undefined);
    release();
  }
  console.log('SUMMARY organs ' + count + ' failures ' + failures);
  if (problems.length) {
    console.log('PROBLEMS: ' + problems.length);
    for (const p of problems) console.log('  ' + p);
  } else console.log('no console errors');
  process.exit(failures || problems.length ? 1 : 0);
}

main();
