// Measures how bright each built-in look really is on your lights.
//
//   npm run measure-looks -- 192.168.1.50            (every look, ~25 minutes)
//   npm run measure-looks -- 192.168.1.50 --only=nfl (just ids containing "nfl")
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
  console.error('Usage: npm run measure-looks -- <controller ip> [--only=<text in look id>]');
  process.exit(1);
}
const base = /^https?:\/\//.test(host) ? host.replace(/\/$/, '') : `http://${host}`;
const client = new WledClient(base, undefined, 8000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, quick ? Math.min(ms, 20) : ms));
const BRI = 128;
// npm runs scripts in the project folder; write where the command was typed.
const outDir = process.env.INIT_CWD ?? process.cwd();

async function live(): Promise<string[]> {
  const res = await fetch(`${base}/json/live`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`/json/live answered ${res.status}`);
  return ((await res.json()).leds ?? []) as string[];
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
  const looks = builtinLooks.filter((l) => !only || l.id.includes(only));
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
    await restore();
  }

  const report = { measuredAt: new Date().toISOString(), wled: snap.info.ver, leds: snap.info.ledCount, bri: BRI, spacing: layout.spacing ?? null, looks: rows };
  writeFileSync(join(outDir, 'look-brightness.json'), JSON.stringify(report, null, 1));
  const table = [...rows].sort((a, b) => showing(a) - showing(b)).map((r) => `| ${r.name} | ${r.effects.join(', ')} | ${Math.round(showing(r) * 100)}% |`);
  writeFileSync(join(outDir, 'look-brightness.md'), `# Look brightness\n\nShare of each look's own colors that's lit on average (WLED ${snap.info.ver}, ${snap.info.ledCount} lights).\n\n| Look | Effect | Lit |\n|---|---|---|\n${table.join('\n')}\n`);
  console.log(`Wrote look-brightness.json and look-brightness.md in ${outDir}. Send look-brightness.json back.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
