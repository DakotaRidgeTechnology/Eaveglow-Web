import { builtinLooks, effectStyles, lookCategories, palettePresets, colorGroups, styleById, teamGroups } from '../src/engine/library';
import { HouseLayout, Look, sequential, splitZone, zonesFromSegments, suggestedSpacing, spacingLabel, validateLayout, overlapWarnings } from '../src/engine/model';
import { readFileSync } from 'node:fs';
import { EffectCatalog, compileLook, parseEffectData, toStateJson } from '../src/engine/segmentCompiler';
import { wled015Effects, wled015Palettes } from './fixtures_wled015';
import { wled16Effects, wled16Palettes } from './fixtures_wled16';

const cat015 = new EffectCatalog(wled015Effects, wled015Palettes);
const cat16 = new EffectCatalog(wled16Effects, wled16Palettes);
// WLED 16's /json/fxdata (effect metadata), generated from WLED's source for e2e/wled16-effects.json.
const fxdata16: string[] = JSON.parse(readFileSync(new URL('../e2e/wled16-fxdata.json', import.meta.url), 'utf8'));
const cat16fx = new EffectCatalog(wled16Effects, wled16Palettes, {}, fxdata16);
const zone = (id: string, start: number, length: number, reversed = false) => ({ id, name: id, start, length, reversed });
const solid = (rgb: [number, number, number], target: any = { kind: 'all' }): Look => ({
  id: 't', name: 't', emoji: '',
  layers: [{ target, effect: ['Solid'], palette: [], colors: [rgb], speed: 128, intensity: 128 }],
});
const look = (id: string) => builtinLooks.find((l) => l.id === `builtin.${id}`)!;

describe('library (exported from the Flutter app)', () => {
  it('has the full catalogue', () => {
    expect(builtinLooks.length).toBe(203);
    expect(effectStyles.length).toBe(94);
    expect(palettePresets.length).toBe(70);
    expect(colorGroups.flatMap((g) => g.colors).length).toBe(66);
    for (const c of lookCategories) expect(builtinLooks.some((l) => l.category === c)).toBe(true);
  });

  it('NFL: 32 team-color looks, 4 per division, named by city and colors', () => {
    const nfl = builtinLooks.filter((l) => l.category === 'NFL');
    expect(nfl).toHaveLength(32);
    expect(new Set(nfl.map((l) => l.team)).size).toBe(32);
    for (const g of teamGroups) expect(nfl.filter((l) => l.group === g.id), g.name).toHaveLength(4);
    // City + color names, not team nicknames (trademarks).
    const nicknames = /chiefs|packers|cowboys|eagles|bears|giants|jets|patriots|steelers|raiders|49ers|niners|vikings|lions|bills|dolphins/i;
    for (const l of nfl) expect(l.name, l.name).not.toMatch(nicknames);
    expect(new Set(nfl.map((l) => l.name)).size).toBe(32);
  });

  it('every look compiles on WLED 0.15 and 16.0.1 without warnings', () => {
    const layout: HouseLayout = { totalPixels: 300, zones: sequential([zone('left', 0, 100), zone('peak', 0, 50, true), zone('right', 0, 150)]) };
    for (const [v, cat] of [['0.15', cat015], ['16', cat16]] as const) {
      for (const l of builtinLooks) {
        const r = compileLook(layout, l, cat, 32);
        expect(r.warnings, `${l.name} on ${v}`).toEqual([]);
        expect(r.previewColors.length).toBe(r.segments.length);
      }
    }
  });

  it('every look shows all its colors on WLED 16', () => {
    expect(JSON.parse(readFileSync(new URL('../e2e/wled16-effects.json', import.meta.url), 'utf8'))).toEqual(wled16Effects);
    for (const l of builtinLooks) {
      const segs = compileLook({ totalPixels: 100, zones: [] }, l, cat16fx, 32).segments;
      l.layers.forEach((layer, i) => {
        const shown = layer.colors.filter((c) => c.some((v) => v > 0)).length;
        // WLED has 3 color slots: more colors only make sense through a palette.
        if (!layer.palette.length) expect(shown, `${l.name}: more than 3 colors needs a palette`).toBeLessThanOrEqual(3);
        const info = cat16fx.effectColors(segs[i]?.fx ?? 0);
        if (!layer.palette.length && info?.palette && shown > Math.max(1, info.slots)) {
          expect(wled16Palettes[segs[i].pal!], `${l.name} would only show color 1`).toBe('* Colors Only');
        }
      });
    }
  });

  it('every effect style resolves on WLED 16; replaced effects fall back to particle versions', () => {
    for (const s of effectStyles) expect(cat16.effectId(s.wled), s.label).not.toBeUndefined();
    expect(wled16Effects[cat16.effectId(styleById('fire')!.wled)!]).toBe('PS Fire 1D');
    expect(wled16Effects[cat16.effectId(styleById('meteor')!.wled)!]).toBe('Meteor');
  });
});

