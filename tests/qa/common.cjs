'use strict';
/*
 * SHARED PLUMBING FOR THE BROWSER TOOLS IN tests/qa (shot.cjs, metrics.cjs, reveal.cjs).
 *
 * WHY A COMMON FILE. The three browser tools all have to do the same four fiddly things before
 * they can measure anything: wait for a free browser slot, start Chromium with software WebGL,
 * boot the app so that `window.__corpus` is usable, and put the interface into a named state
 * through the store. They were separate scratch scripts that had drifted apart (one waited for the
 * welcome dialog, one did not, one stubbed the HMR socket, one let an unrelated agent's edit
 * reload the page mid-capture). Keeping one copy means a fix to the boot sequence reaches all of
 * them. This is a .cjs file on purpose: ESLint ignores *.cjs (see .eslintrc.cjs) and the tools
 * run under plain `node` with no build step, so they keep working when the TypeScript project is
 * broken, which is precisely when someone needs a screenshot.
 *
 * EVERYTHING HERE READS THE APP AS IT IS. Nothing in this file edits application code, and the
 * only way it changes the app is the way a visitor or the dev console could: store actions that
 * exist in src/ui/store.ts and intents that exist in src/bridge/types.ts.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..');

/* ----------------------------------------------------------------- viewport parsing */

/**
 * `phone` is 390x844 and `desktop` 1440x900; anything else must be WxH. Touch emulation follows
 * the width (<= 720 is a phone, the app's own breakpoint) unless env TOUCH=1|0 overrides it.
 * deviceScaleFactor is 2 on phones and 1 elsewhere (env DSF): a phone screenshot at 1x would
 * hide the sub-pixel text problems the readability tool exists to find.
 */
function parseSize(arg) {
  let width;
  let height;
  if (arg === 'phone') [width, height] = [390, 844];
  else if (arg === 'desktop') [width, height] = [1440, 900];
  else {
    const m = /^(\d+)x(\d+)$/.exec(arg || '');
    if (!m) throw new Error('size must be phone, desktop or WxH, got "' + arg + '"');
    width = Number(m[1]);
    height = Number(m[2]);
  }
  const phoneWidth = width <= 720;
  const touch = process.env.TOUCH === '1' ? true : process.env.TOUCH === '0' ? false : phoneWidth;
  const dsf = process.env.DSF ? Number(process.env.DSF) : phoneWidth ? 2 : 1;
  return { width, height, touch, dsf, prefix: phoneWidth ? 'p_' : 'd_' };
}

/* ----------------------------------------------------------------- two-slot browser lock */

const SLOTS = 2;
const STALE_MS = 15 * 60 * 1000;

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM means the process exists but is not ours: it is alive.
    return e.code === 'EPERM';
  }
}

/**
 * Wait for one of two slots and return a release function. The machine has memory for two
 * software-GL Chromium instances and no more (a third took everyone's work down with it, which is
 * the whole reason this lock exists), and agents run these tools from separate processes, so the
 * lock has to live on the filesystem. `mkdir` is atomic, so a directory is the lock. A slot whose
 * owner pid is gone, or that has no owner and is old, is stale (a killed run never released it)
 * and is removed.
 */
async function acquireSlot() {
  const started = Date.now();
  for (;;) {
    for (let i = 0; i < SLOTS; i++) {
      const dir = path.join(os.tmpdir(), 'corpus-qa-slot-' + i);
      try {
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'pid'), String(process.pid));
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          try {
            fs.rmSync(dir, { recursive: true, force: true });
          } catch (_) {
            /* nothing to do: the next run's stale check removes it */
          }
        };
        process.on('exit', release);
        for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { release(); process.exit(130); });
        return release;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        let stale = false;
        try {
          const pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
          stale = !pidAlive(pid);
        } catch (_) {
          // No pid file: either the owner is between mkdir and writeFile, or it died there.
          try {
            stale = Date.now() - fs.statSync(dir).mtimeMs > 30000;
          } catch (_2) {
            stale = false;
          }
        }
        try {
          if (!stale && Date.now() - fs.statSync(dir).mtimeMs > STALE_MS) stale = true;
        } catch (_) {
          /* gone already */
        }
        if (stale) fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    if (Date.now() - started > 30 * 60 * 1000) throw new Error('no browser slot free after 30 minutes');
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/* ----------------------------------------------------------------- browser and boot */

