import { describe, expect, it } from 'vitest';
import { COLLECTOR_R, DUCT_R, TRUNK_R } from '../../src/render/anatomy/shells/lymphatics';
import {
  BONE_DENSITY,
  BONE_TINT,
  LAYER_IDS,
  LAYER_LOOK,
  LYMPH_DENSITY,
  LYMPH_TINT,
  MUSCLE_DENSITY,
  MUSCLE_TINT,
  layerBuildNeeded,
  layerOrganInBody,
  layerOrganVisible,
  noLayers,
} from '../../src/render/organs/layers';

/**
 * The pure half of the layer-organ gate: an organ of a layer is drawn while the layer is on OR it
 * is selected, and is built only on first need. OrganSet calls these two functions and nothing
 * else decides it, so pinning them pins the behaviour.
 */
describe('layer organ gate', () => {
  it('an organ with no layer is always visible and never built by the layer rule', () => {
    expect(layerOrganVisible(undefined, noLayers(), false)).toBe(true);
    expect(layerBuildNeeded(undefined, noLayers(), true, false, false)).toBe(false);
  });

  it('is visible = layer on OR selected', () => {
    const off = noLayers();
    const on = { ...noLayers(), bones: true };
    expect(layerOrganVisible('bones', off, false)).toBe(false);
    expect(layerOrganVisible('bones', off, true)).toBe(true);
    expect(layerOrganVisible('bones', on, false)).toBe(true);
    expect(layerOrganVisible('bones', on, true)).toBe(true);
  });

  it('builds nothing at boot: layer off and nothing selected requests no build', () => {
    expect(layerBuildNeeded('bones', noLayers(), false, false, false)).toBe(false);
  });

  it('builds on first need: layer switched on, or the organ selected', () => {
    expect(layerBuildNeeded('bones', { ...noLayers(), bones: true }, false, false, false)).toBe(true);
    expect(layerBuildNeeded('bones', noLayers(), true, false, false)).toBe(true);
  });

  it('does not build twice: already built, or a build in flight', () => {
    const on = { ...noLayers(), bones: true };
    expect(layerBuildNeeded('bones', on, false, true, false)).toBe(false);
    expect(layerBuildNeeded('bones', on, false, false, true)).toBe(false);
  });

  it('a cached organ whose layer goes off is simply not visible (no rebuild asked)', () => {
    expect(layerOrganVisible('bones', noLayers(), false)).toBe(false);
    expect(layerBuildNeeded('bones', noLayers(), false, true, false)).toBe(false);
  });
});

describe('bone look', () => {
  it('has a row for every layer, with a density that keeps organs legible through it', () => {
    for (const id of LAYER_IDS) expect(LAYER_LOOK[id]).toBeDefined();
    expect(BONE_DENSITY).toBeGreaterThan(0);
    expect(BONE_DENSITY).toBeLessThan(1);
    expect(LAYER_LOOK.bones.tint).toBe(BONE_TINT);
  });

  it('is ivory: red and green transmit more than blue', () => {
    const r = (BONE_TINT >> 16) & 255;
    const g = (BONE_TINT >> 8) & 255;
    const b = BONE_TINT & 255;
    expect(r).toBeGreaterThan(b);
    expect(g).toBeGreaterThan(b);
  });
});

describe('muscle look', () => {
  it('is a layer of its own, gated exactly like the bones', () => {
    expect(LAYER_IDS).toContain('muscles');
    expect(noLayers().muscles).toBe(false);
    const on = { ...noLayers(), muscles: true };
    expect(layerOrganVisible('muscles', noLayers(), false)).toBe(false);
    expect(layerOrganVisible('muscles', noLayers(), true)).toBe(true);
    expect(layerOrganVisible('muscles', on, false)).toBe(true);
    // Switching muscles on must not draw the skeleton, and the reverse.
    expect(layerOrganVisible('bones', on, false)).toBe(false);
    expect(layerBuildNeeded('muscles', on, false, false, false)).toBe(true);
    expect(layerBuildNeeded('muscles', on, false, true, false)).toBe(false);
  });

  it('is red, and no denser than bone, so organs stay legible through the trunk wall', () => {
    expect(LAYER_LOOK.muscles.tint).toBe(MUSCLE_TINT);
    expect(MUSCLE_DENSITY).toBeGreaterThan(0);
    expect(MUSCLE_DENSITY).toBeLessThanOrEqual(BONE_DENSITY);
    const r = (MUSCLE_TINT >> 16) & 255;
    const g = (MUSCLE_TINT >> 8) & 255;
    const b = MUSCLE_TINT & 255;
    expect(r).toBeGreaterThan(g);
    expect(r).toBeGreaterThan(b);
  });
});

