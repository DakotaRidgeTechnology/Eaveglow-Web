// Brightness levels for the built-in looks, worked out from measurements on
// real lights (scripts/measure-looks.ts). Looks differ a lot in how much
// light they give (busy effects light only part of the house at a time,
// whites are brighter than deep colors), so the brightest are turned down to
// about the brightness of a typical look. Used by the scripts only; the
// app just reads each look's `level`.
import { Look } from './model';

/** Meant to be mostly dark (flashes); not turned down, and not part of the target. */
export const FLASH_EFFECTS = ['Lightning', 'Strobe', 'Strobe Rainbow', 'Strobe Mega', 'Fireworks', 'Fireworks 1D', 'Fireworks Starburst', 'Chase Flash', 'Heartbeat'];
/** No look is turned down below this. */
export const MIN_LEVEL = 35;

/** The same look standing still: each layer's colors (or color theme) shown steadily. */
export function referenceLook(look: Look): Look {
  return {
    ...look,
    level: undefined,
    // WLED: Solid Pattern alternates colors 1 and 2 one light each (speed and
    // intensity 0), Solid Pattern Tri cycles three; Palette at speed 0 holds still.
    layers: look.layers.map((l) => ({
      ...l,
      effect: [l.colors.length >= 3 ? 'Solid Pattern Tri' : l.colors.length === 2 ? 'Solid Pattern' : l.colors.length ? 'Solid' : 'Palette'],
      speed: 0,
      intensity: 0,
    })),
  };
}

/** Light output of WLED live colors ("RRGGBB"), 0-1: gamma undone, then averaged. */
export function lightOutput(hexes: string[]): number {
  if (!hexes.length) return 0;
  let sum = 0;
  for (const h of hexes) {
    const v = parseInt(h, 16);
    for (const c of [(v >> 16) & 255, (v >> 8) & 255, v & 255]) sum += (c / 255) ** 2.2;
  }
  return sum / (hexes.length * 3);
}

export interface Measured {
  id: string;
  name: string;
  effects: string[];
  /** Light output while the effect runs. */
  output: number;
  /** Light output of the same look standing still. */
  still: number;
}

/** How much of its own colors a look shows on average (1 = all of them, all the time). */
export const showing = (m: Measured) => (m.still > 0 ? m.output / m.still : 1);

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 1;
};

export const isFlash = (m: Pick<Measured, 'effects'>) => m.effects.some((e) => FLASH_EFFECTS.includes(e));

/**
 * Level for each look, by how bright it looks from the street (its light
 * output): the target is the median output of all looks but flashes; looks
 * brighter than that are turned down to it (never below MIN_LEVEL), dimmer
 * looks and flashes stay at 100.
 */
export function computeLevels(rows: Measured[]): { target: number; levels: Map<string, number> } {
  const target = median(rows.filter((m) => !isFlash(m)).map((m) => m.output));
  const levels = new Map<string, number>();
  for (const m of rows) {
    const level = isFlash(m) || m.output <= target ? 100 : Math.max(MIN_LEVEL, Math.round((100 * target) / m.output));
    levels.set(m.id, level);
  }
  return { target, levels };
}

/** Several reports in order; a later one's rows replace earlier rows with the same id. */
export const mergeReports = (reports: { looks: Measured[] }[]): Measured[] => [...new Map(reports.flatMap((r) => r.looks).map((m) => [m.id, m])).values()];