const CHROMIUM_ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

/**
 * Launch Chromium and open a page the way the app expects to be opened.
 *
 * The init script does two things before any app code runs. (1) It replaces WebSocket for Vite's
 * HMR channel with an object that never opens: another agent saving a file would otherwise make
 * the dev server tell this page to reload, and a screenshot would photograph a half-loaded app
 * (it happened). Only the 'vite-hmr' and 'vite-ping' sub-protocols are stubbed, so any other
 * socket still works. (2) It writes the localStorage keys that dismiss the welcome dialog and the
 * first-visit hint, unless FRESH=1, because both would otherwise cover the stage in every shot.
 */
async function openPage(size, opts = {}) {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ args: CHROMIUM_ARGS });
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.dsf,
    isMobile: size.touch,
    hasTouch: size.touch,
  });
  const storage = {};
  if (process.env.FRESH !== '1') {
    storage['corpus.firstRunAccepted.v1'] = 'true';
    storage['corpus.hintTapOrgan.v1'] = 'true';
  }
  if (process.env.STORAGE) Object.assign(storage, JSON.parse(fs.readFileSync(process.env.STORAGE, 'utf8')));
  await context.addInitScript((entries) => {
    const Real = window.WebSocket;
    function Fake() {
      return {
        readyState: 0, send() {}, close() {}, addEventListener() {}, removeEventListener() {},
        dispatchEvent() { return false; }, onopen: null, onclose: null, onerror: null, onmessage: null,
      };
    }
    window.WebSocket = function (url, protocols) {
      const p = Array.isArray(protocols) ? protocols.join(',') : String(protocols || '');
      if (/vite-hmr|vite-ping/.test(p)) return Fake();
      return protocols === undefined ? new Real(url) : new Real(url, protocols);
    };
    window.WebSocket.prototype = Real.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) window.WebSocket[k] = Real[k];
    try {
      for (const k of Object.keys(entries)) window.localStorage.setItem(k, entries[k]);
    } catch (_) {
      /* storage blocked: the dialog will show, which the shot will then record */
    }
  }, storage);
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push('console: ' + m.text().slice(0, 300));
  });
  page.on('pageerror', (e) => problems.push('pageerror: ' + String(e).slice(0, 300)));
  return { browser, context, page, problems, url: process.env.CORPUS_URL || 'http://localhost:5173/' };
}

/**
 * Load the app and wait until it is drawn and simulating: the canvas exists, the engine line has
 * gone and the first snapshot has reached the store. With `needHook` it also insists on
 * `window.__corpus`, which exists in dev builds only (App.tsx), because the store-driven states
 * cannot work without it and a clear failure beats a screenshot of the wrong thing.
 */
async function boot(page, url, needHook = true) {
  await page.goto(url, { waitUntil: 'load', timeout: 120000 });
  await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });
  await page.getByText('Starting body engine').waitFor({ state: 'detached', timeout: 120000 }).catch(() => undefined);
  if (needHook) {
    const ok = await page
      .waitForFunction(() => !!(window.__corpus && window.__corpus.store.getState().snapshot), null, { timeout: 120000 })
      .then(() => true, () => false);
    if (!ok) throw new Error('window.__corpus or the first snapshot never appeared: is CORPUS_URL a dev server (a production build has no hook)?');
  }
}

