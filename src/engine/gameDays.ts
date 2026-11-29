// Game days for a favorite NFL team: the team's look comes on at the normal
// on-time on days it plays. Optional and off by default: when on, the app
// reads the team's schedule from ESPN's public (unofficial) data while it's
// open, and writes the next few game days to WLED timers. Nothing else leaves
// the network.
import { MonthDay } from './autopilot';

export interface Game {
  /** Local date of the kickoff, 'YYYY-MM-DD'. */
  date: string;
  /** Kickoff time (ISO, UTC). */
  kickoff: string;
  /** As ESPN lists it, e.g. "Denver Broncos at Kansas City Chiefs". */
  name: string;
}

export interface GameDay {
  enabled: boolean;
  /** The NFL look to show; its `team` is the ESPN abbreviation. */
  lookId: string;
  /** Upcoming games from the last check. */
  games?: Game[];
  /** When the schedule was last read (ISO). */
  checkedAt?: string;
  /** gameDaysFingerprint of the days last written to the controller. */
  synced?: string;
}

/** Game days written to WLED timers at a time (one timer each); the app
 * moves the window forward whenever it's opened. */
export const GAME_DAYS_AHEAD = 4;
/** Re-read the schedule at most this often (flexed games move). */
export const RECHECK_MS = 12 * 3600 * 1000;

const API = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams';

const localDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The team's games that haven't finished (regular season and playoffs), soonest first. */
export async function fetchGames(team: string, fetchImpl: typeof fetch = (...a) => fetch(...a), now = new Date()): Promise<Game[]> {
  const games = new Map<string, Game>();
  for (const query of ['', '?seasontype=3']) {
    const res = await fetchImpl(`${API}/${encodeURIComponent(team.toLowerCase())}/schedule${query}`);
    if (!res.ok) throw new Error(`The schedule couldn't be read (${res.status}).`);
    const json = await res.json();
    for (const e of json?.events ?? []) {
      const state = e?.competitions?.[0]?.status?.type?.state;
      const kickoff = new Date(e?.date);
      if (state === 'post' || isNaN(kickoff.getTime())) continue;
      if (kickoff.getTime() < now.getTime() - 6 * 3600 * 1000) continue;
      games.set(e.date, { date: localDate(kickoff), kickoff: kickoff.toISOString(), name: String(e?.name ?? 'Game') });
    }
  }
  return [...games.values()].sort((a, b) => a.kickoff.localeCompare(b.kickoff));
}

/** The next game days to write to the controller (today included). */
export function upcomingGameDays(games: Game[] = [], today = new Date()): MonthDay[] {
  const t = localDate(today);
  const days = [...new Set(games.map((g) => g.date).filter((d) => d >= t))].sort().slice(0, GAME_DAYS_AHEAD);
  return days.map((d) => ({ mon: Number(d.slice(5, 7)), day: Number(d.slice(8, 10)) }));
}

export const gameDaysFingerprint = (lookId: string, days: MonthDay[]) => `${lookId}:${days.map((d) => `${d.mon}-${d.day}`).join(',')}`;

/** Re-read the schedule? */
export const needsCheck = (g: GameDay | undefined, now = Date.now()) =>
  !!g?.enabled && (!g.checkedAt || now - Date.parse(g.checkedAt) > RECHECK_MS);