describe('lymph look', () => {
  it('is a layer of its own, gated exactly like the bones and the muscles', () => {
    expect(LAYER_IDS).toEqual(['bones', 'muscles', 'lymph']);
    expect(noLayers().lymph).toBe(false);
    const on = { ...noLayers(), lymph: true };
    expect(layerOrganVisible('lymph', noLayers(), false)).toBe(false);
    expect(layerOrganVisible('lymph', noLayers(), true)).toBe(true);
    expect(layerOrganVisible('lymph', on, false)).toBe(true);
    // Switching lymph on must not draw the skeleton or the muscles.
    expect(layerOrganVisible('bones', on, false)).toBe(false);
    expect(layerOrganVisible('muscles', on, false)).toBe(false);
    expect(layerBuildNeeded('lymph', on, false, false, false)).toBe(true);
    expect(layerBuildNeeded('lymph', on, false, true, false)).toBe(false);
  });

  it('is neither the red of an artery nor the blue of a vein, and its density times its thickest strand stays modest', () => {
    expect(LAYER_LOOK.lymph.tint).toBe(LYMPH_TINT);
    expect(LYMPH_DENSITY).toBeGreaterThan(0);
    // WHY THIS BOUND AND NOT "no denser than the bones". A sheet (a bone, a muscle) covers a large part of the screen, so a high density on it blots out the organs behind. The
    // lymph layer is a thin network of tubes a few millimetres across and covers very little of the screen, so it needs a HIGHER density than a sheet to be seen at all (at 0.62
    // it was a faint olive thread). What keeps the body legible beneath it is the product of density and thickness, so the cap is on both: a density ceiling of 2.5 and a
    // ceiling of 2 mm on the largest strand radius (trunk, duct, collector). Both numbers are DISPLAY choices verified by eye on the front view, with and without the vessel
    // overlay, not physical limits; if either is raised the look must be re-checked the same way.
    expect(LYMPH_DENSITY).toBeLessThanOrEqual(2.5);
    const thickest = Math.max(TRUNK_R, DUCT_R, COLLECTOR_R);
    expect(thickest).toBeLessThanOrEqual(0.002);
    expect(LYMPH_DENSITY * thickest).toBeLessThanOrEqual(0.005);
    const r = (LYMPH_TINT >> 16) & 255;
    const g = (LYMPH_TINT >> 8) & 255;
    const b = LYMPH_TINT & 255;
    // Green is the largest channel: not red-dominant (arterial) and not blue-dominant (venous).
    expect(g).toBeGreaterThanOrEqual(r);
    expect(g).toBeGreaterThan(b);
  });
});

describe('a layer organ of one sex', () => {
  it('is drawn only in its own body, whatever the layer or the selection says', () => {
    const on = { ...noLayers(), muscles: true };
    // The rule OrganSet applies: in the body AND (layer on OR selected).
    const drawn = (organSex: 'male' | 'female' | undefined, bodySex: 'male' | 'female', flags: typeof on, selected: boolean): boolean =>
      layerOrganInBody(organSex, bodySex) && layerOrganVisible('muscles', flags, selected);
    expect(drawn('female', 'female', on, false)).toBe(true);
    expect(drawn('female', 'male', on, false)).toBe(false);
    expect(drawn('female', 'male', noLayers(), true)).toBe(false);
    expect(drawn('male', 'female', on, true)).toBe(false);
    expect(drawn('male', 'male', noLayers(), true)).toBe(true);
    expect(drawn('male', 'male', noLayers(), false)).toBe(false);
    // An organ with no sex belongs to every body.
    expect(layerOrganInBody(undefined, 'male')).toBe(true);
    expect(layerOrganInBody(undefined, 'female')).toBe(true);
  });
});
