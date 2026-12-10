'use strict';
/*
 * READABILITY METRICS.
 *
 *   node tests/qa/metrics.cjs <phone|desktop|WxH>      env TOUCH, STATES=a,b,c (default: DEFAULT_STATES)
 *
 * For every visible piece of text in every state it measures:
 *   size     the rendered font size in screen px: the CSS font-size times the accumulated scale of
 *            every transformed ancestor (the HUD is drawn with transform: scale(0.86), so its 13 px
 *            text is 11.2 px on screen, and a check on the CSS value alone would be wrong by 14 %);
 *   contrast the WCAG 2 ratio of the text colour against the background actually painted behind it;
 *   tap      for every interactive control, the effective touch area: its box united with the boxes
 *            of absolutely positioned ::before / ::after pseudo-elements, which is how this code base
 *            gives a small drawn control a 44 x 44 px hit area.
 * and prints the offenders grouped by CSS class, then one RESULT line. Thresholds: text under 11 px;
 * contrast under 4.5:1 (3:1 for text of at least 24 px, or 18.66 px and bold); a control under 44 x 44.
 *
 * HOW THE BACKGROUND IS FOUND, AND WHERE IT CANNOT BE. `document.elementsFromPoint` at the middle
 * of the text lists everything painted there from the top down. From the text's own element
 * downwards each element's background-color is composited (a translucent card over a translucent
 * sheet over the page) until an opaque one ends the walk. If the walk reaches the WebGL canvas
 * before anything opaque, the text sits over the 3D scene, whose pixels this tool does not read:
 * it is reported as "over canvas" and is neither passed nor failed (a screenshot of the canvas
 * under software GL is not a stable ground truth). A background IMAGE (a gradient) cannot be
 * sampled from the cascade either and is reported as "unknown", also neither passed nor failed.
 * A `backdrop-filter` blur is ignored, as is any text-shadow: both only make a real reading differ
 * a little from the number printed.
 */
const C = require('./common.cjs');

/**
 * The states measured when STATES is not given: every plain interface state of shot.cjs, the
 * eleven panels, one organ, and the simulation states LAST (each is applied on top of the plain
 * stage, and `reset` between them returns the body to rest). 27 entries.
 */
const DEFAULT_STATES = [
  'body', 'menu', 'drugs', 'drugpage', 'food', 'tool_body', 'tool_procedure', 'tool_defib',
  'panel_status', 'panel_physiology', 'panel_lab', 'panel_endocrine', 'panel_impact', 'panel_environment',
  'panel_infection', 'panel_receptor', 'panel_blood', 'panel_reproduction', 'panel_anatomy',
  'organ_heart', 'overlays', 'fright', 'reset', 'alarm', 'reset', 'female', 'female28',
];

