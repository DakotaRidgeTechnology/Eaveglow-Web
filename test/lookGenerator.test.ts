import { generateLookFromZones, seedFromText } from '../src/engine/lookGenerator';
import { wled16Effects, wled16Palettes } from './fixtures_wled16';

const zones = [
  { id: 'side', name: 'Garage Left Side', start: 0, length: 30 },
  { id: 'front', name: 'Lower Front 1', start: 30, length: 40 },
  { id: 'apex', name: 'Garage Apex Left', start: 70, length: 1 },
];

const coherent = (seed: number) =>
  generateLookFromZones(zones, {
    coherent: true,
    effects: wled16Effects,
    palettes: wled16Palettes,
    seed,
  });

/** Everything that matters about a generated look, minus the random look id. */
const recipe = (look: ReturnType<typeof coherent>) =>
  look.layers.slice(1).map((l) => ({
    effect: l.effect[0],
    palette: l.palette[0],
    colors: l.colors,
    speed: l.speed,
    intensity: l.intensity,
    target: l.target,
  }));

describe('coherent look generation', () => {
  it('regenerates exactly the same look from the same seed', () => {
    expect(recipe(coherent(12345))).toEqual(recipe(coherent(12345)));
  });

  it('gives a different look from a different seed', () => {
    expect(recipe(coherent(1))).not.toEqual(recipe(coherent(2)));
  });

  it('uses only effects the controller actually has', () => {
    for (const layer of coherent(777).layers.slice(1)) {
      expect(wled16Effects).toContain(layer.effect[0]);
    }
  });

  it('uses a different palette from one mood for every zone', () => {
    const look = coherent(4242);
    const palettes = new Set(look.layers.slice(1).map((l) => l.palette[0]));
    expect(palettes.size).toBe(look.layers.slice(1).length);
    for (const p of palettes) expect(wled16Palettes).toContain(p);
  });

  it('varies colors between zones', () => {
    const look = coherent(4242);
    const colorSets = look.layers.slice(1).map((l) => JSON.stringify(l.colors));
    expect(new Set(colorSets).size).toBe(colorSets.length);
  });

  it('keeps one effect per family but varies palette and tint within it', () => {
    const sameFamily = [
      { id: 'a', name: 'Lower Front 1', start: 0, length: 10 },
      { id: 'b', name: 'Upper Front 1', start: 10, length: 10 },
    ];
    const look = generateLookFromZones(sameFamily, {
      coherent: true, effects: wled16Effects, palettes: wled16Palettes, seed: 77,
    });
    expect(look.layers.slice(1)).toHaveLength(2);
    expect(look.layers.slice(1)[0].effect[0]).toBe(look.layers.slice(1)[1].effect[0]);
    expect(look.layers.slice(1)[0].palette[0]).not.toBe(look.layers.slice(1)[1].palette[0]);
    expect(look.layers.slice(1)[0].colors).not.toEqual(look.layers.slice(1)[1].colors);
  });

  it('gives each part a different effect', () => {
    const effects = coherent(99).layers.slice(1).map((l) => l.effect[0]);
    expect(new Set(effects).size).toBe(effects.length);
  });

  it('keeps zone targets and layer stacking order', () => {
    const look = coherent(15);
    expect(look.layers.slice(1)).toHaveLength(3);
    // Sorted by priority: front 40, side 35, apex 100 -> apex renders last.
    expect(look.layers.slice(1)[2].target).toEqual({ kind: 'zones', zoneIds: ['apex'] });
    expect(look.layers.slice(1).map((l) => (l.target.kind === 'zones' ? l.target.zoneIds : []))).toEqual([
      ['side'],
      ['front'],
      ['apex'],
    ]);
  });

  it('stays faithful to the naming rules with coherent off', () => {
    const look = generateLookFromZones(zones, { seed: 12345 });
    expect(look.layers.slice(1).map((l) => l.effect[0])).toEqual(['Colorwaves', 'Rain', 'Sparkle']);
    expect(look.layers.slice(1).some((l) => l.palette.length > 0)).toBe(false);
  });

  it('survives an offline snapshot with no effect or palette lists', () => {
    const look = generateLookFromZones(zones, { coherent: true, seed: 3 });
    expect(look.layers.slice(1)).toHaveLength(3);
    expect(look.layers.slice(1).every((l) => l.effect.length === 1)).toBe(true);
  });

  it('starts with a whole-house base, then one layer per part', () => {
    for (const look of [coherent(5), generateLookFromZones(zones, { effects: wled16Effects, palettes: wled16Palettes })]) {
      expect(look.layers[0].target).toEqual({ kind: 'all' });
      expect(look.layers.slice(1).every((l) => l.target.kind === 'zones')).toBe(true);
    }
  });

  it('turns a text seed into a repeatable number', () => {
    expect(seedFromText('halloween')).toBe(seedFromText('halloween'));
    expect(seedFromText('halloween')).not.toBe(seedFromText('christmas'));
  });
});
