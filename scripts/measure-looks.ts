// Measures how bright each built-in look really is on your lights.
//
//   npm run measure-looks -- 192.168.1.50            (every look, ~25 minutes)
//   npm run measure-looks -- 192.168.1.50 --only=nfl,sunrise (ids containing any of these)
//
// For each look it shows the look for a few seconds and reads WLED's live
// colors (/json/live), then shows the same look standing still for
// comparison. The lights are put back the way they were at the end (also on
// Ctrl-C). Writes look-brightness.json (send this to the developer) and
// look-brightness.md (a table, dimmest first) to the current folder.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CustomPaletteInstaller, customPalettesIn, paletteSlots } from '../src/engine/customPalettes';
import { builtinLooks } from '../src/engine/library';
import { Measured, lightOutput, referenceLook, showing } from '../src/engine/lookLevels';
import { HouseLayout, Look, WledState } from '../src/engine/model';
import { restoreState } from '../src/engine/propSync';
import { EffectCatalog, compileLook, toStateJson } from '../src/engine/segmentCompiler';
import { WledClient } from '../src/engine/wledClient';

const args = process.argv.slice(2);
const host = args.find((a) => !a.startsWith('--'));
const only = args.find((a) => a.startsWith('--only='))?.slice(7);
const quick = args.includes('--quick'); // for testing the script itself
if (!host) {
  console.error('Usage: npm run measure-looks -- <controller ip> [--only=<part of a look id>,<another>]');
  process.exit(1);
}
const base = /^https?:\/\//.test(host) ? host.replace(/\/$/, '') : `http://${host}`;
const client = new WledClient(base, undefined, 8000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, quick ? Math.min(ms, 20) : ms));
const BRI = 128;
// npm runs scripts in the project folder; write where the command was typed.
const outDir = process.env.INIT_CWD ?? process.cwd();

// Live colors. WLED's standard builds share them over its WebSocket (what
// WLED's own "Peek" view uses: binary frames 'L', version, then R,G,B per
// light, up to 1024 lights); /json/live is only in some builds.
let socket: WebSocket | undefined;
let latest: string[] = [];
let frames = 0;

function connectLive(): Promise<boolean> {
  const WS = (globalThis as any).WebSocket as typeof WebSocket | undefined;
  if (!WS) return Promise.resolve(false);
  return new Promise((resolve) => {
    const s = new WS(base.replace(/^http/, 'ws') + '/ws');
    s.binaryType = 'arraybuffer';
    const give = setTimeout(() => (s.close(), resolve(false)), 5000);
    s.onopen = () => s.send(JSON.stringify({ lv: true }));
    s.onmessage = (e) => {
      if (typeof e.data === 'string') return;
      const b = new Uint8Array(e.data as ArrayBuffer);
      if (b[0] !== 0x4c) return; // 'L'
      const out: string[] = [];
      for (let i = b[1] === 2 ? 4 : 2; i + 2 < b.length; i += 3) out.push(((b[i] << 16) | (b[i + 1] << 8) | b[i + 2]).toString(16).padStart(6, '0'));
      latest = out;
      frames++;
      if (socket !== s) {
        socket = s;
        clearTimeout(give);
        resolve(true);
      }
    };
    s.onerror = () => (clearTimeout(give), resolve(false));
    s.onclose = (e) => {
      lastClose = e.code;
      if (socket === s) socket = undefined;
    };
  });
}

let noSocket = false;
let lastClose: number | undefined;
let recoveries = 0;

/** Waits for a frame newer than `seen`; false after `ms`. */
async function freshFrame(seen: number, ms: number) {
  for (let t = 0; frames === seen && t < ms / 50; t++) await sleep(50);
  return frames !== seen;
}

async function live(): Promise<string[]> {
  if (!socket && !noSocket && !(await connectLive())) noSocket = true;
  if (!socket) {
    const res = await fetch(`${base}/json/live`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`Couldn't read the live colors: no WebSocket connection, and /json/live answered ${res.status}. Use Node 22 or newer, and close WLED's Peek view if it's open.`);
    return ((await res.json()).leds ?? []) as string[];
  }
  // A fresh frame, not one from before the look changed. WLED pauses live
  // frames while its send queue is busy (each look change is broadcast to
  // every viewer) and can drop connections when short of memory, so ask
  // again, then reconnect, before giving up.
  const seen = frames;
  if (await freshFrame(seen, 1500)) return latest;
  for (let attempt = 0; attempt < 3; attempt++) {
    recoveries++;
    if (socket && attempt === 0) socket.send(JSON.stringify({ lv: true }));
    else {
      socket?.close();
      socket = undefined;
      await sleep(500);
      if (!(await connectLive())) continue;
    }
    if (await freshFrame(seen, 2500)) return latest;
  }
  throw new Error(`WLED stopped sending live colors${lastClose ? ` (it closed the connection, code ${lastClose})` : ''}. Close WLED's Peek view if it's open in a browser, and try again.`);
}

