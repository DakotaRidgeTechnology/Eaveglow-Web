// Turns a Look into WLED segments for a house layout (port of
// lib/engine/segment_compiler.dart).
import { previewColorsFor } from './library';
import { BLACK, HouseLayout, Look, LookLayer, Rgb, SOLID_SPACING, WledSegment, effectiveZones, rgbEquals, targetMatches } from './model';

/** What an effect draws with, from WLED's own effect metadata (/json/fxdata). */
export interface EffectColors {
  /** Color slots the effect shows in WLED's UI. */
  slots: number;
  /** The effect draws through the palette. */
  palette: boolean;
}

/**
 * Reads one /json/fxdata entry ("sliders;colors;palette;flags;defaults").
 * Undefined when the effect doesn't say (e.g. Solid's empty entry).
 */
export function parseEffectData(data: string | undefined): EffectColors | undefined {
  const parts = (data ?? '').split(';');
  if (parts.length < 3) return undefined;
  return { slots: parts[1].split(',').filter((c) => c.trim() !== '').length, palette: parts[2].trim() !== '' };
}

/** Resolves effect/palette names to a device's ids (they vary by build). */
export class EffectCatalog {
  private fx: string[];
  private pal: string[];

  private extra: Map<string, number>;

  /**
   * `extraPalettes`: installed custom palettes, name → WLED palette id.
   * `fxdata`: the controller's /json/fxdata, in effect id order (optional).
   */
  constructor(effects: string[], palettes: string[], extraPalettes: Record<string, number> = {}, private fxdata: string[] = []) {
    this.fx = effects.map(normalize);
    this.pal = palettes.map(normalize);
    this.extra = new Map(Object.entries(extraPalettes).map(([k, v]) => [normalize(k), v]));
  }

  effectId = (candidates: string[]) => find(this.fx, candidates);

  effectColors = (id: number) => parseEffectData(this.fxdata[id]);

  paletteId(candidates: string[]): number | undefined {
    for (const c of candidates) {
      const extra = this.extra.get(normalize(c));
      if (extra !== undefined) return extra;
      const i = this.pal.indexOf(normalize(c));
      if (i >= 0) return i;
    }
    return undefined;
  }
}

const normalize = (n: string) => n.split('@')[0].trim().toLowerCase();

function find(names: string[], candidates: string[]): number | undefined {
  for (const c of candidates) {
    const i = names.indexOf(normalize(c));
    if (i >= 0) return i;
  }
  return undefined;
}

export interface CompiledLook {
  segments: WledSegment[];
  warnings: string[];
  previewColors: Rgb[][];
}

/** Body for POST /json/state; deletes segments left from the previous look. */
/**
 * `offset`: WLED segment offset for every segment (today's shift when the
 * lit lights move each day), or null to leave the controller's offset alone,
 * as saved presets do so the daily shift isn't undone when they run.
 */
export function toStateJson(c: CompiledLook, previousSegmentCount = 0, transition = 7, offset: number | null = 0) {
  const seg: object[] = c.segments.map((s) => ({ ...(offset === null ? {} : { of: offset }), sel: true, ...s }));
  for (let id = c.segments.length; id < previousSegmentCount; id++) seg.push({ id, stop: 0 });
  return { on: true, transition, mainseg: 0, seg };
}

interface Run {
  start: number;
  stop: number;
  layer: number | null;
  reverse: boolean;
}

const len = (r: Run) => r.stop - r.start;