/**
 * Wait until every FINITE CSS animation or transition has finished, then two animation frames.
 * Ported from tests/e2e/helpers.ts: under software WebGL on a loaded machine a 300 ms sheet fade
 * can still be at opacity 0 a second after it starts, and a capture taken then reports text as
 * unreadable when nothing is wrong (the first audit's Food tab read 1.3:1 and was not a defect).
 * Infinite animations are skipped because they never finish; the wait gives up after maxMs.
 */
async function settle(page, maxMs = 8000) {
  await page
    .evaluate(async (limit) => {
      const finite = () =>
        document.getAnimations().filter((a) => {
          const it = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming().iterations : 1;
          return it !== Infinity && a.playState !== 'finished' && a.playState !== 'idle';
        });
      const deadline = performance.now() + limit;
      while (performance.now() < deadline) {
        const running = finite();
        if (running.length === 0) break;
        await Promise.race([
          Promise.all(running.map((a) => a.finished.catch(() => undefined))),
          new Promise((r) => setTimeout(r, 250)),
        ]);
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, maxMs)
    .catch(() => undefined);
}

/* ----------------------------------------------------------------- atlas data (read from disk) */

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(REPO, rel), 'utf8'));
}

/** organs.json organs, each with its atlas id (the `atlas` field, else its own id). */
function organList() {
  return readJson('src/data/organs.json').organs.map((o) => ({
    id: o.id, atlas: o.atlas || o.id, layer: o.layer || null, sex: o.sex || null, pregnancyOnly: !!o.pregnancyOnly,
  }));
}

/** The atlas parts of one atlas file: [{id, parent}]. The uterus file is the week-0 base file. */
function atlasParts(atlas) {
  const f = path.join(REPO, 'src/data/anatomy', atlas + '.json');
  if (!fs.existsSync(f)) return [];
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  return (j.parts || []).map((p) => ({ id: p.id, parent: p.parent || null }));
}

/* ----------------------------------------------------------------- named states */

const PANELS = {
  status: 'statusPanelOpen', physiology: 'physiologyPanelOpen', lab: 'labPanelOpen', endocrine: 'endocrinePanelOpen',
  impact: 'impactPanelOpen', environment: 'environmentPanelOpen', infection: 'infectionPanelOpen',
  receptor: 'receptorPanelOpen', blood: 'bloodPanelOpen', reproduction: 'reproductionPanelOpen', anatomy: 'anatomyPanelOpen',
};
const PANEL_TOGGLE = {
  status: 'toggleStatusPanel', physiology: 'togglePhysiologyPanel', lab: 'toggleLabPanel', endocrine: 'toggleEndocrinePanel',
  impact: 'toggleImpactPanel', environment: 'toggleEnvironmentPanel', infection: 'toggleInfectionPanel',
  receptor: 'toggleReceptorPanel', blood: 'toggleBloodPanel', reproduction: 'toggleReproductionPanel', anatomy: 'toggleAnatomyPanel',
};

/**
 * Put the INTERFACE back to the plain stage: no panel, sheet, menu, popover, selection, cut or
 * overlay. It never touches the simulation, so a body that was hurt or changed stays so (the
 * `reset` state is the one that restarts it). Each shot starts from here so that a state means
 * the same thing wherever it sits in the list.
 */
async function resetUi(page) {
  await page.evaluate(
    () => {
      const st = window.__corpus.store;
      const s = st.getState();
      s.setSelected(null);
      s.setSelectedPart(null);
      s.requestFocusPart(null);
      s.setCut(null);
      s.closePanels();
      s.setDrawer(false);
      s.setMenuOpen(false);
      s.setLayersOpen(false);
      s.setTool('none');
      s.setPadStep('idle');
      st.setState({
        vascularVisible: false, nervesVisible: false, hormonesVisible: false, activityVisible: false,
        bonesVisible: false, musclesVisible: false, lymphVisible: false, glassVisible: true,
      });
    },
  );
  await page.waitForTimeout(300);
}

