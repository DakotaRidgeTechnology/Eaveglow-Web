// Writes a Schedule to the controller, replacing all of its timers (port of
// lib/app/schedule_service.dart; see docs/architecture.md → Scheduling).
import { MonthDay, Period, rotationDays } from './autopilot';
import { SHIFT_HOUR, SHIFT_PREFIX, shiftPlan, shiftPresetName, shiftState, todaysShift } from './rotation';
import { Schedule } from './model';
import { DatedPreset, SeasonalOn, capabilitiesFor, compileSchedule } from './scheduleCompiler';
import { timezoneFor } from './timezones';
import { WledClient, WledError } from './wledClient';

export const ON_PRESET = 'Eaveglow: Lights On';
export const OFF_PRESET = 'Eaveglow: Lights Off';
export const SEASON_PREFIX = 'Eaveglow season: ';
export const TIMERS_BACKUP = '/eaveglow-timers-backup.json';
const LEGACY_ON = ['Looks: Lights On'];
const LEGACY_OFF = ['Looks: Lights Off'];

export function findSchedulePresets(presets: Record<string, any>): { on?: number; off?: number } {
  const find = (names: string[], on: boolean) => {
    for (const [id, p] of Object.entries(presets)) if (p && names.includes(p.n) && p.on === on) return Number(id);
    return undefined;
  };
  return { on: find([ON_PRESET, ...LEGACY_ON], true), off: find([OFF_PRESET, ...LEGACY_OFF], false) };
}

/** Free preset ids, highest first (WLED allows 1-250). */
export function freePresetIds(presets: Record<string, any>, count: number): number[] {
  const used = new Set(Object.keys(presets).map(Number));
  const out: number[] = [];
  for (let id = 250; id >= 1 && out.length < count; id--) if (!used.has(id)) out.push(id);
  return out;
}

/** Settings WLED resets on any partial /json/cfg post unless they're sent. */
export function preservedConfig(cfg: any): object {
  const led = cfg?.hw?.led;
  const gc = cfg?.light?.gc;
  const pick = (o: any, keys: string[]) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
  return {
    ...(led ? { hw: { led: pick(led, ['rgbwm', 'fps']) } } : {}),
    ...(gc ? { light: { gc: pick(gc, ['bri', 'col', 'val']) } } : {}),
  };
}

export interface ScheduleResult {
  errors: string[];
  warnings: string[];
}

export interface SeasonInput {
  periods: Period[];
  /** The WLED state (seg, on) that shows a look, and its name. */
  stateFor: (lookId: string) => Promise<object>;
  nameOf: (lookId: string) => string;
  /** Re-save presets that already exist (their look may have changed). */
  resave: boolean;
}

/** Game days: the team's look at the normal on-time on these dates. */
export interface GameDayInput {
  lookId: string;
  name: string;
  days: MonthDay[];
  stateFor: (lookId: string) => Promise<object>;
  resave: boolean;
}

export const GAME_DAY_PREFIX = 'Eaveglow game day: ';

