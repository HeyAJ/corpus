'use strict';
/*
 * SCREENSHOT AND LAYOUT CHECKER.
 *
 *   node tests/qa/shot.cjs <phone|desktop|WxH> <state[,state...]> <outDir>
 *
 * For each named state it puts the running dev app into that state through the store, waits for
 * every finite CSS animation, saves a PNG and runs two layout checks in the page:
 *   covered - an interactive control a visitor cannot reach because something else is painted
 *             over part of it;
 *   textHit - two pieces of text from different elements whose painted boxes overlap.
 * Read README.md in this folder for what the numbers mean and what they cannot see.
 *
 * WHY IT LOOKS AT PIXELS' OWNERS, NOT PIXELS. `elementFromPoint` asks the browser what it would
 * hand a tap to, which is the question that matters ("can a thumb reach this button"), and it is
 * immune to anti-aliasing and screenshot timing. The cost is that it cannot see a control that is
 * technically on top but drawn transparent or clipped away by overflow; the visibility test below
 * therefore consults `checkVisibility` and the scroll containers' clip rectangles.
 *
 * ENV: CORPUS_URL (default http://localhost:5173/), TOUCH=1|0, DSF, FRESH=1, STORAGE=<json>,
 *      PRE=<abs .cjs: async (page) => {}> once after boot, EACH=<abs .cjs: async (page, name) => {}>
 *      before each shot, ORBIT="dx,dy" drags the canvas once before the first shot.
 */
const fs = require('node:fs');
const path = require('node:path');
const C = require('./common.cjs');

/**
 * The two layout checks, run in the page. Written as ONE self-contained function because
 * Playwright serialises it, so it may not close over anything outside itself.
 */
function layoutInPage() {
  const out = { covered: [], textHit: [], scrim: 0 };
  const visible = (el) => {
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return null;
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.05) return null;
    }
    return r;
  };
  const label = (el) => {
    const t = (el.getAttribute('aria-label') || el.textContent || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 40);
    return t || el.tagName.toLowerCase();
  };
  const tag = (el) => {
    if (!el) return 'nothing';
    const cls = typeof el.className === 'string' ? el.className.split(/\s+/)[0].replace(/^_/, '').slice(0, 30) : '';
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '') + ' "' + label(el).slice(0, 24) + '"';
  };
  /** The part of a box that its scrolling / clipping ancestors let through. */
  const clipTo = (el, box, includeSelf) => {
    let { left, top, right, bottom } = box;
    for (let p = includeSelf ? el : el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        const b = p.getBoundingClientRect();
        left = Math.max(left, b.left);
        top = Math.max(top, b.top);
        right = Math.min(right, b.right);
        bottom = Math.min(bottom, b.bottom);
      }
    }
    return { left, top, right, bottom };
  };

  // 1. COVERED controls.
  const controls = document.body.querySelectorAll('button, [role="button"], input, select, a[href]');
  for (const el of controls) {
    const r = visible(el);
    if (!r) continue;
    if (getComputedStyle(el).pointerEvents === 'none') continue;
    // A control the size of the page is a modal's own backdrop button (tap outside to close).
    if (r.width * r.height >= 0.8 * innerWidth * innerHeight) continue;
    const c = clipTo(el, r, false);
    const pts = [[r.left + r.width / 2, r.top + r.height / 2]];
    // The four corners, inset 3 px. A corner of a rounded or clipped control is not painted by the
    // control, so the browser hands it to the control's PARENT (the first run reported every pill
    // button and every first and last row of a rounded list as covered). A corner probe whose hit is
    // an ancestor of the control is therefore skipped; only the centre probe may be answered by an
    // ancestor, which does mean the control itself is not receiving taps. Anything else that is not
    // the control or its descendant counts, at every probe.
    // A corner probe is also skipped when it lies outside the control's own border radius: a pill's
    // corner is bare stage (the canvas), and only the control's painted shape can be "covered".
    const cs0 = getComputedStyle(el);
    const rad = (v, full) => {
      const first = String(v).split(' ')[0];
      return first.endsWith('%') ? (parseFloat(first) / 100) * full : parseFloat(first) || 0;
    };
    const radii = [
      [rad(cs0.borderTopLeftRadius, r.width), rad(cs0.borderTopLeftRadius, r.height)],
      [rad(cs0.borderTopRightRadius, r.width), rad(cs0.borderTopRightRadius, r.height)],
      [rad(cs0.borderBottomRightRadius, r.width), rad(cs0.borderBottomRightRadius, r.height)],
      [rad(cs0.borderBottomLeftRadius, r.width), rad(cs0.borderBottomLeftRadius, r.height)],
    ];
    // CSS scales every radius down by one factor when two on a side would overflow it.
    const f = Math.min(1, r.width / Math.max(1e-6, radii[0][0] + radii[1][0]), r.width / Math.max(1e-6, radii[2][0] + radii[3][0]),
      r.height / Math.max(1e-6, radii[0][1] + radii[3][1]), r.height / Math.max(1e-6, radii[1][1] + radii[2][1]));
    const cornerPainted = (k, x, y) => {
      const rx = radii[k][0] * f;
      const ry = radii[k][1] * f;
      if (rx <= 0 || ry <= 0) return true;
      const left = k === 0 || k === 3;
      const top = k === 0 || k === 1;
      const cx = left ? r.left + rx : r.right - rx;
      const cy = top ? r.top + ry : r.bottom - ry;
      if (!((left ? x < cx : x > cx) && (top ? y < cy : y > cy))) return true;
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      return dx * dx + dy * dy <= 1;
    };
    const corners = [[r.left + 3, r.top + 3], [r.right - 3, r.top + 3], [r.right - 3, r.bottom - 3], [r.left + 3, r.bottom - 3]];
    corners.forEach(([x, y], k) => {
      if (cornerPainted(k, x, y)) pts.push([x, y]);
    });
    let blocked = 0;
    let probed = 0;
    let by = null;
    for (let pi = 0; pi < pts.length; pi++) {
      const [x, y] = pts[pi];
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      if (x < c.left || x > c.right || y < c.top || y > c.bottom) continue; // scrolled out of its own list: clipped, not covered
      probed += 1;
      const hit = document.elementFromPoint(x, y);
      if (!hit || hit === el || el.contains(hit)) continue;
      if (pi > 0 && hit.contains(el)) continue; // a rounded or clipped corner: see above
      // A <label> wrapping the control is the same tap target.
      const lab = hit.closest('label');
      if (lab && lab.contains(el)) continue;
      // Under a modal scrim: the modal is meant to block what is behind it.
      const modal = hit.closest('[aria-modal="true"]');
      if (modal && !modal.contains(el)) {
        out.scrim += 1;
        continue;
      }
      // The panels menu has no aria-modal but the same shape: a full-viewport button behind the open
      // menu that closes it on a tap. Anything that spans 80 % of the viewport and is not the canvas is
      // a backdrop by construction, and what it sits over is meant to be out of reach until it closes.
      const hr = hit.getBoundingClientRect();
      if (hit.tagName !== 'CANVAS' && hr.width * hr.height >= 0.8 * innerWidth * innerHeight) {
        out.scrim += 1;
        continue;
      }
      blocked += 1;
      by = by || hit;
    }
    if (blocked > 0) out.covered.push(label(el) + '  <- ' + blocked + '/' + probed + ' points under ' + tag(by));
  }

  // 2. TEXT over TEXT. One box per text node line, clipped to its scrollers.
  const pieces = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('svg')) continue;
    if (!visible(el)) continue;
    for (const n of el.childNodes) {
      if (n.nodeType !== 3) continue;
      const text = (n.textContent || '').replace(/\s+/g, ' ').trim();
      if (text.length < 1) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const rr of range.getClientRects()) {
        // Start AT the text's own element: a line-clamped paragraph hides its extra lines by its own overflow.
        const b = clipTo(n.parentElement, { left: rr.left, top: rr.top, right: rr.right, bottom: rr.bottom }, true);
        if (b.right - b.left < 1 || b.bottom - b.top < 1) continue;
        if (b.bottom <= 0 || b.top >= innerHeight || b.right <= 0 || b.left >= innerWidth) continue;
        pieces.push({ el, text: text.slice(0, 30), ...b });
      }
    }
  }
  const seen = new Set();
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      const a = pieces[i];
      const b = pieces[j];
      if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 2 && h > 2) {
        const key = a.text + '|' + b.text;
        if (seen.has(key)) continue;
        seen.add(key);
        out.textHit.push('"' + a.text + '" x "' + b.text + '" (' + Math.round(w) + 'x' + Math.round(h) + ' px; ' + tag(a.el) + ' / ' + tag(b.el) + ')');
      }
    }
  }
  return out;
}