/** Wait for the open organ's interior: the viewer has selected it and built its parts. */
async function waitInterior(page, id, timeoutMs) {
  await page.waitForFunction(
    (organ) => {
      const v = window.__corpus.viewer;
      return v.selected === organ && v.interiorReady;
    },
    id,
    { timeout: timeoutMs },
  );
}

async function waitSnapshot(page, predicateSource, arg, timeoutMs, what) {
  // The predicate is passed as source text so that one helper serves every wait.
  const ok = await page
    .waitForFunction(
      ({ src, a }) => {
        // eslint-disable-next-line no-new-func
        const fn = new Function('s', 'a', 'return (' + src + ')(s, a)');
        return fn(window.__corpus.store.getState().snapshot, a);
      },
      { src: predicateSource, a: arg },
      { timeout: timeoutMs },
    )
    .then(() => true, () => false);
  if (!ok) console.log('  note: timed out waiting for ' + what);
  return ok;
}

/**
 * Reach ONE state token. Tokens are joined with '+' by the caller (`organ_heart+panel_anatomy`).
 * Everything goes through the store the way the interface itself does (setSelected, toggleXPanel,
 * dispatch), never by writing the DOM. Panel tokens only open a panel that is closed, so
 * `organ_heart+panel_anatomy` does not close the Structures panel that selecting an organ opens.
 */
