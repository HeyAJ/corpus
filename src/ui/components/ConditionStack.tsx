import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ConditionTag as ConditionTagData, Severity } from '../../bridge/types';
import { ConditionTag } from './primitives';
import styles from './conditions.module.css';

/**
 * THE ALARM COLUMN: condition tags that live inside the free part of the stage.
 *
 * WHAT WENT WRONG. The tags used to be a plain column hung from the top-right corner. Cardiac
 * arrest shows nine of them, which is about 330 px of pills, and every neighbour was a separate
 * CSS patch: display:none behind the drug drawer, display:none beside a pinned brain scan, a
 * fixed offset beside a docked card. At 844 x 390 (a phone on its side) the column ran down over
 * the permanent "NOT FOR CLINICAL USE" footer, and at 360 x 740 it ran across the open sheet's
 * title, meta chip and Close button. Worse, the two display:none patches hid an ALARM, which the
 * project never does: the HUD and the rhythm readout said the body was in trouble, but the
 * condition that said WHICH trouble was gone for as long as a drawer was open.
 *
 * THE RULE NOW. The column measures the room it really has: from its own top to the nearest
 * thing below it that it must never cover (the bottom bar, which holds the dock and the
 * disclaimer, or the top of an open sheet, card or drawer that overlaps it sideways), and it is
 * pushed below anything that sits across its top (a pinned brain scan on a phone). Tags are
 * shown most severe first for as many as fit. When they do not all fit, the last slot becomes a
 * "+N more" chip that opens a scrollable popover holding the FULL list, so nothing is ever
 * dropped: it is moved one tap away. The chip's accessible name lists what it holds.
 *
 * It is measured rather than computed from media queries because the free room depends on four
 * things CSS cannot see together: the viewport, the measured bottom bar (its height changes with
 * the timeline pill and the toasts), which sheet is open and how tall its content is, and how
 * many conditions are firing. Guessing any of them is what produced the overlaps above.
 *
 * Every pixel figure here is a display choice, not a measured value.
 */

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, warn: 1, watch: 2 };

/** Gap between pills, equal to .conditions' gap in conditions.module.css. */
const GAP = 8;
/** Air kept between the column and whatever it must not cover. */
const CLEARANCE = 8;
/** The "+N more" chip's height: the 44 px touch minimum. */
const CHIP_H = 44;
/** Used until a pill has been laid out and can be measured: line-height 1 at 15 px plus 2 x 7 px padding. */
const FALLBACK_TAG_H = 29;
/** Widest pill ("Renal Hypoperfusion") plus the chip's share, for the sideways overlap test. */
const FALLBACK_WIDTH = 200;
/** The "+N more" chip's width, for the sideways overlap test only. */
const CHIP_W = 112;

interface Fit {
  /** The conditions this fit was measured for (their ids joined). Until it matches, every pill is drawn so it can be measured. */
  key: string;
  /** How many pills are shown directly. */
  shown: number;
  /** How far the column is pushed down from its CSS top, in px. */
  shift: number;
  /** Room for the popover below the chip, in px. */
  popoverMax: number;
}

const overlapsSideways = (a: DOMRect, left: number, right: number) => a.left < right - 1 && a.right > left + 1;