export async function applySchedule(
  client: WledClient,
  schedule: Schedule,
  timezone: string,
  utcOffsetMinutes: number,
  now = new Date(),
  seasons?: SeasonInput,
  /** Lights in the spacing repeat when the lit lights move each day (1 = off). */
  rotation = 1,
  gameDays?: GameDayInput,
): Promise<ScheduleResult> {
  const snap = await client.fetchSnapshot();
  const caps = capabilitiesFor(snap.info.ver, snap.info.arch);
  const placeholder = (presetFor: (lookId: string) => number, plain: number): SeasonalOn | number =>
    seasons ? { dated: datedPresets(seasons.periods, presetFor), plain } : plain;
  const check = compileSchedule(schedule, placeholder(() => 1, 1), 1, caps, now);
  if (check.errors.length) return check;

  let presets: { on?: number; off?: number } = {};
  let presetFor = (_lookId: string) => 0;
  if (check.timers.some((t) => t.en === 1)) {
    presets = await ensurePresets(client, snap.state.on);
    if (seasons) {
      const ids = await ensureSeasonPresets(client, seasons, snap.info.maxSegments);
      presetFor = (id) => ids.get(id) ?? 0;
    }
  }
  const compiled = compileSchedule(schedule, placeholder(presetFor, presets.on ?? 0), presets.off ?? 0, caps, now);

  const warnings = [...compiled.warnings];
  let timers = compiled.timers;
  const rotate = rotation > 1 && !caps.legacy;
  if (rotation > 1 && caps.legacy) warnings.push('Moving the lit lights each day needs WLED 16.');
  if (rotate) {
    const plan = shiftPlan(rotation);
    if (timers.length + plan.length > caps.maxTimers) {
      return { errors: [`Moving the lit lights each day needs ${plan.length} more WLED timers, but your controller allows ${caps.maxTimers}. Turn off some seasons or times.`], warnings };
    }
    const ids = await ensureShiftPresets(client, rotation, snap.info.maxSegments, now);
    timers = [...timers, ...plan.map((p) => ({ en: 1, hour: SHIFT_HOUR, min: 0, macro: ids.get(p.shift) ?? 0, dow: p.dow, start: { mon: 1, day: 1 }, end: { mon: 12, day: 31 } }))];
  }
  // Game days go last: when several timers fire in the same minute WLED
  // applies the last one (checkTimers → applyPreset only records it), so the
  // team's look wins over the season look at the on-time.
  let gameDaysWritten = false;
  if (gameDays?.days.length) {
    const on = schedule.enabled ? schedule.windows.find((w) => w.enabled)?.on : undefined;
    if (!on) warnings.push('Game days need "Automatic on & off" with at least one time turned on.');
    else if (caps.legacy) warnings.push('Game days need WLED 16.');
    else {
      if (timers.length + gameDays.days.length > caps.maxTimers) {
        return { errors: [`Game days need ${gameDays.days.length} more WLED timers, but your controller allows ${caps.maxTimers}. Turn off some seasons or times.`], warnings };
      }
      const id = await ensureGameDayPreset(client, gameDays, snap.info.maxSegments);
      const [hour, min] = on.kind === 'clock' ? [on.hour, on.minute] : [on.kind === 'sunrise' ? 255 : 254, on.offset];
      timers = [...timers, ...gameDays.days.map((d) => ({ en: 1, hour, min, macro: id, dow: 0x7f, start: { ...d }, end: { ...d } }))];
      gameDaysWritten = true;
    }
  }
  const tz = timezoneFor(timezone, utcOffsetMinutes);
  if (!tz.exact) {
    warnings.push(`WLED doesn't know your time zone (${timezone}), so it uses a fixed UTC offset. Save the schedule again after daylight saving time changes.`);
  }
  const cfg = await client.fetchConfig();
  await backupTimers(client, cfg);
  const loc = schedule.location;
  await client.setConfig({
    ...preservedConfig(cfg),
    if: { ntp: { en: true, tz: tz.index, offset: tz.offsetSeconds, ...(loc ? { lt: loc.lat, ln: loc.lon } : {}) } },
    timers: { ins: timers },
  });
  if (!seasons) await deleteSeasonPresets(client);
  if (!rotate) await deletePresetsNamed(client, SHIFT_PREFIX);
  if (!gameDaysWritten) await deletePresetsNamed(client, GAME_DAY_PREFIX);
  // WLED recalculates sunrise/sunset when its clock jumps ≥60 s: nudge it.
  if (loc) {
    await client.setTime(new Date(now.getTime() - 61000));
    await client.setTime(now);
  }
  return { errors: [], warnings };
}

/**
 * Saves the "move the lit lights over" presets (one per shift) and returns
 * shift → preset id; then sets today's shift. Each preset only sets segment
 * offsets, so it works under any look.
 */
