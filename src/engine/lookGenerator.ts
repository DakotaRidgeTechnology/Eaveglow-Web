import { paletteByWledName } from './library';
import { LookLayer, Rgb, Zone, newId } from './model';

type EffectFamily = 'sparkle' | 'flow' | 'rain' | 'solid';

/** Rule for generating a layer from zones matching a pattern. */
interface GenerationRule {
  /** Case-insensitive partial matches on the zone name. */
  keywords: string[];
  /** Effect families that suit this part of the house. */
  families: EffectFamily[];
  /** Faithful (non-random) layer settings. */
  layer: Omit<LookLayer, 'target'>;
  /** Higher = rendered later (on top). */
  priority: number;
}

/** Which real WLED effects belong to each family, matched by name. */
const FAMILY_KEYWORDS: Record<EffectFamily, string[]> = {
  sparkle: ['sparkle', 'twinkle', 'glitter', 'candle'],
  flow: ['colorwaves', 'flow', 'stream', 'aurora', 'pacifica', 'sinelon', 'lake', 'ripple'],
  rain: ['rain', 'drip'],
  solid: ['solid', 'breathe', 'fade', 'colorloop', 'gradient'],
};

/** Coordinated moods: pick one per look, then a different palette per zone. */
const PALETTE_MOODS: Record<string, string[]> = {
  warm: ['Sunset', 'Sunset 2', 'Orangery', 'Vintage', 'C9', 'Candy', 'Sakura', 'Autumn'],
  cool: ['Ocean', 'Beach', 'Atlantica', 'Breeze', 'Cloud', 'Semi Blue', 'April Night'],
  nature: ['Forest', 'Rivendell', 'Landscape', 'Aurora', 'Aurora 2', 'Cloud', 'Orange & Teal'],
  festive: ['C9', 'C9 New', 'Candy', 'Pink Candy', 'Sherbet', 'Pastel', 'Sunset 2', 'Sakura'],
};

const COLOR_VARIATIONS: [number, number, number][] = [
  [1, 1, 1], [1.18, 0.92, 0.8], [0.85, 1.08, 1.18],
  [1.05, 0.8, 1.2], [1.2, 1.12, 0.72], [0.78, 1.2, 0.95],
];

/** Default generation rules based on common naming patterns. */
export const DEFAULT_GENERATION_RULES: GenerationRule[] = [
  {
    keywords: ['apex'],
    families: ['sparkle'],
    priority: 100,
    layer: {
      effect: ['Sparkle', 'Twinkle', 'Twinklefox'],
      palette: [],
      colors: [[255, 120, 30], [255, 200, 150]],
      speed: 120,
      intensity: 200,
    },
  },
  {
    keywords: ['peak'],
    families: ['sparkle'],
    priority: 80,
    layer: {
      effect: ['Twinkle', 'Sparkle', 'Glitter'],
      palette: [],
      colors: [[255, 220, 50], [255, 170, 0], [255, 255, 255]],
      speed: 150,
      intensity: 220,
    },
  },
  {
    keywords: ['front', 'soffit'],
    families: ['rain', 'flow'],
    priority: 40,
    layer: {
      effect: ['Rain', 'Drip', 'Drip Drop'],
      palette: [],
      colors: [[255, 255, 255], [200, 220, 255], [180, 200, 255]],
      speed: 100,
      intensity: 180,
    },
  },
  {
    keywords: ['side'],
    families: ['flow', 'rain'],
    priority: 35,
    layer: {
      effect: ['Colorwaves', 'Rain', 'Flow'],
      palette: [],
      colors: [[100, 200, 255], [50, 150, 255], [0, 100, 200]],
      speed: 120,
      intensity: 160,
    },
  },
  {
    keywords: ['garage'],
    families: ['solid', 'flow'],
    priority: 30,
    layer: {
      effect: ['Solid', 'Breathe'],
      palette: [],
      colors: [[255, 180, 120], [255, 200, 150]],
      speed: 80,
      intensity: 140,
    },
  },
  {
    keywords: ['*'],
    families: ['solid'],
    priority: 0,
    layer: {
      effect: ['Solid'],
      palette: [],
      colors: [[255, 200, 150]],
      speed: 64,
      intensity: 128,
    },
  },
];