async function applyToken(page, token, ctx) {
  const m = /^(organ|part|panel|wait)_(.+)$/.exec(token);
  if (m && m[1] === 'wait') {
    await page.waitForTimeout(Number(m[2]) || 0);
    return;
  }
  if (m && m[1] === 'panel') {
    const key = m[2];
    if (!PANELS[key]) throw new Error('unknown panel "' + key + '" (known: ' + Object.keys(PANELS).join(', ') + ')');
    await page.evaluate(({ flag, toggle }) => {
      const s = window.__corpus.store.getState();
      if (!s[flag]) s[toggle]();
    }, { flag: PANELS[key], toggle: PANEL_TOGGLE[key] });
    return;
  }
  if (m && m[1] === 'organ') {
    const id = m[2];
    const def = organList().find((o) => o.id === id);
    if (!def) throw new Error('unknown organ "' + id + '"');
    if (def.layer) {
      // A layer organ is built when it is selected even with its layer off, but the share link and
      // a visitor turn the layer on first; do the same so the neighbours are drawn too.
      await page.evaluate((layer) => {
        const s = window.__corpus.store.getState();
        // The flag and the toggle come from a table because the third layer (lymph) was once sent to
        // the muscles' toggle by a two-way conditional, so `organ_lymphatics` switched on the wrong
        // layer and then photographed a body with no lymph in it.
        const LAYER = { bones: ['bonesVisible', 'toggleBones'], muscles: ['musclesVisible', 'toggleMuscles'], lymph: ['lymphVisible', 'toggleLymph'] };
        const [flag, toggle] = LAYER[layer];
        if (!s[flag]) s[toggle]();
      }, def.layer);
    }
    await page.evaluate((o) => window.__corpus.store.getState().setSelected(o), id);
    await waitInterior(page, id, 90000);
    ctx.organ = id;
    await page.waitForTimeout(1800);
    return;
  }
  if (m && m[1] === 'part') {
    // `part_<partId>` or `part_<organId>.<partId>`. A bare part id is looked up in the atlas files.
    let organId = ctx.organ || null;
    let partId = m[2];
    if (partId.includes('.')) [organId, partId] = partId.split('.');
    if (!organId) {
      const hits = organList().filter((o) => atlasParts(o.atlas).some((p) => p.id === partId));
      if (hits.length === 0) throw new Error('no atlas has a part "' + partId + '"');
      if (hits.length > 1) console.log('  note: part "' + partId + '" is in ' + hits.map((h) => h.id).join(', ') + '; using ' + hits[0].id);
      organId = hits[0].id;
    }
    if (ctx.organ !== organId) await applyToken(page, 'organ_' + organId, ctx);
    await page.evaluate((p) => {
      const s = window.__corpus.store.getState();
      s.setSelectedPart(p);
      s.requestFocusPart(p);
    }, partId);
    await page.waitForTimeout(2500);
    return;
  }
  switch (token) {
    case 'body':
      return;
    case 'welcome':
      if (process.env.FRESH !== '1') console.log('  note: "welcome" needs FRESH=1, otherwise the dialog was dismissed before the page loaded');
      return;
    case 'menu':
      await page.evaluate(() => window.__corpus.store.getState().setMenuOpen(true));
      return;
    case 'drugs':
      await page.evaluate(() => {
        const s = window.__corpus.store.getState();
        s.setDrawer(true, 'drugs');
        s.setTool('drugs');
      });
      return;
    case 'food':
      await page.evaluate(() => {
        const s = window.__corpus.store.getState();
        s.setDrawer(true, 'food');
        s.setTool('drugs');
      });
      return;
    case 'drugpage': {
      // As a visitor reaches it: open the sheet, type in its search field, tap the row. The row
      // exists only once the drug database (fetched on demand, ADR-040) has loaded.
      await applyToken(page, 'drugs', ctx);
      const input = page.locator('input[type="search"]').first();
      await input.waitFor({ state: 'visible', timeout: 30000 });
      await input.fill('Morphine');
      const row = page.locator('button[data-drug="morphine"]').first();
      await row.waitFor({ state: 'visible', timeout: 60000 });
      await row.click();
      await page.getByRole('radiogroup', { name: /Route and cited reference dose/ }).waitFor({ state: 'visible', timeout: 30000 });
      return;
    }
    case 'tool_body':
      await page.evaluate(() => {
        const s = window.__corpus.store.getState();
        s.closePanels();
        s.setTool('body');
      });
      return;
    case 'tool_procedure':
    case 'tool_defib':
      // ToolMode 'defib' is declared but nothing in the interface sets it: the defibrillator is the
      // pad flow inside the procedure card (ToolDock.pick). tool_defib is therefore that card with
      // the pads placed and the shock charged, the state a visitor sees one step before the shock.
      await page.evaluate((charged) => {
        const s = window.__corpus.store.getState();
        s.closePanels();
        s.setTool('procedure');
        s.setPadStep(charged ? 'charged' : 'placeRight');
      }, token === 'tool_defib');
      return;
    case 'overlays':
      await page.evaluate(() => window.__corpus.store.setState({ vascularVisible: true, nervesVisible: true, hormonesVisible: true }));
      return;
    // LAYER TOKENS. `resetUi` puts every layer back to its default before each state, so a layer
    // switched on by a PRE hook was switched off again before the shot was taken. A layer that a
    // state needs is therefore named in the state itself, where the reset cannot undo it, and
    // combines with the rest by `+` (`f40+muscles+vessels`). Bones and Muscles are built lazily on
    // first need, so each waits for its geometry before the next token (and the shot) goes on.
    case 'bones':
    case 'muscles':
    case 'lymph':
      await page.evaluate((layer) => {
        const s = window.__corpus.store.getState();
        const LAYER = { bones: ['bonesVisible', 'toggleBones'], muscles: ['musclesVisible', 'toggleMuscles'], lymph: ['lymphVisible', 'toggleLymph'] };
        const [flag, toggle] = LAYER[layer];
        if (!s[flag]) s[toggle]();
      }, token);
      await page.waitForTimeout(3500);
      return;
    case 'vessels':
      await page.evaluate(() => window.__corpus.store.setState({ vascularVisible: true }));
      await page.waitForTimeout(800);
      return;
    case 'glassoff':
      await page.evaluate(() => window.__corpus.store.setState({ glassVisible: false }));
      await page.waitForTimeout(800);
      return;
    case 'f40':
      await page.evaluate(() => {
        const d = window.__corpus.store.getState().dispatch;
        d({ type: 'SET_BODY', sex: 'female' });
        d({ type: 'SET_PREGNANCY', pregnant: true, weeks: 40 });
      });
      await waitSnapshot(page, '(s) => !!s && s.reproductive.sex === "female" && s.reproductive.pregnancy.pregnant && s.reproductive.pregnancy.gestationWeeks >= 39.5', null, 30000, 'a 40-week body');
      await page.waitForTimeout(4000);
      return;
    case 'fright':
      await page.evaluate(() => window.__corpus.store.getState().dispatch({ type: 'FRIGHTEN', intensity: 0.9 }));
      await page.waitForTimeout(4000);
      return;
    case 'alarm': {
      // A 2,000 mL haemorrhage, with the clock sped up until at least three conditions are firing
      // (a few seconds of wall time), then back to real time so the capture is not a blur.
      await page.evaluate(() => {
        const s = window.__corpus.store.getState();
        s.dispatch({ type: 'HAEMORRHAGE', volume_mL: 2000 });
        s.setTimeScale(30);
      });
      await waitSnapshot(page, '(s) => !!s && s.conditions.length >= 3', null, 90000, 'three conditions to fire');
      await page.evaluate(() => window.__corpus.store.getState().setTimeScale(1));
      await page.waitForTimeout(1000);
      return;
    }
    case 'arrest':
      await page.evaluate(() => window.__corpus.store.getState().dispatch({ type: 'FORCE_RHYTHM', rhythm: 'vfib' }));
      await waitSnapshot(page, '(s) => !!s && s.conditions.some((c) => c.id === "vfib" || c.id === "arrest")', null, 30000, 'the arrest condition');
      await page.waitForTimeout(1000);
      return;
    case 'female':
      await page.evaluate(() => window.__corpus.store.getState().dispatch({ type: 'SET_BODY', sex: 'female' }));
      await waitSnapshot(page, '(s) => !!s && s.reproductive.sex === "female"', null, 30000, 'a female body');
      await page.waitForTimeout(2500);
      return;
    case 'female28':
      await page.evaluate(() => {
        const d = window.__corpus.store.getState().dispatch;
        d({ type: 'SET_BODY', sex: 'female' });
        d({ type: 'SET_PREGNANCY', pregnant: true, weeks: 28 });
      });
      await waitSnapshot(page, '(s) => !!s && s.reproductive.sex === "female" && s.reproductive.pregnancy.pregnant', null, 30000, 'a 28-week body');
      await page.waitForTimeout(4000);
      return;
    case 'reset':
      await page.evaluate(() => window.__corpus.store.getState().dispatch({ type: 'RESET' }));
      await page.waitForTimeout(3000);
      await waitSnapshot(page, '(s) => !!s', null, 60000, 'the snapshot after reset');
      return;
    default:
      throw new Error('unknown state token "' + token + '"');
  }
}

/** Apply `a+b+c` in order. `ctx` remembers the open organ so a part token can follow it. */
async function applyState(page, name) {
  const ctx = { organ: null };
  for (const token of name.split('+')) await applyToken(page, token, ctx);
}

/**
 * States that change the SIMULATION rather than the interface. The interface reset between states
 * leaves them alone, so a list such as `alarm,arrest` shows the second on top of the first.
 */
const SIM_STATES = new Set(['fright', 'alarm', 'arrest', 'female', 'female28', 'f40', 'reset']);

/** Drag the canvas by dx,dy pixels from its centre (an orbit), as a visitor would with a mouse. */
async function orbit(page, dx, dy) {
  const vp = page.viewportSize();
  const x = vp.width / 2;
  const y = vp.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  const steps = 12;
  for (let i = 1; i <= steps; i++) await page.mouse.move(x + (dx * i) / steps, y + (dy * i) / steps);
  await page.mouse.up();
  await page.waitForTimeout(1200);
}

module.exports = {
  REPO, parseSize, acquireSlot, openPage, boot, settle, resetUi, applyState, applyToken, orbit,
  organList, atlasParts, waitInterior, SIM_STATES, PANELS,
};
