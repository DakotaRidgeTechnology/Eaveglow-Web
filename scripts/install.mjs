// Uploads Eaveglow to a WLED controller: node scripts/install.mjs 192.168.1.50
import { readFileSync } from 'node:fs';

const host = process.argv[2];
if (!host) {
  console.error('Usage: npm run install-to -- <wled-ip-or-hostname>');
  process.exit(1);
}
const base = host.startsWith('http') ? host : `http://${host}`;

async function upload(file, name, type) {
  const form = new FormData();
  form.append('data', new Blob([readFileSync(file)], { type }), name);
  const res = await fetch(`${base}/upload`, { method: 'POST', body: form });
  if (res.status === 401) throw new Error('The controller is PIN-locked. Unlock it in WLED → Config → Security & Updates.');
  if (!res.ok) throw new Error(`Upload of ${name} failed (${res.status}).`);
  console.log(`✓ ${name}`);
}

// WLED serves an uncompressed eaveglow.htm instead of eaveglow.htm.gz when
// both are on the controller, so a leftover one would keep the old version.
async function removeOldPage() {
  const list = await fetch(`${base}/edit?func=list`).then((r) => (r.ok ? r.json() : []), () => []);
  if (!list.some((f) => f.name.replace(/^\//, '') === 'eaveglow.htm')) return;
  const res = await fetch(`${base}/edit?func=delete&path=/eaveglow.htm`, { headers: { Origin: base } }).catch(() => null);
  if (res?.ok) console.log('✓ removed an old eaveglow.htm that was hiding the new version');
  else console.warn(`! An old eaveglow.htm is on the controller and hides the new version. Delete it at ${base}/edit.`);
}

try {
  await upload('dist/eaveglow.htm.gz', '/eaveglow.htm.gz', 'application/gzip');
  await upload('dist/eaveglow-icon.png', '/eaveglow-icon.png', 'image/png');
  await removeOldPage();
  console.log(`\nDone! Open ${base}/eaveglow.htm on your phone, then Share → Add to Home Screen.`);
} catch (e) {
  console.error(`✗ ${e.message}`);
  process.exit(1);
}
