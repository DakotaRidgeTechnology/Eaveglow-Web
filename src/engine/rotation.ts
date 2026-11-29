// Moves the lit lights over by one each day when light spacing leaves some
// LEDs off (e.g. every 4th), so every LED takes its turn instead of the same
// ones doing all the work. WLED does it on its own: its segment offset ("of")
// moves the physical lights after grouping/spacing (FX_fcn.cpp, wrapping
// within the segment), and weekday timers call small presets that set it.
import { HouseLayout } from './model';

export const SHIFT_PREFIX = 'Eaveglow shift: ';
/** When WLED moves the lights over: midday, when they're usually off. */
export const SHIFT_HOUR = 12;

/** Lights in one spacing repeat (4 for "every 4th"); 1 = nothing to rotate. */
export const rotationPeriod = (layout?: HouseLayout) =>
  layout?.rotateSpacing && layout.spacing ? Math.max(1, layout.spacing.lit + layout.spacing.skip) : 1;

/** Day d of the week (Monday = 0) uses shift d mod period, the same mapping the timers use. */
export const shiftForDay = (weekday: number, period: number) => (period > 1 ? weekday % period : 0);
export const todaysShift = (period: number, date = new Date()) => shiftForDay((date.getDay() + 6) % 7, period);

/**
 * One preset per shift, with the weekdays (WLED dow mask, bit 0 = Monday)
 * that use it. Only 7 weekdays, so spacing wider than every 7th light uses
 * 7 of its positions.
 */
export function shiftPlan(period: number): { shift: number; dow: number }[] {
  if (period <= 1) return [];
  const plan: { shift: number; dow: number }[] = [];
  for (let d = 0; d < 7; d++) {
    const shift = shiftForDay(d, period);
    const entry = plan.find((p) => p.shift === shift);
    if (entry) entry.dow |= 1 << d;
    else plan.push({ shift, dow: 1 << d });
  }
  return plan;
}

/**
 * Sets the offset on every segment the controller might have. WLED ignores
 * ids that don't exist (no "stop"), and leaves everything else as it is,
 * so this works whatever look is showing.
 */
export const shiftState = (shift: number, maxSegments: number) => ({
  seg: Array.from({ length: maxSegments }, (_, id) => ({ id, of: shift })),
});

export const shiftPresetName = (shift: number, period: number) => `${SHIFT_PREFIX}${shift + 1} of ${period}`;
