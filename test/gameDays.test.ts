import { fetchGames, gameDaysFingerprint, needsCheck, upcomingGameDays } from '../src/engine/gameDays';

const event = (date: string, state: string, name = 'Denver Broncos at Kansas City Chiefs') => ({ date, name, competitions: [{ status: { type: { state } } }] });
const espn = (regular: any[], playoffs: any[] = []) =>
  (async (url: string) => new Response(JSON.stringify({ events: url.includes('seasontype=3') ? playoffs : regular }), { status: 200 })) as unknown as typeof fetch;

describe('game days', () => {
  const now = new Date(2026, 10, 25, 12);
  it("reads the team's games that haven't finished, playoffs included, soonest first", async () => {
    const calls: string[] = [];
    const f = (async (url: string) => (calls.push(url), espn([event('2026-11-30T18:00Z', 'pre'), event('2026-11-20T18:00Z', 'post'), event('2026-12-07T18:00Z', 'pre')], [event('2027-01-10T21:00Z', 'pre', 'Wild Card')])(url))) as typeof fetch;
    const games = await fetchGames('KC', f, now);
    expect(calls[0]).toContain('/teams/kc/schedule');
    expect(games.map((g) => g.name)).toEqual(['Denver Broncos at Kansas City Chiefs', 'Denver Broncos at Kansas City Chiefs', 'Wild Card']);
    expect(games[0].date).toBe(new Date('2026-11-30T18:00Z').toLocaleDateString('en-CA'));
  });

  it('the next few game days go to the controller; today counts', () => {
    const g = (date: string) => ({ date, kickoff: `${date}T18:00:00.000Z`, name: 'x' });
    const days = upcomingGameDays([g('2026-11-24'), g('2026-11-25'), g('2026-11-30'), g('2026-12-07'), g('2026-12-14'), g('2026-12-21')], now);
    expect(days).toEqual([{ mon: 11, day: 25 }, { mon: 11, day: 30 }, { mon: 12, day: 7 }, { mon: 12, day: 14 }]);
    expect(gameDaysFingerprint('builtin.nfl_kc', days)).toBe('builtin.nfl_kc:11-25,11-30,12-7,12-14');
  });

  it('re-reads the schedule twice a day at most, and only when turned on', () => {
    expect(needsCheck(undefined)).toBe(false);
    expect(needsCheck({ enabled: false, lookId: 'x' })).toBe(false);
    expect(needsCheck({ enabled: true, lookId: 'x' })).toBe(true);
    const t = Date.parse('2026-11-25T12:00:00Z');
    expect(needsCheck({ enabled: true, lookId: 'x', checkedAt: '2026-11-25T06:00:00Z' }, t)).toBe(false);
    expect(needsCheck({ enabled: true, lookId: 'x', checkedAt: '2026-11-24T20:00:00Z' }, t)).toBe(true);
  });
});
