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
export const PRESETS_FILE = '/presets.json';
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

/**
 * The controller's presets, changed here and written back in one upload of
 * presets.json. Saving them one at a time (psave) makes WLED write the file
 * inside each web request (presets.cpp: "often causes presets.json
 * corruption"), and a few dozen in a row crash an ESP32 that's busy driving
 * its lights. A single upload is how WLED's own backup restore writes it.
 */
export class PresetFile {
  private constructor(private client: WledClient, private original: string, readonly presets: Record<string, any>) {}

  static async read(client: WledClient) {
    const presets = await client.fetchPresets();
    return new PresetFile(client, JSON.stringify(presets), structuredClone(presets));
  }

  /** Ids of presets whose name starts with `prefix`, by name. */
  named(prefix: string) {
    const out = new Map<string, number>();
    for (const [id, p] of Object.entries(this.presets)) if (typeof p?.n === 'string' && p.n.startsWith(prefix) && !out.has(p.n)) out.set(p.n, Number(id));
    return out;
  }

  deleteNamed(prefix: string, keep: (name: string, id: number) => boolean = () => false) {
    for (const [id, p] of Object.entries(this.presets)) if (typeof p?.n === 'string' && p.n.startsWith(prefix) && !keep(p.n, Number(id))) delete this.presets[id];
  }

  /** Uploads the file if anything changed, and checks it reads back the same. */
  async write() {
    const next = JSON.stringify({ 0: {}, ...this.presets });
    if (next === JSON.stringify({ 0: {}, ...JSON.parse(this.original) })) return;
    await this.client.uploadFile(PRESETS_FILE, next);
    const back = await this.client.fetchPresets().catch(() => null);
    if (JSON.stringify(back) !== next) {
      await this.client.uploadFile(PRESETS_FILE, this.original).catch(() => undefined);
      throw new WledError("Your controller didn't save the presets. Nothing was changed; try again.");
    }
    this.original = next;
  }
}

/** A preset as WLED stores one saved through the API: the state, its name,
 * and every other segment removed. */
const lookPreset = (state: any, name: string, maxSegments: number) => {
  const seg = [...(state.seg ?? [])];
  for (let id = seg.length; id < maxSegments; id++) seg.push({ id, stop: 0 });
  return { ...state, seg, on: true, n: name };
};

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

  const file = await PresetFile.read(client);
  let presets: { on?: number; off?: number } = {};
  let presetFor = (_lookId: string) => 0;
  if (check.timers.some((t) => t.en === 1)) {
    presets = ensurePresets(file);
    if (seasons) {
      const ids = await ensureSeasonPresets(file, seasons, snap.info.maxSegments);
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
    const ids = ensureShiftPresets(file, rotation, snap.info.maxSegments);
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
      const id = await ensureGameDayPreset(file, gameDays, snap.info.maxSegments);
      const [hour, min] = on.kind === 'clock' ? [on.hour, on.minute] : [on.kind === 'sunrise' ? 255 : 254, on.offset];
      timers = [...timers, ...gameDays.days.map((d) => ({ en: 1, hour, min, macro: id, dow: 0x7f, start: { ...d }, end: { ...d } }))];
      gameDaysWritten = true;
    }
  }
  const tz = timezoneFor(timezone, utcOffsetMinutes);
  if (!tz.exact) {
    warnings.push(`WLED doesn't know your time zone (${timezone}), so it uses a fixed UTC offset. Save the schedule again after daylight saving time changes.`);
  }
  if (!seasons) file.deleteNamed(SEASON_PREFIX);
  if (!rotate) file.deleteNamed(SHIFT_PREFIX);
  if (!gameDaysWritten) file.deleteNamed(GAME_DAY_PREFIX);
  // Presets first, so no timer ever calls one that isn't there.
  await backupTimers(client, await client.fetchConfig(), file.presets);
  await file.write();
  if (rotate) await client.setState(shiftState(todaysShift(rotation, now), snap.info.maxSegments));
  const cfg = await client.fetchConfig();
  const loc = schedule.location;
  await client.setConfig({
    ...preservedConfig(cfg),
    if: { ntp: { en: true, tz: tz.index, offset: tz.offsetSeconds, ...(loc ? { lt: loc.lat, ln: loc.lon } : {}) } },
    timers: { ins: timers },
  });
  // WLED recalculates sunrise/sunset when its clock jumps ≥60 s: nudge it.
  if (loc) {
    await client.setTime(new Date(now.getTime() - 61000));
    await client.setTime(now);
  }
  return { errors: [], warnings };
}

/**
 * The "move the lit lights over" presets (one per shift); returns shift →
 * preset id. Each preset only sets segment offsets, so it works under any look.
 */