export function compileLook(layout: HouseLayout, look: Look, catalog: EffectCatalog, maxSegments = 16): CompiledLook {
  const warnings: string[] = [];
  const runs = buildRuns(layout, look, warnings);
  mergeAdjacent(runs);
  const overlays = look.layers.filter((l) => l.overlayEvery);
  const needed = () => runs.length + runs.filter((r) => r.layer !== null).length * overlays.length;
  if (needed() > maxSegments) {
    warnings.push(`This look was simplified to fit the controller's limit of ${maxSegments} segments.`);
    while (needed() > maxSegments && runs.length > 1) reduceTo(runs, runs.length - 1);
  }

  const missingFx = new Set<string>();
  const missingPal = new Set<string>();
  const resolveFx = (layer: LookLayer) => {
    const fx = catalog.effectId(layer.effect);
    if (fx === undefined) missingFx.add(layer.effect[0]);
    return fx ?? 0;
  };
  const resolvePal = (layer: LookLayer, fx: number) => {
    if (!layer.palette.length) {
      // With WLED's Default palette most effects draw only color 1 (and maybe a
      // background), so a look with more colors than the effect shows would
      // lose them (Colorwaves with a rainbow of colors came out red). Use the
      // look's own colors as the palette instead.
      const info = catalog.effectColors(fx);
      const shown = layer.colors.filter((c) => !rgbEquals(c, BLACK)).length;
      if (info?.palette && shown > Math.max(1, info.slots)) return catalog.paletteId(['* Colors Only']) ?? 0;
      return 0;
    }
    const id = catalog.paletteId(layer.palette);
    if (id === undefined) missingPal.add(layer.palette[0]);
    return id ?? 0;
  };
  // Fill unspecified colors with BLACK to avoid leaking colors between
  // different looks. For glitter effects: copy the second color to the third
  // color. Background color is color0, glitter color is color2, color1 is
  // ignored.
  const resolveColors = (layer: LookLayer): Rgb[] => {
    const [c0 = BLACK, c1 = BLACK, c2] = layer.colors;
    const isGlitter = layer.effect.some((e) => normalize(e).includes('glitter'));
    return [c0, c1, c2 ?? (isGlitter ? c1 : BLACK)];
  };
  const segments: WledSegment[] = [];
  const previews: Rgb[][] = [];
  runs.forEach((run, i) => {
    if (run.layer === null) {
      segments.push({ id: i, start: run.start, stop: run.stop, grp: 1, spc: 0, on: false, bri: 255, col: [], fx: 0, sx: 128, ix: 128, pal: 0, rev: false });
      previews.push([BLACK]);
      return;
    }
    const layer = look.layers[run.layer];
    const spacing = layer.spacing ?? layout.spacing ?? SOLID_SPACING;
    const fx = resolveFx(layer);
    const pal = resolvePal(layer, fx);
    segments.push({
      id: i,
      start: run.start,
      stop: run.stop,
      grp: spacing.lit,
      spc: spacing.skip,
      on: true,
      bri: 255,
      col: resolveColors(layer),
      fx,
      sx: layer.speed,
      ix: layer.intensity,
      pal,
      rev: run.reverse,
    });
    previews.push(previewColorsFor(layer.colors, fx === 0 ? 'Solid' : layer.effect[0], layer.palette[0]));
  });
  // Overlays come after every base segment: WLED draws segments in id order
  // and leaves a segment's spacing gaps alone, so the layer below shows there.
  for (const overlay of overlays) {
    runs.forEach((run) => {
      if (run.layer === null) return;
      const base = look.layers[run.layer].spacing ?? layout.spacing ?? SOLID_SPACING;
      const every = Math.max(1, Math.round(overlay.overlayEvery!));
      const fx = resolveFx(overlay);
      segments.push({
        id: segments.length,
        start: run.start,
        stop: run.stop,
        grp: base.lit,
        spc: every * (base.lit + base.skip) - base.lit,
        on: true,
        bri: 255,
        col: resolveColors(overlay),
        fx,
        sx: overlay.speed,
        ix: overlay.intensity,
        pal: resolvePal(overlay, fx),
        rev: run.reverse,
      });
      previews.push(previewColorsFor(overlay.colors, fx === 0 ? 'Solid' : overlay.effect[0], overlay.palette[0]));
    });
  }
  for (const name of missingFx) warnings.push(`Your controller doesn't have the "${name}" effect, so a solid color is shown instead.`);
  for (const name of missingPal) warnings.push(`Your controller doesn't have the "${name}" color theme, so your colors are used instead.`);
  return { segments, warnings, previewColors: previews };
}

function buildRuns(layout: HouseLayout, look: Look, warnings: string[]): Run[] {
  const runs: Run[] = [];
  const total = layout.totalPixels;
  let covered = 0;
  effectiveZones(layout).forEach((zone, index) => {
    const start = zone.start;
    const stop = Math.min(start + zone.length, total);
    if (start + zone.length > total) warnings.push(`"${zone.name}" goes past the last pixel and was trimmed.`);
    if (stop <= start) return;
    if (start > covered) runs.push({ start: covered, stop: start, layer: null, reverse: false });
    let layer: number | null = null;
    look.layers.forEach((l, li) => {
      if (!l.overlayEvery && targetMatches(l.target, zone, index)) layer = li;
    });
    const layerReverse = layer !== null && !!look.layers[layer].reverse;
    // Keep the full range: overlapping segments are drawn by WLED in id order,
    // so a later peak/apex zone sits on top of its roofline neighbour.
    runs.push({ start, stop, layer, reverse: layer === null ? false : !!zone.reversed !== layerReverse });
    covered = Math.max(covered, stop);
  });
  if (covered < total) runs.push({ start: covered, stop: total, layer: null, reverse: false });
  return runs;
}

function mergeAdjacent(runs: Run[]) {
  let i = 0;
  while (i < runs.length - 1) {
    const a = runs[i];
    const b = runs[i + 1];
    if (a.stop === b.start && a.layer === b.layer && a.reverse === b.reverse) {
      a.stop = b.stop;
      runs.splice(i + 1, 1);
    } else i++;
  }
}

/** Folds the shortest run into a neighbour until `max` remain. */
function reduceTo(runs: Run[], max: number) {
  while (runs.length > max && runs.length > 1) {
    let shortest = 0;
    for (let i = 1; i < runs.length; i++) if (len(runs[i]) < len(runs[shortest])) shortest = i;
    const run = runs[shortest];
    const prev = shortest > 0 ? runs[shortest - 1] : undefined;
    const next = shortest < runs.length - 1 ? runs[shortest + 1] : undefined;
    let target: Run;
    if (!prev) target = next!;
    else if (!next) target = prev;
    else if (prev.layer === run.layer && next.layer !== run.layer) target = prev;
    else if (next.layer === run.layer && prev.layer !== run.layer) target = next;
    else target = len(prev) >= len(next) ? prev : next;
    if (target === prev) prev.stop = run.stop;
    else target.start = run.start;
    runs.splice(shortest, 1);
    mergeAdjacent(runs);
  }
}