export function ConditionStack({ conditions }: { conditions: ConditionTagData[] }) {
  // Severity order is the engine's, but the stack is the one place an alarm may be cut, so the
  // order is made certain here (a stable sort keeps the engine's order within a tier).
  const ordered = [...conditions].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const count = ordered.length;
  const ids = ordered.map((c) => c.id).join('|');

  const columnRef = useRef<HTMLDivElement | null>(null);
  const shiftRef = useRef(0);
  const widths = useRef(new Map<string, number>());
  const [fit, setFit] = useState<Fit>({ key: '', shown: count, shift: 0, popoverMax: 240 });
  const [open, setOpen] = useState(false);

  const measure = useCallback(() => {
    const column = columnRef.current;
    if (!column) return;
    const rect = column.getBoundingClientRect();
    // The CSS top, without the push this very function applied last time, so a measurement never
    // feeds on its own output.
    const baseTop = rect.top - shiftRef.current;
    const right = rect.right;
    // A pill's width does not change while it is firing, so each one is remembered the first
    // time it is drawn (a condition never drawn yet counts as FALLBACK_WIDTH).
    column.querySelectorAll<HTMLElement>('[data-tag-id]').forEach((el) => {
      widths.current.set(el.dataset.tagId as string, el.getBoundingClientRect().width);
    });
    const firstTag = column.querySelector<HTMLElement>('[data-tag]');
    const tagH = firstTag ? firstTag.getBoundingClientRect().height || FALLBACK_TAG_H : FALLBACK_TAG_H;

    const bar = document.querySelector<HTMLElement>('[data-bottom-bar]');
    const barTop = bar ? Math.min(window.innerHeight, bar.getBoundingClientRect().top) : window.innerHeight;

    // Everything the column must keep clear of. The panel sheet is a full-height container that
    // takes no pointer events and holds the real cards, so its children are the obstacles.
    const boxes: DOMRect[] = [];
    document.querySelectorAll<HTMLElement>('[data-stage-cover]').forEach((el) => {
      const targets = getComputedStyle(el).pointerEvents === 'none' ? Array.from(el.children) : [el];
      for (const t of targets) {
        const r = t.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || getComputedStyle(t).display === 'none') continue;
        boxes.push(r);
      }
    });

    // THE LARGEST k THAT FITS. How many pills can be shown depends on how far left they reach, and
    // that depends on which pills they are: the first five of nine are all narrower than the sixth
    // ("Respiratory Depression"), so a brain scan card beside the column is clear of five pills and
    // would be in the way of all nine. A flat "widest of all" made the scan an obstacle, which
    // squeezed the whole column down to its chip while four pills' worth of room was free (seen at
    // 360 x 740). So each k is tried with the width of ITS pills (and the chip's, when k < count).
    const layoutFor = (k: number) => {
      let widest = k < count ? CHIP_W : 0;
      for (let i = 0; i < k; i += 1) widest = Math.max(widest, widths.current.get(ordered[i].id) ?? FALLBACK_WIDTH);
      const left = right - widest;
      const obstacles = boxes.filter((r) => overlapsSideways(r, left, right));
      // First what lies across the column's top, or so near below it that not even the chip would
      // fit between (the column goes under it), then what lies further below (it becomes the
      // floor). Pushing down can bring a second obstacle into play, so the pass runs twice.
      let top = baseTop;
      for (let pass = 0; pass < 2; pass += 1) {
        for (const r of obstacles) {
          if (r.top < top + CHIP_H + CLEARANCE && r.bottom > top) top = Math.max(top, r.bottom + CLEARANCE);
        }
      }
      let limit = barTop;
      for (const r of obstacles) {
        if (r.top >= top + CHIP_H + CLEARANCE) limit = Math.min(limit, r.top - CLEARANCE);
      }
      limit -= CLEARANCE;
      const needed = k * tagH + Math.max(0, k - 1) * GAP + (k < count ? (k > 0 ? GAP : 0) + CHIP_H : 0);
      return { top, limit, ok: top + needed <= limit };
    };
    let shown = 0;
    let top = baseTop;
    let floor = barTop;
    // A full-height drawer on a phone leaves no free strip anywhere below the speed chip, so no k
    // fits, not even the bare chip. The alarm is then NOT hidden and NOT moved off screen: the
    // column keeps its own corner and the chip stands there above the sheet (z-index in the
    // stylesheet), which covers a corner of the sheet's handle strip rather than lose the only
    // thing that says which trouble the body is in.
    for (let k = count; k >= 0; k -= 1) {
      const attempt = layoutFor(k);
      if (attempt.ok) {
        shown = k;
        top = attempt.top;
        floor = attempt.limit;
        break;
      }
    }
    // The popover scrolls inside the same floor as the pills (the top of the sheet below it, or
    // the bottom bar), so opening it never lays the list over a sheet's title and Close button
    // (seen at 360 x 740). Only when that leaves less than 120 px (a full-height drawer, the
    // squeezed case) does it fall back to the bar's top, which it may never cross: the footer is
    // permanent. 120 px is about three pills, a display choice.
    const popoverTop = top;
    const popoverMax = Math.max(120, Math.floor((floor - popoverTop >= 120 ? floor : barTop - CLEARANCE) - popoverTop));
    const shift = Math.max(0, Math.round(top - baseTop));
    shiftRef.current = shift;
    setFit((prev) =>
      prev.key === ids && prev.shown === shown && prev.shift === shift && prev.popoverMax === popoverMax ? prev : { key: ids, shown, shift, popoverMax },
    );
  }, [count, ids]);

  // Measure after every render that changes what is drawn, before paint, so a pill is never seen
  // sitting over the footer for one frame.
  useLayoutEffect(() => {
    measure();
  }, [measure, count, ids, fit.shown]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A sheet slides and fades in, so its rectangle is only final a moment after the attribute
    // that opens it changes; measure at once and again when the motion is over.
    const soon = () => {
      measure();
      if (timer) clearTimeout(timer);
      timer = setTimeout(measure, 450);
    };
    const root = columnRef.current?.closest('[data-sheet]') ?? document.body;
    const attrs = new MutationObserver(soon);
    attrs.observe(root, { attributes: true });
    const sizes = new ResizeObserver(soon);
    sizes.observe(document.body);
    const bar = document.querySelector('[data-bottom-bar]');
    if (bar) sizes.observe(bar);
    // The sheet's content changes height as panels fill (a closed section opening), which moves
    // its top without any attribute changing.
    const sheet = document.querySelector('aside[aria-label="Panels"]');
    if (sheet) sizes.observe(sheet);
    window.addEventListener('resize', soon);
    document.addEventListener('transitionend', soon, true);
    document.addEventListener('animationend', soon, true);
    soon();
    return () => {
      attrs.disconnect();
      sizes.disconnect();
      window.removeEventListener('resize', soon);
      document.removeEventListener('transitionend', soon, true);
      document.removeEventListener('animationend', soon, true);
      if (timer) clearTimeout(timer);
    };
  }, [measure]);

  // Close the popover on an outside press or Escape, and when there is nothing left to list.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!columnRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // A change of conditions is drawn in full first (the layout effect measures and trims it before
  // paint), because a pill that was never drawn has no width, and the sideways overlap test needs
  // the real widths. Trimming from a stale count once left the column as a lone chip for good.
  const measured = fit.key === ids;
  const overflow = measured && fit.shown < count;
  const shownTags = overflow ? ordered.slice(0, fit.shown) : ordered;
  const hidden = overflow ? ordered.slice(fit.shown) : [];
  const popoverOpen = open && overflow;

  return (
    <div
      ref={columnRef}
      className={styles.conditions}
      data-conditions
      style={fit.shift > 0 ? { marginTop: fit.shift } : undefined}
    >
      {!popoverOpen &&
        shownTags.map((c) => (
          <ConditionTag key={c.id} tag={c} />
        ))}
      {overflow && !popoverOpen && (
        <button
          type="button"
          className={`${styles.more} ${styles[`more_${hidden[0].severity}`]}`}
          aria-expanded={false}
          aria-haspopup="true"
          aria-label={`${hidden.length} more ${hidden.length === 1 ? 'condition' : 'conditions'}: ${hidden.map((c) => c.label).join(', ')}. Show all ${count}.`}
          onClick={() => setOpen(true)}
        >
          <span aria-hidden="true">+{hidden.length} more</span>
        </button>
      )}
      {popoverOpen && (
        // The list REPLACES the pills and the chip while it is open, starting at the column's own
        // top, because it holds every one of them: opening it below the chip left it with no room
        // above the footer at 844 x 390 (the chip's bottom was already 10 px from the bar) and it
        // ran over the permanent disclaimer. It scrolls inside the measured room (popoverMax).
        <div className={styles.popover} role="group" aria-label="All conditions" style={{ maxHeight: fit.popoverMax }}>
          <button type="button" className={styles.hideList} aria-expanded={true} aria-haspopup="true" onClick={() => setOpen(false)}>
            Hide list
          </button>
          {ordered.map((c) => (
            <ConditionTag key={c.id} tag={c} />
          ))}
        </div>
      )}
    </div>
  );
}