async function ensureShiftPresets(client: WledClient, period: number, maxSegments: number, now: Date): Promise<Map<number, number>> {
  const presets = await client.fetchPresets();
  const existing = new Map<string, number>();
  for (const [id, p] of Object.entries(presets)) if (p?.n?.startsWith(SHIFT_PREFIX)) existing.set(p.n, Number(id));
  const plan = shiftPlan(period);
  const names = new Map(plan.map((p) => [p.shift, shiftPresetName(p.shift, period)]));
  const missing = plan.filter((p) => !existing.has(names.get(p.shift)!));
  const free = freePresetIds(presets, missing.length);
  if (free.length < missing.length) throw new WledError('Your controller has no free preset slots to move the lights each day. Delete a preset in WLED and try again.');
  const ids = new Map<number, number>();
  for (const p of plan) ids.set(p.shift, existing.get(names.get(p.shift)!) ?? free[missing.indexOf(p)]);
  for (const p of missing) await client.setState({ ...shiftState(p.shift, maxSegments), psave: ids.get(p.shift), n: names.get(p.shift), o: true });
  const wanted = new Set(names.values());
  for (const [name, id] of existing) if (!wanted.has(name)) await client.setState({ pdel: id });
  await client.setState(shiftState(todaysShift(period, now), maxSegments));
  return ids;
}

/** One preset with the team's look ("Eaveglow game day: …"); saving it shows
 * it, so the lights are put back afterwards. */
async function ensureGameDayPreset(client: WledClient, g: GameDayInput, maxSegments: number): Promise<number> {
  const presets = await client.fetchPresets();
  const name = GAME_DAY_PREFIX + g.name;
  let id: number | undefined;
  for (const [pid, p] of Object.entries(presets)) {
    if (!p?.n?.startsWith(GAME_DAY_PREFIX)) continue;
    if (p.n === name && id === undefined) id = Number(pid);
    else await client.setState({ pdel: Number(pid) });
  }
  if (id !== undefined && !g.resave) return id;
  id ??= freePresetIds(presets, 1)[0];
  if (id === undefined) throw new WledError('Your controller has no free preset slots for game days. Delete a preset in WLED and try again.');
  const before = await client.fetchState();
  try {
    const state: any = await g.stateFor(g.lookId);
    const seg = [...(state.seg ?? [])];
    for (let i = seg.length; i < maxSegments; i++) seg.push({ id: i, stop: 0 });
    await client.setState({ ...state, seg, on: true, psave: id, n: name, o: true });
  } finally {
    const seg: object[] = before.seg.map((s) => ({ ...s }));
    for (let i = seg.length; i < maxSegments; i++) seg.push({ id: i, stop: 0 });
    await client.setState({ on: before.on, bri: before.bri, seg });
  }
  return id;
}

async function deletePresetsNamed(client: WledClient, prefix: string) {
  for (const [id, p] of Object.entries(await client.fetchPresets())) if (p?.n?.startsWith(prefix)) await client.setState({ pdel: Number(id) });
}

const isEaveglowPreset = (p: any) =>
  typeof p?.n === 'string' && (p.n.startsWith('Eaveglow') || [...LEGACY_ON, ...LEGACY_OFF].includes(p.n));

/**
 * The first time Eaveglow replaces timers someone set up in WLED, keep a
 * copy on the controller so they can be put back (restoreOriginalTimers).
 */
async function backupTimers(client: WledClient, cfg: any) {
  const timers: any[] = cfg?.timers?.ins ?? [];
  if (!timers.length || (await client.readFile(TIMERS_BACKUP))) return;
  const presets = await client.fetchPresets();
  const theirs = timers.some((t) => t.en && t.macro && !isEaveglowPreset(presets[t.macro]));
  if (theirs) await client.uploadFile(TIMERS_BACKUP, JSON.stringify({ savedAt: new Date().toISOString(), timers }));
}

/** Puts back the timers saved before Eaveglow's first schedule. */
export async function restoreOriginalTimers(client: WledClient): Promise<boolean> {
  const backup = await client.readFile(TIMERS_BACKUP);
  if (!Array.isArray(backup?.timers)) return false;
  const cfg = await client.fetchConfig();
  await client.setConfig({ ...preservedConfig(cfg), timers: { ins: backup.timers } });
  return true;
}

