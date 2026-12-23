import { builtinLooks } from '../src/engine/library';
import { FLASH_EFFECTS, MIN_LEVEL, Measured, computeLevels, lightOutput, referenceLook } from '../src/engine/lookLevels';
import { decodeLook, encodeLook } from '../src/engine/lookShare';
import { Look, levelBri } from '../src/engine/model';
import { compileController } from '../src/engine/props';
import { EffectCatalog, compileLook } from '../src/engine/segmentCompiler';
import { wled16Effects, wled16Palettes } from './fixtures_wled16';

const cat = new EffectCatalog(wled16Effects, wled16Palettes);
const look = (id: string) => builtinLooks.find((l) => l.id === `builtin.${id}`)!;

describe('look brightness level', () => {
  it('sets WLED segment brightness on every segment of the look; none means full', () => {
    const icicles = look('magic_icicles'); // base + twinkling overlay
    const full = compileLook({ totalPixels: 100, zones: [] }, { ...icicles, level: undefined }, cat, 32).segments;
    expect(full.map((s) => s.bri)).toEqual([255, 255]);
    const half = compileLook({ totalPixels: 100, zones: [] }, { ...icicles, level: 50 }, cat, 32).segments;
    expect(half.map((s) => s.bri)).toEqual([128, 128]);
    expect(levelBri({ level: 0 })).toBe(3); // at least 1 %
    expect(levelBri({ level: 400 })).toBe(255);
  });

  it("multiplies with a prop's own brightness", () => {
    const path = { id: 'p', name: 'Path', kind: 'pathLights' as const, controllerId: 'c', start: 0, count: 10, brightness: 50 };
    const segs = compileController([path], { ...look('warm_white'), level: 50 }, cat, 10, 32).segments;
    expect(segs[0].bri).toBe(64);
  });

  it('is kept when a look is shared', () => {
    const mine: Look = { ...look('warm_white'), level: 60 };
    expect(decodeLook(encodeLook(mine, []), []).level).toBe(60);
    expect(decodeLook(encodeLook({ ...mine, level: undefined }, []), []).level).toBeUndefined();
  });

  it('built-in levels are between the floor and 100', () => {
    for (const l of builtinLooks) if (l.level !== undefined) expect(l.level).toBeGreaterThanOrEqual(MIN_LEVEL), expect(l.level).toBeLessThanOrEqual(100);
  });
});

describe('measuring', () => {
  it('the still copy shows each layer steadily in its own colors', () => {
    const r = referenceLook({ ...look('magic_icicles'), level: 40 });
    expect(r.level).toBeUndefined();
    expect(r.layers.map((l) => l.effect[0])).toEqual(['Solid', 'Solid Pattern']); // the twinkles' two colors alternate
    const two = referenceLook({ id: 'x', name: 'x', emoji: '', layers: [{ target: { kind: 'all' }, effect: ['Twinklefox'], palette: [], colors: [[255, 0, 0], [0, 255, 0]], speed: 100, intensity: 100 }] });
    expect(two.layers[0]).toMatchObject({ effect: ['Solid Pattern'], speed: 0, intensity: 0 });
    const pal = referenceLook({ id: 'x', name: 'x', emoji: '', layers: [{ target: { kind: 'all' }, effect: ['Colorwaves'], palette: ['Rainbow'], colors: [], speed: 100, intensity: 100 }] });
    expect(pal.layers[0].effect).toEqual(['Palette']);
  });

  it('light output undoes gamma', () => {
    expect(lightOutput(['FFFFFF'])).toBe(1);
    expect(lightOutput(['000000', 'FFFFFF'])).toBe(0.5);
    expect(lightOutput(['808080'])).toBeCloseTo(0.22, 2); // half the value is about a fifth of the light
  });

  it('turns looks brighter than the typical moving look down to it, with a floor; flashes stay', () => {
    const m = (id: string, effect: string, lit: number): Measured => ({ id, name: id, effects: [effect], output: lit, still: 1 });
    const rows = [m('solid', 'Solid', 1), m('a', 'Twinklefox', 0.3), m('b', 'Theater', 0.5), m('c', 'Colorwaves', 0.9), m('d', 'Chase 2', 0.2), m('flash', FLASH_EFFECTS[0], 0.05)];
    const { target, levels } = computeLevels(rows);
    expect(target).toBe(0.4); // median of 0.3, 0.5, 0.9, 0.2
    expect(Object.fromEntries(levels)).toEqual({ solid: 40, a: 100, b: 80, c: 44, d: 100, flash: 100 });
    expect(computeLevels([m('solid', 'Solid', 1), m('dim', 'Twinkle', 0.1)]).levels.get('solid')).toBe(MIN_LEVEL);
  });
});