describe('segment compiler', () => {
  it('whole strip with no zones', () => {
    const r = compileLook({ totalPixels: 120, zones: [] }, solid([255, 0, 0]), cat16);
    expect(r.segments).toHaveLength(1);
    expect([r.segments[0].start, r.segments[0].stop]).toEqual([0, 120]);
  });

  it('alternate zones and painter order (Christmas Classic)', () => {
    const r = compileLook({ totalPixels: 90, zones: [zone('a', 0, 30), zone('b', 30, 30), zone('c', 60, 30)] }, look('christmas_classic'), cat16);
    expect(r.segments.map((s) => [s.start, s.stop])).toEqual([[0, 30], [30, 60], [60, 90]]);
    expect(r.segments.map((s) => s.col![0])).toEqual([[255, 0, 0], [0, 255, 0], [255, 0, 0]]);
  });

  it('gaps become off segments; untargeted zones are off', () => {
    const r = compileLook({ totalPixels: 100, zones: [zone('a', 10, 20), zone('b', 50, 20)] }, solid([0, 0, 255], { kind: 'zones', zoneIds: ['b'] }), cat16);
    expect(r.segments.map((s) => [s.start, s.stop, s.on])).toEqual([[0, 50, false], [50, 70, true], [70, 100, false]]);
  });

  it('reversed zones', () => {
    const r = compileLook({ totalPixels: 60, zones: [zone('a', 0, 30), zone('b', 30, 30, true)] }, solid([255, 0, 0]), cat16);
    expect(r.segments.map((s) => s.rev)).toEqual([false, true]);
  });

  it('house spacing → grp/spc; a look can override it; bulbs give green off off off red', () => {
    const layout: HouseLayout = { totalPixels: 40, zones: [], spacing: { lit: 1, skip: 3 } };
    const bulbs = compileLook(layout, look('bulbs_red_green'), cat16).segments[0];
    expect(wled16Effects[bulbs.fx!]).toBe('Solid Pattern');
    expect([bulbs.sx, bulbs.ix, bulbs.grp, bulbs.spc]).toEqual([0, 0, 1, 3]);
    const override = solid([1, 2, 3]);
    override.layers[0].spacing = { lit: 1, skip: 0 };
    expect(compileLook(layout, override, cat16).segments[0].spc).toBe(0);
  });

  it('unknown effects fall back with a warning; too many segments are simplified', () => {
    const l = solid([1, 1, 1]);
    l.layers[0].effect = ['Nope'];
    expect(compileLook({ totalPixels: 10, zones: [] }, l, cat16).warnings[0]).toContain('Nope');
    const zones = Array.from({ length: 10 }, (_, i) => zone(`z${i}`, i * 10, i === 0 ? 2 : 10));
    const r = compileLook({ totalPixels: 92, zones }, look('christmas_classic'), cat16, 4);
    expect(r.segments.length).toBeLessThanOrEqual(4);
    let cursor = 0;
    for (const s of r.segments) {
      expect(s.start).toBe(cursor);
      cursor = s.stop;
    }
    expect(cursor).toBe(92);
  });

  it('Magic Icicles: a dim base with every 4th lit light twinkling on top', () => {
    const fxName = (s: any) => wled16Effects[s.fx];
    const one = compileLook({ totalPixels: 300, zones: [] }, look('magic_icicles'), cat16, 32);
    expect(one.warnings).toEqual([]);
    expect(one.segments).toHaveLength(2);
    expect(one.segments[0]).toMatchObject({ id: 0, start: 0, stop: 300, grp: 1, spc: 0, col: [[66, 70, 77], [0, 0, 0], [0, 0, 0]] });
    expect(fxName(one.segments[0])).toBe('Solid');
    expect(one.segments[1]).toMatchObject({ id: 1, start: 0, stop: 300, grp: 1, spc: 3, col: [[220, 235, 255], [66, 70, 77], [0, 0, 0]] });
    expect(fxName(one.segments[1])).toBe('Fairytwinkle');
    expect(wled16Palettes[one.segments[1].pal!]).toBe('* Color 1');

    // With house spacing (1 on, 3 off) the twinkles land on every 4th *lit* light.
    const spaced = compileLook({ totalPixels: 300, zones: [], spacing: { lit: 1, skip: 3 } }, look('magic_icicles'), cat16, 32);
    expect(spaced.segments.map((s) => [s.grp, s.spc])).toEqual([[1, 3], [1, 15]]);

    // Two parts with an unlit gap: one overlay per lit part, after every base segment.
    const parts = compileLook({ totalPixels: 300, zones: [zone('a', 0, 100), zone('b', 150, 150, true)] }, look('magic_icicles'), cat16, 32);
    expect(parts.segments.map((s) => [s.start, s.stop, s.on, fxName(s)])).toEqual([
      [0, 100, true, 'Solid'],
      [100, 150, false, 'Solid'],
      [150, 300, true, 'Solid'],
      [0, 100, true, 'Fairytwinkle'],
      [150, 300, true, 'Fairytwinkle'],
    ]);
    expect(parts.segments[4].rev).toBe(true);
    expect(parts.segments.map((s) => s.id)).toEqual([0, 1, 2, 3, 4]);

    // On a small segment budget the house is simplified so base + overlays fit.
    const tight = compileLook({ totalPixels: 300, zones: [zone('a', 0, 100), zone('b', 150, 150, true)] }, look('magic_icicles'), cat16, 3);
    expect(tight.segments.length).toBeLessThanOrEqual(3);
  });

  it("a look with more colors than its effect shows uses them as the palette", () => {
    expect(parseEffectData('!,Hue;!;!;;pal=26')).toEqual({ slots: 1, palette: true });
    expect(parseEffectData('!,!;!,!;!;;m12=0')).toEqual({ slots: 2, palette: true });
    expect(parseEffectData('')).toBeUndefined();
    const waves = (colors: [number, number, number][]): Look => ({
      id: 't', name: 't', emoji: '',
      layers: [{ target: { kind: 'all' }, effect: ['Colorwaves'], palette: [], colors, speed: 128, intensity: 128 }],
    });
    const pal = (l: Look, cat = cat16fx) => wled16Palettes[compileLook({ totalPixels: 10, zones: [] }, l, cat).segments[0].pal!];
    // Colorwaves shows only color 1 with the Default palette.
    expect(pal(waves([[255, 0, 0], [0, 255, 0], [0, 0, 255]]))).toBe('* Colors Only');
    expect(pal(waves([[255, 0, 0]]))).toBe('Default');
    // Twinkle shows two colors (twinkle and background): two colors stay on Default.
    const twinkle: Look = { ...waves([]), layers: [{ ...waves([]).layers[0], effect: ['Twinkle'], colors: [[255, 255, 255], [0, 0, 80]] }] };
    expect(pal(twinkle)).toBe('Default');
    // Without the controller's effect metadata nothing changes.
    expect(pal(waves([[255, 0, 0], [0, 255, 0], [0, 0, 255]]), cat16)).toBe('Default');
    // Rainbow Wave is a real rainbow.
    expect(pal(look('rainbow_wave'))).toBe('Rainbow');
  });

  it('state JSON deletes leftover segments', () => {
    const j = toStateJson(compileLook({ totalPixels: 10, zones: [] }, solid([1, 2, 3]), cat16), 3) as any;
    expect(j.seg[0].col).toEqual([[1, 2, 3], [0, 0, 0], [0, 0, 0]]);
    expect(j.seg.slice(1)).toEqual([{ id: 1, stop: 0 }, { id: 2, stop: 0 }]);
    const glitter = compileLook({ totalPixels: 10, zones: [] }, look('evergreen'), cat16).segments[0];
    expect(glitter.col).toEqual([[0, 120, 10], [255, 170, 0], [255, 170, 0]]);
  });

  it('splitting a part and setting starts by hand', () => {
    const roof = zone('roof', 100, 120);
    const parts = splitZone(roof, [85, 40, 999, 40]);
    expect(parts.map((z) => [z.name, z.start, z.length])).toEqual([['roof 1', 100, 40], ['roof 2', 140, 45], ['roof 3', 185, 35]]);
    expect(parts[0].id).toBe('roof');
    expect(new Set(parts.map((z) => z.id)).size).toBe(3);
    expect(splitZone(roof, [0, 120])).toEqual([roof]);
    // A 1-light peak: split after 40 and 41.
    expect(splitZone(roof, [40, 41]).map((z) => z.length)).toEqual([40, 1, 79]);
    // Hand-set starts: gaps stay off; overlaps are allowed and drawn in zone order.
    const gap: HouseLayout = { totalPixels: 200, zones: [zone('a', 0, 50), zone('b', 60, 40)], manualStarts: true };
    expect(validateLayout(gap)).toEqual([]);
    const segs = compileLook(gap, solid([255, 0, 0]), cat16).segments;
    expect(segs.map((s) => [s.start, s.stop, s.on])).toEqual([[0, 50, true], [50, 60, false], [60, 100, true], [100, 200, false]]);
    const overlap: HouseLayout = { totalPixels: 100, zones: [zone('a', 0, 50), zone('b', 40, 40)], manualStarts: true };
    expect(validateLayout(overlap)).toEqual([]);
    expect(overlapWarnings(overlap)[0]).toMatch(/overlaps/);
    const overlapSegs = compileLook(overlap, solid([255, 0, 0]), cat16).segments;
    expect(overlapSegs.map((s) => [s.start, s.stop])).toEqual([[0, 50], [40, 80], [80, 100]]);
  });

  it("parts from WLED's named segments", () => {
    const segs: any[] = [
      { id: 2, start: 120, stop: 200, n: 'Garage', rev: true },
      { id: 0, start: 0, stop: 100, n: 'Roofline' },
      { id: 1, start: 0, stop: 100, n: 'Roofline overlay' }, // same range (e.g. Magic Icicles' overlay)
      { id: 3, start: 100, stop: 120, on: false }, // gap
      { id: 4, start: 200, stop: 400 }, // past the end, unnamed
    ];
    expect(zonesFromSegments(segs, 300).map(({ name, start, length, reversed }) => ({ name, start, length, reversed }))).toEqual([
      { name: 'Roofline', start: 0, length: 100, reversed: undefined },
      { name: 'Garage', start: 120, length: 80, reversed: true },
      { name: 'Part 3', start: 200, length: 100, reversed: undefined },
    ]);
  });

  it('spacing helpers', () => {
    expect(suggestedSpacing(2)).toEqual({ lit: 1, skip: 5 });
    expect(suggestedSpacing(18)).toEqual({ lit: 1, skip: 0 });
    expect(spacingLabel({ lit: 1, skip: 3 })).toBe('Every 4th');
    expect(spacingLabel({ lit: 2, skip: 7 })).toBe('2 on, 7 off');
  });
});