function ensureShiftPresets(file: PresetFile, period: number, maxSegments: number): Map<number, number> {
  const existing = file.named(SHIFT_PREFIX);
  const plan = shiftPlan(period);
  const names = new Map(plan.map((p) => [p.shift, shiftPresetName(p.shift, period)]));
  const wanted = new Set(names.values());
  file.deleteNamed(SHIFT_PREFIX, (n, id) => wanted.has(n) && existing.get(n) === id);
  const missing = plan.filter((p) => !existing.has(names.get(p.shift)!));
  const free = freePresetIds(file.presets, missing.length);
  if (free.length < missing.length) throw new WledError('Your controller has no free preset slots to move the lights each day. Delete a preset in WLED and try again.');
  const ids = new Map<number, number>();
  for (const p of plan) ids.set(p.shift, existing.get(names.get(p.shift)!) ?? free[missing.indexOf(p)]);
  for (const p of missing) file.presets[ids.get(p.shift)!] = { ...shiftState(p.shift, maxSegments), n: names.get(p.shift) };
  return ids;
}

/** One preset with the team's look ("Eaveglow game day: …"). */
async function ensureGameDayPreset(file: PresetFile, g: GameDayInput, maxSegments: number): Promise<number> {
  const name = GAME_DAY_PREFIX + g.name;
  let id = file.named(GAME_DAY_PREFIX).get(name);
  file.deleteNamed(GAME_DAY_PREFIX, (_, pid) => pid === id);
  if (id !== undefined && !g.resave) return id;
  id ??= freePresetIds(file.presets, 1)[0];
  if (id === undefined) throw new WledError('Your controller has no free preset slots for game days. Delete a preset in WLED and try again.');
  file.presets[id] = lookPreset(await g.stateFor(g.lookId), name, maxSegments);
  return id;
}

const isEaveglowPreset = (p: any) =>
  typeof p?.n === 'string' && (p.n.startsWith('Eaveglow') || [...LEGACY_ON, ...LEGACY_OFF].includes(p.n));

/**
 * The first time Eaveglow replaces timers someone set up in WLED, keep a
 * copy on the controller so they can be put back (restoreOriginalTimers).
 */
async function backupTimers(client: WledClient, cfg: any, presets: Record<string, any>) {
  const timers: any[] = cfg?.timers?.ins ?? [];
  if (!timers.length || (await client.readFile(TIMERS_BACKUP))) return;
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

/** Adds the On/Off presets if missing. */
function ensurePresets(file: PresetFile): { on: number; off: number } {
  const found = findSchedulePresets(file.presets);
  const free = freePresetIds(file.presets, 2);
  let next = 0;
  const on = found.on ?? free[next++];
  const off = found.off ?? free[next++];
  if (on === undefined || off === undefined) {
    throw new WledError('Your controller has no free preset slots for the schedule. Delete a preset in WLED and try again.');
  }
  if (found.off === undefined) file.presets[off] = { n: OFF_PRESET, on: false };
  if (found.on === undefined) file.presets[on] = { n: ON_PRESET, on: true };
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
 * One preset per autopilot look ("Eaveglow season: Pumpkin Patch"); returns
 * look id → preset id. Season presets no longer used are removed.
 */
async function ensureSeasonPresets(file: PresetFile, seasons: SeasonInput, maxSegments: number): Promise<Map<string, number>> {
  const existing = file.named(SEASON_PREFIX);
  // Preset name for each look; two looks with the same name get "(2)".
  const names = new Map<string, string>();
  for (const id of new Set(seasons.periods.flatMap((p) => p.lookIds))) {
    const base = SEASON_PREFIX + seasons.nameOf(id);
    let name = base;
    for (let k = 2; [...names.values()].includes(name); k++) name = `${base} (${k})`;
    names.set(id, name);
  }
  const wanted = new Set(names.values());
  file.deleteNamed(SEASON_PREFIX, (n, id) => wanted.has(n) && existing.get(n) === id);

  const ids = new Map<string, number>();
  const missing: string[] = [];
  for (const [lookId, name] of names) {
    const id = existing.get(name);
    if (id === undefined) missing.push(lookId);
    else ids.set(lookId, id);
  }
  const free = freePresetIds(file.presets, missing.length);
  if (free.length < missing.length) {
    throw new WledError('Your controller has no free preset slots for the seasons. Delete a preset in WLED and try again.');
  }
  missing.forEach((lookId, i) => ids.set(lookId, free[i]));
  for (const lookId of seasons.resave ? names.keys() : missing) {
    file.presets[ids.get(lookId)!] = lookPreset(await seasons.stateFor(lookId), names.get(lookId)!, maxSegments);
  }
  return ids;
}