/** In the page: measure text size, contrast and touch areas. One self-contained function. */
function measureInPage() {
  const THRESH = { size: 11, contrast: 4.5, contrastLarge: 3, tap: 44 };
  const parse = (str) => {
    if (!str) return null;
    str = str.trim();
    if (str === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    let m = /^rgba?\(([^)]+)\)$/.exec(str);
    if (m) {
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map((x) => (x.endsWith('%') ? (parseFloat(x) / 100) : parseFloat(x)));
      return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    }
    // Modern Chromium serialises colour-mix() and some computed colours as color(srgb r g b / a).
    m = /^color\(srgb\s+([^)]+)\)$/.exec(str);
    if (m) {
      const p = m[1].split(/[\s/]+/).filter(Boolean).map(parseFloat);
      return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1 };
    }
    return null;
  };
  const over = (top, bottom) => {
    const a = top.a + bottom.a * (1 - top.a);
    if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
      r: (top.r * top.a + bottom.r * bottom.a * (1 - top.a)) / a,
      g: (top.g * top.a + bottom.g * bottom.a * (1 - top.a)) / a,
      b: (top.b * top.a + bottom.b * bottom.a * (1 - top.a)) / a,
      a,
    };
  };
  const lum = (c) => {
    const f = (v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => {
    const la = lum(a);
    const lb = lum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  const visibleEl = (el) => {
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.05) return false;
    }
    return true;
  };
  const scaleOf = (el) => {
    let s = 1;
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
      const t = getComputedStyle(p).transform;
      if (t && t !== 'none') {
        const m = new DOMMatrix(t);
        s *= Math.hypot(m.a, m.b) || 1;
      }
    }
    return s;
  };
  const opacityOf = (el) => {
    let o = 1;
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) o *= parseFloat(getComputedStyle(p).opacity || '1');
    return o;
  };
  const clsOf = (el) => {
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const c = typeof p.className === 'string' ? p.className.split(/\s+/).filter(Boolean)[0] : '';
      if (c) return c.replace(/^_/, '').replace(/_[a-z0-9]{5}_\d+$/, '');
    }
    return el.tagName.toLowerCase();
  };
  const inViewport = (r) => r.width >= 1 && r.height >= 1 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;

  const out = { size: [], contrast: [], tap: [], overCanvas: 0, unknown: 0, checked: 0 };

  /* ---- text ---- */
  const seen = new Set();
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('svg') || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
    let text = '';
    let box = null;
    for (const n of el.childNodes) {
      if (n.nodeType !== 3) continue;
      const t = (n.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (!inViewport(r)) continue;
      text += (text ? ' ' : '') + t;
      box = box || r;
    }
    if (!text || !box) continue;
    if (!visibleEl(el)) continue;
    // A clipped line (a line-clamped paragraph's hidden lines, a scrolled-out row) is not read.
    let clipped = false;
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        const b = p.getBoundingClientRect();
        const cx = (box.left + box.right) / 2;
        const cy = (box.top + box.bottom) / 2;
        if (cx < b.left || cx > b.right || cy < b.top || cy > b.bottom) {
          clipped = true;
          break;
        }
      }
    }
    if (clipped) continue;
    const cs = getComputedStyle(el);
    const px = parseFloat(cs.fontSize) * scaleOf(el);
    const key = clsOf(el) + '|' + text.slice(0, 40) + '|' + px.toFixed(1);
    if (seen.has(key)) continue;
    seen.add(key);
    out.checked += 1;
    const record = { cls: clsOf(el), text: text.slice(0, 36), px: Math.round(px * 10) / 10 };
    if (px < THRESH.size) out.size.push(record);

    // Contrast: composite the background layers under the text, nearest first.
    const fg0 = parse(cs.color);
    if (!fg0) {
      out.unknown += 1;
      continue;
    }
    if (el.closest('[disabled], [aria-disabled="true"]')) continue;
    const cx = Math.min(innerWidth - 1, Math.max(0, (box.left + box.right) / 2));
    const cy = Math.min(innerHeight - 1, Math.max(0, (box.top + box.bottom) / 2));
    const stack = document.elementsFromPoint(cx, cy);
    // elementsFromPoint leaves out anything with pointer-events: none, and the whole HUD is exactly
    // that (so that a drag on it still orbits the body). The first version found the HUD's own
    // elements missing from the list, fell back to an ancestor and reported 1.14:1 on white text on
    // a red pill, a false failure. So: when the text's element is in the list use the list (it sees
    // siblings painted underneath); when it is not, walk the element's own ancestors instead.
    const inStack = stack.findIndex((e) => e === el || el.contains(e));
    const chain = [];
    if (inStack >= 0) for (let i = inStack; i < stack.length; i++) chain.push(stack[i]);
    else for (let p = el; p; p = p.parentElement) chain.push(p);
    const canvas = document.querySelector('canvas');
    const cr0 = canvas ? canvas.getBoundingClientRect() : null;
    const layers = [];
    let base = null;
    let verdict = 'ok';
    for (const e of chain) {
      if (e.tagName === 'CANVAS') {
        verdict = 'canvas';
        break;
      }
      const ecs = getComputedStyle(e);
      if (ecs.backgroundImage && ecs.backgroundImage !== 'none') {
        // A gradient or image over a colour: the colour under it is not what is seen.
        verdict = 'image';
        break;
      }
      const bg = parse(ecs.backgroundColor);
      if (bg && bg.a > 0) {
        // The page root paints its colour BEHIND the canvas. An opaque ancestor that contains the
        // canvas and whose box holds the text is therefore not what the text sits on: the 3D
        // scene is, and this tool does not read its pixels.
        if (bg.a >= 0.995 && inStack < 0 && canvas && e.contains(canvas) && cr0 && cx >= cr0.left && cx <= cr0.right && cy >= cr0.top && cy <= cr0.bottom) {
          verdict = 'canvas';
          break;
        }
        layers.push(bg);
        if (bg.a >= 0.995) {
          base = bg;
          break;
        }
      }
    }
    const bold = parseInt(cs.fontWeight, 10) >= 700;
    const large = px >= 24 || (px >= 18.66 && bold);
    const need = large ? THRESH.contrastLarge : THRESH.contrast;
    const alpha = fg0.a * opacityOf(el);
    const against = (underlay) => {
      let bgc = underlay;
      for (let i = layers.length - 1; i >= 0; i--) if (layers[i] !== underlay) bgc = over(layers[i], bgc);
      return ratio(over({ r: fg0.r, g: fg0.g, b: fg0.b, a: alpha }, bgc), bgc);
    };
    if (verdict === 'canvas') {
      // The text sits on translucent layers over the WebGL canvas, whose pixels are not read. It is
      // still decided when the answer does not depend on them: the text passes if it passes over
      // every grey from black to white (a sheet that is 90 % opaque always does; a bare label on the
      // 3D scene never does). Otherwise it is reported as "over canvas", neither passed nor failed.
      let worst = Infinity;
      for (let g = 0; g <= 255; g += 17) worst = Math.min(worst, against({ r: g, g, b: g, a: 1 }));
      if (worst >= need) continue;
      out.overCanvas += 1;
      continue;
    }
    if (verdict === 'image') {
      out.unknown += 1;
      continue;
    }
    if (!base) base = { r: 255, g: 255, b: 255, a: 1 }; // the browser's default canvas colour
    const cr = against(base);
    if (cr < need) out.contrast.push({ ...record, ratio: Math.round(cr * 100) / 100, need });
  }

  /* ---- touch areas ---- */
  const controls = document.body.querySelectorAll('button, a[href], input, select, textarea, summary, [role="button"], [role="switch"], [role="tab"], [role="radio"], [role="checkbox"], [role="menuitem"]');
  const tapSeen = new Set();
  for (const el of controls) {
    if (!visibleEl(el)) continue;
    const r = el.getBoundingClientRect();
    if (!inViewport(r)) continue;
    // A 1 px clipped screen-reader-only control is not a tap target.
    if (r.width < 2 || r.height < 2) continue;
    let left = r.left, top = r.top, right = r.right, bottom = r.bottom;
    const cs = getComputedStyle(el);
    for (const pseudo of ['::before', '::after']) {
      const pc = getComputedStyle(el, pseudo);
      if (pc.content === 'none' || pc.content === 'normal' || pc.display === 'none') continue;
      if (pc.position !== 'absolute' && pc.position !== 'fixed') continue;
      const w = parseFloat(pc.width);
      const h = parseFloat(pc.height);
      if (!(w > 0 && h > 0)) continue;
      // The containing block of an absolute pseudo-element is the control's padding box (it is
      // positioned in every case this code base uses). Resolve each axis from whichever offset is set.
      const bl = parseFloat(cs.borderLeftWidth) || 0, bt = parseFloat(cs.borderTopWidth) || 0;
      const br = parseFloat(cs.borderRightWidth) || 0, bb = parseFloat(cs.borderBottomWidth) || 0;
      const L = parseFloat(pc.left), T = parseFloat(pc.top), R = parseFloat(pc.right), B = parseFloat(pc.bottom);
      let x0, y0;
      if (Number.isFinite(L)) x0 = r.left + bl + L;
      else if (Number.isFinite(R)) x0 = r.right - br - R - w;
      else x0 = r.left + bl;
      if (Number.isFinite(T)) y0 = r.top + bt + T;
      else if (Number.isFinite(B)) y0 = r.bottom - bb - B - h;
      else y0 = r.top + bt;
      let bx0 = x0, by0 = y0, bw = w, bh = h;
      if (pc.transform && pc.transform !== 'none') {
        const m = new DOMMatrix(pc.transform);
        const cx = x0 + w / 2, cy = y0 + h / 2;
        bw = w * Math.hypot(m.a, m.b);
        bh = h * Math.hypot(m.c, m.d);
        bx0 = cx + m.e - bw / 2;
        by0 = cy + m.f - bh / 2;
      }
      left = Math.min(left, bx0);
      top = Math.min(top, by0);
      right = Math.max(right, bx0 + bw);
      bottom = Math.max(bottom, by0 + bh);
    }
    const w = right - left;
    const h = bottom - top;
    if (w < THRESH.tap - 0.5 || h < THRESH.tap - 0.5) {
      const label = (el.getAttribute('aria-label') || el.textContent || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 30);
      const key = clsOf(el) + '|' + label + '|' + Math.round(w) + 'x' + Math.round(h);
      if (tapSeen.has(key)) continue;
      tapSeen.add(key);
      out.tap.push({ cls: clsOf(el), text: label, w: Math.round(w * 10) / 10, h: Math.round(h * 10) / 10 });
    }
  }
  return out;
}

