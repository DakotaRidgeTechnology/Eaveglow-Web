// Writes brightness levels into src/engine/library.json from a report made by
// measure-looks:  npx vite-node scripts/apply-levels.ts -- look-brightness.json
import { readFileSync, writeFileSync } from 'node:fs';
import { computeLevels, showing } from '../src/engine/lookLevels';

const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!file) {
  console.error('Usage: npx vite-node scripts/apply-levels.ts -- <look-brightness.json>');
  process.exit(1);
}
const report = JSON.parse(readFileSync(file, 'utf8'));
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
writeFileSync(libPath, JSON.stringify(lib, null, 2) + '\n');

console.log(`Target: ${Math.round(target * 100)}% of a look's colors lit. ${changed} looks changed${nfl.length ? `, NFL looks at ${lib.nflLevel ?? 100}%` : ''}.\n`);
console.log('Look | Lit | Level');
for (const m of [...report.looks].sort((a: any, b: any) => showing(b) - showing(a))) console.log(`${m.name} | ${Math.round(showing(m) * 100)}% | ${levels.get(m.id)}%`);