/** Match a zone name against generation rules, highest priority first. */
function matchZoneToRule(zoneName: string): GenerationRule {
  const lower = zoneName.toLowerCase();
  const sorted = [...DEFAULT_GENERATION_RULES].sort((a, b) => b.priority - a.priority);
  return (
    sorted.find((rule) => rule.keywords.some((k) => k === '*' || lower.includes(k.toLowerCase()))) ??
    DEFAULT_GENERATION_RULES[DEFAULT_GENERATION_RULES.length - 1]
  );
}

/** Turn any text into a stable 32-bit seed (FNV-1a). */
export function seedFromText(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic PRNG so a seed always regenerates the same look. */
function makeRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const matchesKeyword = (name: string, keyword: string) =>
  keyword === 'rain' ? /\brain(?!bow)\b/i.test(name) : name.toLowerCase().includes(keyword);
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));
const pick = <T,>(items: T[], rand: () => number): T | undefined =>
  items.length ? items[Math.floor(rand() * items.length)] : undefined;

/** Everything the coherent generator decides once for the whole look. */
interface CoherentContext {
  rand: () => number;
  effects: string[];
  colors: Rgb[];
  speed: number;
  intensity: number;
  used: Set<string>;
}

/** Pick one effect that fits the zone family and hasn't been used yet. */
function chooseEffect(rule: GenerationRule, ctx: CoherentContext): string {
  const matchesFamily = (name: string, family: EffectFamily) =>
    FAMILY_KEYWORDS[family].some((k) => matchesKeyword(name, k));

  const unused = ctx.effects.filter((e) => !ctx.used.has(e));
  const fromFamilies = rule.families.flatMap((family) => unused.filter((e) => matchesFamily(e, family)));
  // De-duplicate while preserving family priority order.
  const candidates = [...new Set(fromFamilies)];
  const chosen = pick(candidates, ctx.rand) ?? pick(unused, ctx.rand) ?? rule.layer.effect[0];
  ctx.used.add(chosen);
  return chosen;
}

/** Blend a zone family's own colors with that zone's palette accent. */
const mixColor = (base: Rgb, accent: Rgb): Rgb => [
  Math.round(base[0] * 0.6 + accent[0] * 0.4),
  Math.round(base[1] * 0.6 + accent[1] * 0.4),
  Math.round(base[2] * 0.6 + accent[2] * 0.4),
];

const varyColor = (colors: Rgb[], index: number): Rgb[] => {
  const factor = COLOR_VARIATIONS[index % COLOR_VARIATIONS.length];
  return colors.map((c) => [
    Math.min(255, Math.round(c[0] * factor[0])),
    Math.min(255, Math.round(c[1] * factor[1])),
    Math.min(255, Math.round(c[2] * factor[2])),
  ] as Rgb);
};

function sampleUnique<T>(items: T[], count: number, rand: () => number): T[] {
  const pool = [...items];
  const out: T[] = [];
  for (let i = 0; i < count && pool.length; i++) {
    out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  }
  return out;
}

/** One layer per zone: shared family effect, distinct palette and tint. */
function buildCoherentLayers(
  groups: Map<number, { rule: GenerationRule; zones: Zone[] }>,
  priorities: number[],
  availablePalettes: string[],
  ctx: CoherentContext
): LookLayer[] {
  const moods = Object.entries(PALETTE_MOODS).filter(([, list]) =>
    list.some((p) => availablePalettes.includes(p))
  );
  const mood = pick(moods, ctx.rand);
  const moodInstalled = (mood ? mood[1] : availablePalettes).filter((p) => availablePalettes.includes(p));
  const familyPicks = sampleUnique(moodInstalled, Math.min(moodInstalled.length, priorities.length), ctx.rand);
  while (familyPicks.length < priorities.length && moodInstalled.length) {
    familyPicks.push(pick(moodInstalled, ctx.rand) ?? moodInstalled[0]);
  }

  const layers: LookLayer[] = [];
  priorities.forEach((priority, familyIndex) => {
    const group = groups.get(priority)!;
    const rule = group.rule;
    const effect = chooseEffect(rule, ctx);
    const basePalette = familyPicks[familyIndex];
    const paletteChoices = basePalette
      ? [basePalette, ...moodInstalled.filter((p) => p !== basePalette)]
      : [];
    const speed = clamp(ctx.speed + Math.floor(ctx.rand() * 25) - 12, 16, 250);
    const intensity = clamp(ctx.intensity + Math.floor(ctx.rand() * 25) - 12, 16, 250);
    group.zones.forEach((zone, n) => {
      const paletteName = paletteChoices.length ? paletteChoices[n % paletteChoices.length] : undefined;
      const stops = paletteName
        ? (paletteByWledName(paletteName)?.stops ?? ctx.colors).filter((c) => c.some((v) => v > 20)).slice(0, 2)
        : [];
      const accent = stops.length ? stops : ctx.colors;
      const colors = varyColor(
        rule.layer.colors.map((c, i) => mixColor(c, accent[i % accent.length])),
        n
      );
      layers.push({
        ...rule.layer,
        target: { kind: 'zones', zoneIds: [zone.id] },
        effect: [effect],
        palette: paletteName ? [paletteName] : [],
        colors,
        speed,
        intensity,
      });
    });
  });
  return layers;
}