async function main() {
  const sizeArg = process.argv[2];
  if (!sizeArg) {
    console.error('usage: node tests/qa/metrics.cjs <phone|desktop|WxH>   (env TOUCH, STATES=a,b,c)');
    process.exit(2);
  }
  const size = C.parseSize(sizeArg);
  const states = process.env.STATES ? process.env.STATES.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_STATES;
  const release = await C.acquireSlot();
  const { browser, page, problems, url } = await C.openPage(size);
  const groups = { size: new Map(), contrast: new Map(), tap: new Map() };
  const totals = { size: 0, contrast: 0, tap: 0, overCanvas: 0, unknown: 0, checked: 0 };
  const add = (kind, o, state) => {
    totals[kind] += 1;
    let g = groups[kind].get(o.cls);
    if (!g) {
      g = { n: 0, states: new Set(), samples: new Map() };
      groups[kind].set(o.cls, g);
    }
    g.n += 1;
    g.states.add(state);
    const sample = kind === 'size' ? o.px + ' px "' + o.text + '"'
      : kind === 'contrast' ? o.ratio + ':1 (need ' + o.need + ') "' + o.text + '"'
        : o.w + 'x' + o.h + ' "' + o.text + '"';
    if (g.samples.size < 3) g.samples.set(sample, true);
  };
  try {
    await C.boot(page, url);
    for (const name of states) {
      try {
        await C.resetUi(page);
        await C.applyState(page, name);
        await C.settle(page);
        if (name === 'reset' || name.startsWith('wait_')) continue;
        const r = await page.evaluate(measureInPage);
        for (const o of r.size) add('size', o, name);
        for (const o of r.contrast) add('contrast', o, name);
        for (const o of r.tap) add('tap', o, name);
        totals.overCanvas += r.overCanvas;
        totals.unknown += r.unknown;
        totals.checked += r.checked;
        console.log('STATE ' + name + '  texts=' + r.checked + ' size=' + r.size.length + ' contrast=' + r.contrast.length + ' taps=' + r.tap.length + ' overCanvas=' + r.overCanvas);
      } catch (e) {
        problems.push('state ' + name + ': ' + String(e && e.message ? e.message : e).slice(0, 300));
      }
    }
  } catch (e) {
    problems.push('run: ' + String(e && e.message ? e.message : e).slice(0, 300));
  } finally {
    await browser.close().catch(() => undefined);
    release();
  }
  const titles = { size: 'TEXT UNDER 11 PX', contrast: 'CONTRAST UNDER THRESHOLD', tap: 'TOUCH AREA UNDER 44 x 44' };
  for (const kind of ['size', 'contrast', 'tap']) {
    console.log('\n' + titles[kind] + ' (by CSS class; count is over all states)');
    if (groups[kind].size === 0) console.log('  none');
    for (const [cls, g] of [...groups[kind].entries()].sort((a, b) => b[1].n - a[1].n)) {
      console.log('  .' + cls + '  x' + g.n + '  in ' + [...g.states].slice(0, 4).join(',') + (g.states.size > 4 ? ',+' + (g.states.size - 4) : '') + '  e.g. ' + [...g.samples.keys()].join(' | '));
    }
  }
  console.log('\nINFO texts_checked=' + totals.checked + ' over_canvas=' + totals.overCanvas + ' unknown_background=' + totals.unknown + ' (the last two are neither passed nor failed)');
  console.log('RESULT size_offenders=' + totals.size + ' contrast_offenders=' + totals.contrast + ' small_taps=' + totals.tap);
  if (problems.length) {
    console.log('PROBLEMS: ' + problems.length);
    for (const p of problems) console.log('  ' + p);
    process.exit(1);
  }
  console.log('no console errors');
  process.exit(0);
}

main();