/** Creates the On/Off presets if missing, ending in the lights' original state. */
async function ensurePresets(client: WledClient, wasOn: boolean): Promise<{ on: number; off: number }> {
  const presets = await client.fetchPresets();
  const found = findSchedulePresets(presets);
  if (found.on !== undefined && found.off !== undefined) return { on: found.on, off: found.off };
  const free = freePresetIds(presets, 2);
  let next = 0;
  const on = found.on ?? free[next++];
  const off = found.off ?? free[next++];
  if (on === undefined || off === undefined) {
    throw new WledError('Your controller has no free preset slots for the schedule. Delete a preset in WLED and try again.');
  }
  const saveOn = () => client.setState({ psave: on, n: ON_PRESET, o: true, on: true });
  const saveOff = () => client.setState({ psave: off, n: OFF_PRESET, o: true, on: false });
  const needOn = found.on === undefined;
  const needOff = found.off === undefined;
  if (wasOn) {
    if (needOff) await saveOff();
    if (needOn) await saveOn();
    else await client.setState({ on: true });
  } else {
    if (needOn) await saveOn();
    if (needOff) await saveOff();
    else await client.setState({ on: false });
  }
  return { on, off };
}

/** One dated "on" preset per look of each period, on its rotation days. */
export function datedPresets(periods: Period[], presetFor: (lookId: string) => number): DatedPreset[] {
  return periods.flatMap((p) => {
    const days = rotationDays(p.lookIds.length);
    return days.map((dow, i) => ({ preset: presetFor(p.lookIds[i]), start: p.start, end: p.end, dow }));
  });
}

/**
 * Saves one preset per autopilot look ("Eaveglow season: Pumpkin Patch")
 * and returns look id → preset id. Saving a preset also shows it, so the
 * lights are put back the way they were afterwards. Season presets no
 * longer used are deleted.
 */
async function ensureSeasonPresets(client: WledClient, seasons: SeasonInput, maxSegments: number): Promise<Map<string, number>> {
  const presets = await client.fetchPresets();
  const existing = seasonPresetIds(presets);
  // Preset name for each look; two looks with the same name get "(2)".
  const names = new Map<string, string>();
  for (const id of new Set(seasons.periods.flatMap((p) => p.lookIds))) {
    const base = SEASON_PREFIX + seasons.nameOf(id);
    let name = base;
    for (let k = 2; [...names.values()].includes(name); k++) name = `${base} (${k})`;
    names.set(id, name);
  }

  const ids = new Map<string, number>();
  const missing: string[] = [];
  for (const [lookId, name] of names) {
    const id = existing.get(name);
    if (id === undefined) missing.push(lookId);
    else ids.set(lookId, id);
  }
  const free = freePresetIds(presets, missing.length);
  if (free.length < missing.length) {
    throw new WledError('Your controller has no free preset slots for the seasons. Delete a preset in WLED and try again.');
  }
  missing.forEach((lookId, i) => ids.set(lookId, free[i]));

  const toSave = seasons.resave ? [...names.keys()] : missing;
  if (toSave.length) {
    const before = await client.fetchState();
    try {
      for (const lookId of toSave) {
        const state: any = await seasons.stateFor(lookId);
        const seg = [...(state.seg ?? [])];
        for (let id = seg.length; id < maxSegments; id++) seg.push({ id, stop: 0 });
        await client.setState({ ...state, seg, on: true, psave: ids.get(lookId), n: names.get(lookId), o: true });
      }
    } finally {
      const seg: object[] = before.seg.map((s) => ({ ...s }));
      for (let id = seg.length; id < maxSegments; id++) seg.push({ id, stop: 0 });
      await client.setState({ on: before.on, bri: before.bri, seg });
    }
  }

  const wanted = new Set(names.values());
  for (const [name, id] of existing) if (!wanted.has(name)) await client.setState({ pdel: id });
  return ids;
}

const seasonPresetIds = (presets: Record<string, any>) => {
  const out = new Map<string, number>();
  for (const [id, p] of Object.entries(presets)) if (p?.n?.startsWith(SEASON_PREFIX)) out.set(p.n, Number(id));
  return out;
};

/** Removes season presets once autopilot is off. */
async function deleteSeasonPresets(client: WledClient) {
  for (const id of seasonPresetIds(await client.fetchPresets()).values()) await client.setState({ pdel: id });
}