async function main() {
  const [sizeArg, statesArg, outDir] = process.argv.slice(2);
  if (!sizeArg || !statesArg || !outDir) {
    console.error('usage: node tests/qa/shot.cjs <phone|desktop|WxH> <state[,state...]> <outDir>');
    process.exit(2);
  }
  const size = C.parseSize(sizeArg);
  const states = statesArg.split(',').map((s) => s.trim()).filter(Boolean);
  fs.mkdirSync(outDir, { recursive: true });

  const release = await C.acquireSlot();
  const { browser, page, problems, url } = await C.openPage(size);
  let exit = 0;
  try {
    await C.boot(page, url);
    if (process.env.PRE) await require(path.resolve(process.env.PRE))(page);
    if (process.env.ORBIT) {
      const [dx, dy] = process.env.ORBIT.split(',').map(Number);
      await C.orbit(page, dx, dy);
    }
    for (const name of states) {
      try {
        // `reset`, the sim states and `welcome` are applied on top of the plain stage.
        await C.resetUi(page);
        await C.applyState(page, name);
        if (process.env.EACH) await require(path.resolve(process.env.EACH))(page, name);
        await C.settle(page);
        const file = path.join(outDir, size.prefix + name + '.png');
        await page.screenshot({ path: file });
        const r = await page.evaluate(layoutInPage);
        console.log('STATE ' + name + ' -> ' + file + '  covered=' + r.covered.length + ' textHit=' + r.textHit.length + (r.scrim ? ' (under modal scrim: ' + r.scrim + ')' : ''));
        for (const c of r.covered) console.log('  COVERED ' + c);
        for (const t of r.textHit) console.log('  TEXTHIT ' + t);
      } catch (e) {
        problems.push('state ' + name + ': ' + String(e && e.message ? e.message : e).slice(0, 300));
        console.log('STATE ' + name + ' -> FAILED ' + String(e && e.message ? e.message : e).split('\n')[0]);
      }
    }
  } catch (e) {
    problems.push('run: ' + String(e && e.message ? e.message : e).slice(0, 300));
  } finally {
    await browser.close().catch(() => undefined);
    release();
  }
  if (problems.length === 0) console.log('no console errors');
  else {
    console.log('PROBLEMS: ' + problems.length);
    for (const p of problems) console.log('  ' + p);
    exit = 1;
  }
  process.exit(exit);
}

main();