/** Average light output over `samples` reads, `gap` ms apart. */
async function measure(samples: number, gap: number): Promise<number> {
  let sum = 0;
  for (let i = 0; i < samples; i++) {
    sum += lightOutput(await live());
    if (i < samples - 1) await sleep(gap);
  }
  return sum / samples;
}

async function main() {
  const snap = await client.fetchSnapshot();
  const raw = await fetch(`${base}/json/info`).then((r) => r.json());
  const settings = (await client.readFile('/eaveglow.json')) ?? {};
  const layout: HouseLayout = settings.layout ?? { totalPixels: snap.info.ledCount, zones: [] };
  const installer = new CustomPaletteInstaller(client, () => settings.customPalettes ?? {}, () => undefined);
  const catalog = (extra: Record<string, number>) => new EffectCatalog(snap.effects, snap.palettes, extra, fxdata);
  const fxdata = await client.fetchFxData();
  const wanted = only?.split(',').map((x) => x.trim()).filter(Boolean);
  const looks = builtinLooks.filter((l) => !wanted?.length || wanted.some((w) => l.id.includes(w)));
  console.log(`${snap.info.name ?? 'WLED'} ${snap.info.ver}, ${snap.info.ledCount} lights, ${looks.length} looks (about ${Math.ceil((looks.length * 8.5) / 60)} minutes).`);
  if (raw?.leds?.maxpwr > 0) console.log(`Note: WLED's power limiter is on (${raw.leds.maxpwr} mA); it can make bright looks measure dimmer.`);

  const before: WledState = await client.fetchState();
  let restored = false;
  const restore = async () => {
    if (restored) return;
    restored = true;
    await client.setState(restoreState(before, Math.max(snap.info.maxSegments, (await client.fetchState()).seg.length))).catch(() => undefined);
    console.log('Lights put back the way they were.');
  };
  process.on('SIGINT', () => void restore().then(() => process.exit(130)));

  const show = async (look: Look) => {
    const wanted = customPalettesIn(look.layers.map((l) => l.palette));
    const extra = wanted.length ? (await installer.ensure(wanted, paletteSlots(snap.info.ver, snap.info.arch))).ids : {};
    const compiled = compileLook(layout, look, catalog(extra), snap.info.maxSegments);
    await client.setState({ ...toStateJson(compiled, snap.info.maxSegments, 0), bri: BRI });
  };

  const rows: Measured[] = [];
  try {
    for (const [i, look] of looks.entries()) {
      await show(referenceLook(look));
      await sleep(1200);
      const still = await measure(2, 200);
      await show(look);
      await sleep(2000);
      const output = await measure(20, 200);
      const row = { id: look.id, name: look.name, effects: [...new Set(look.layers.map((l) => l.effect[0]))], output, still };
      rows.push(row);
      console.log(`${String(i + 1).padStart(3)}/${looks.length}  ${Math.round(showing(row) * 100).toString().padStart(3)}%  ${look.name} (${row.effects.join(', ')})`);
    }
  } finally {
    if (recoveries) console.log(`(The live view needed ${recoveries} retries.)`);
    socket?.close();
    await restore();
  }

  const report = { measuredAt: new Date().toISOString(), wled: snap.info.ver, leds: snap.info.ledCount, bri: BRI, spacing: layout.spacing ?? null, looks: rows };
  writeFileSync(join(outDir, 'look-brightness.json'), JSON.stringify(report, null, 1));
  const table = [...rows].sort((a, b) => a.output - b.output).map((r) => `| ${r.name} | ${r.effects.join(', ')} | ${Math.round(r.output * 100)}% | ${Math.round(showing(r) * 100)}% |`);
  writeFileSync(join(outDir, 'look-brightness.md'), `# Look brightness\n\nLight output (100% = every light full white) and share of each look's own colors that's lit, on average (WLED ${snap.info.ver}, ${snap.info.ledCount} lights).\n\n| Look | Effect | Light | Colors lit |\n|---|---|---|---|\n${table.join('\n')}\n`);
  console.log(`Wrote look-brightness.json and look-brightness.md in ${outDir}. Send look-brightness.json back.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