export interface GenerateOptions {
  name?: string;
  emoji?: string;
  category?: string;
  /** One palette for the whole look, effects varied by zone type. */
  coherent?: boolean;
  /** Effects available on this controller (snapshot.effects). */
  effects?: string[];
  /** Palettes available on this controller (snapshot.palettes). */
  palettes?: string[];
  /** Any number — the same seed always regenerates the same look. */
  seed?: number;
}

/**
 * Generate a look from zones.
 *
 * Faithful mode uses the fixed rules. Coherent mode picks one coordinated
 * mood, then a different palette and tint for every zone while keeping one
 * family-appropriate effect per zone type — varied, but deliberately decorated.
 */
export function generateLookFromZones(
  zones: Zone[],
  options: GenerateOptions = {}
): { id: string; name: string; emoji: string; category: string; layers: LookLayer[] } {
  const groups = new Map<number, { rule: GenerationRule; zones: Zone[] }>();
  for (const zone of zones) {
    const rule = matchZoneToRule(zone.name);
    if (!groups.has(rule.priority)) groups.set(rule.priority, { rule, zones: [] });
    groups.get(rule.priority)!.zones.push(zone);
  }
  const priorities = [...groups.keys()].sort((a, b) => a - b);

  const seed = options.seed ?? Math.floor(Math.random() * 0xffffffff);
  const rand = makeRandom(seed);

  // Decide the shared look once, before any layer is created.
  const availablePalettes = (options.palettes ?? []).filter(
    (p) => p && !/^(default|\* colors only)$/i.test(p.trim())
  );
  const fallbackPalette = pick(availablePalettes, rand);
  const paletteStops = fallbackPalette ? paletteByWledName(fallbackPalette)?.stops : undefined;
  // Skip near-black gradient stops (e.g. Icefire starts at black) so a solid
  // effect never comes out dark; the palette still supplies the real gradient.
  const visibleStops = paletteStops?.filter((c) => c.some((v) => v > 20));
  const ctx: CoherentContext = {
    rand,
    effects: options.effects?.length
      ? options.effects
      : [...new Set(DEFAULT_GENERATION_RULES.flatMap((r) => r.layer.effect))],
    colors: visibleStops?.length ? visibleStops.slice(0, 2) : [[255, 170, 90], [255, 255, 255]],
    speed: 64 + Math.floor(rand() * 70),
    intensity: 110 + Math.floor(rand() * 70),
    used: new Set<string>(),
  };

  const layers = options.coherent
    ? buildCoherentLayers(groups, priorities, availablePalettes, ctx)
    : priorities.map((priority) => {
        const group = groups.get(priority)!;
        return {
          ...group.rule.layer,
          target: { kind: 'zones' as const, zoneIds: group.zones.map((z) => z.id) },
        };
      });

  // A whole-house base first (the editor's "Everything else", and what a
  // shared look needs), with one layer per part on top of it.
  const generic = DEFAULT_GENERATION_RULES[DEFAULT_GENERATION_RULES.length - 1].layer;
  const base: LookLayer = { ...generic, target: { kind: 'all' }, colors: options.coherent ? [ctx.colors[0]] : generic.colors };

  return {
    id: newId(),
    name: options.name ?? (options.coherent ? 'Coherent' : 'Generated'),
    emoji: options.emoji ?? '🤖',
    category: options.category ?? 'Generated',
    layers: [base, ...layers],
  };
}
