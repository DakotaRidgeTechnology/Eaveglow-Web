// Writes brightness levels into src/engine/library.json from reports made by
// measure-looks; a later report replaces earlier rows for the same looks:
//   npx vite-node scripts/apply-levels.ts -- full.json retuned.json
import { readFileSync, writeFileSync } from 'node:fs';
import { computeLevels, mergeReports } from '../src/engine/lookLevels';

const files = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!files.length) {
  console.error('Usage: npx vite-node scripts/apply-levels.ts -- <look-brightness.json> [more reports…]');
  process.exit(1);
}
const report = { looks: mergeReports(files.map((f) => JSON.parse(readFileSync(f, 'utf8')))) };
const libPath = new URL('../src/engine/library.json', import.meta.url);
const lib = JSON.parse(readFileSync(libPath, 'utf8'));
const { target, levels } = computeLevels(report.looks);

let changed = 0;
for (const look of lib.looks) {
  const level = levels.get(look.id);
  if (level === undefined) continue;
  if ((look.level ?? 100) !== level) changed++;
  if (level >= 100) delete look.level;
  else look.level = level;
}
// NFL looks are made from one table, so they share one level.
const nfl = report.looks.filter((m: any) => m.id.startsWith('builtin.nfl_')).map((m: any) => levels.get(m.id)!).sort((a: number, b: number) => a - b);
if (nfl.length) {
  const level = nfl[Math.floor(nfl.length / 2)];
  if (level >= 100) delete lib.nflLevel;
  else lib.nflLevel = level;
}
writeFileSync(libPath, JSON.stringify(lib) + '\n'); // the library is kept on one line

console.log(`Target: ${Math.round(target * 100)}% light output. ${changed} looks changed${nfl.length ? `, NFL looks at ${lib.nflLevel ?? 100}%` : ''}.\n`);
console.log('| Look | Output | Level | After |\n|---|---|---|---|');
for (const m of [...report.looks].sort((a, b) => b.output - a.output)) {
  const level = levels.get(m.id)!;
  console.log(`| ${m.name} | ${Math.round(m.output * 100)}% | ${level}% | ${Math.round(m.output * level)}% |`);
}
