// A pretend WLED 16 controller for development and end-to-end tests.
// Serves the built page like WLED does (gzipped), the JSON API, presets and
// a file system with /upload. Usage: node scripts/mock-wled.mjs [port]
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';

/** `opts.leds` / `opts.name` / `opts.outputs` ([[start, len]…]) make a second, different controller. */
export function startMockWled(port = 8099, opts = {}) {
  const leds = () => opts.leds ?? +(process.env.LEDS ?? 200);
  const effects = JSON.parse(readFileSync(new URL('../e2e/wled16-effects.json', import.meta.url)));
  const palettes = JSON.parse(readFileSync(new URL('../e2e/wled16-palettes.json', import.meta.url)));
  const fxdata = JSON.parse(readFileSync(new URL('../e2e/wled16-fxdata.json', import.meta.url)));
  const files = {}; // controller file system
  const log = []; // every POST, for tests
  let state = { on: true, bri: 128, seg: [{ id: 0, start: 0, stop: leds(), grp: 1, spc: 0, on: true, col: [[255, 160, 80]], fx: 0, pal: 0 }] };
  const outputs = opts.outputs ?? [[0, leds()]];
  let cfg = { hw: { led: { total: leds(), rgbwm: 3, fps: 42, ins: outputs.map(([start, len]) => ({ start, len, type: 22 })) } }, light: { gc: { bri: 1, col: 2.2, val: 2.2 } }, timers: { ins: [{ en: 1, hour: 7, min: 0, macro: 3 }] } };
  const presets = { 0: {}, 3: { n: 'Morning' } };

  const send = (res, code, body, type = 'application/json', extra = {}) => {
    res.writeHead(code, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*', ...extra });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const path = url.pathname;
    // Browsers ask first before a page on another controller may POST JSON.
    if (req.method === 'OPTIONS') return send(res, 200, '', 'text/plain', { 'Access-Control-Allow-Methods': '*', 'Access-Control-Allow-Headers': '*' });
    if (req.method === 'POST' && path !== '/upload') log.push({ path, body: JSON.parse(raw.toString() || '{}') });

    if (path === '/eaveglow.htm') {
      const gz = new URL('../dist/eaveglow.htm.gz', import.meta.url);
      if (!existsSync(gz)) return send(res, 404, 'build first', 'text/plain');
      return send(res, 200, readFileSync(gz), 'text/html', { 'Content-Encoding': 'gzip' });
    }
    if (path === '/eaveglow-icon.png') return send(res, 200, readFileSync(new URL('../public/eaveglow-icon.png', import.meta.url)), 'image/png');
    if (path === '/json') return send(res, 200, { state, info: { name: opts.name ?? 'Roofline', ver: '16.0.1', arch: 'esp32', leds: { count: leds(), maxseg: 32 } }, effects, palettes });
    if (path === '/json/info') return send(res, 200, { ver: '16.0.1', arch: 'esp32', leds: { count: leds(), maxseg: 32, maxpwr: 0 } });
    // Live colors like WLED's /json/live (every n-th light, master brightness
    // applied). Effects other than solid ones light every other light, so
    // they measure dimmer.
    if (path === '/json/live') {
      const n = Math.floor((leds() - 1) / 256) + 1;
      const out = [];
      for (let i = 0; i < leds(); i += n) {
        const s = state.on ? [...state.seg].reverse().find((x) => x.on !== false && i >= x.start && i < x.stop) : undefined;
        let c = [0, 0, 0];
        if (s) {
          const lit = (i - s.start) % ((s.grp ?? 1) + (s.spc ?? 0)) < (s.grp ?? 1);
          const steady = /^(Solid|Palette)/.test(effects[s.fx] ?? '');
          if (lit && (steady || (i + Math.floor(Date.now() / 100)) % 2)) c = (s.col?.[0] ?? [255, 255, 255]).map((v) => Math.round((v * (s.bri ?? 255) * state.bri) / 65025));
        }
        out.push(c.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase());
      }
      return send(res, 200, { leds: out, n });
    }
    if (path === '/json/state') {
      if (req.method === 'POST') {
        const b = log.at(-1).body;
        if ('on' in b) state.on = b.on;
        if ('bri' in b) state.bri = b.bri;
        if (b.seg) state.seg = b.seg.filter((s) => s.stop !== 0);
        if (b.psave) presets[b.psave] = { n: b.n, on: b.on, ...(b.seg ? { seg: b.seg } : {}) };
        if (b.pdel) delete presets[b.pdel];
        if ('ledmap' in b) state.ledmapLoads = (state.ledmapLoads ?? 0) + 1;
        if (b.nl) state.nl = b.nl.on ? { on: true, dur: b.nl.dur, rem: b.nl.dur * 60 } : { on: false, rem: -1 };
      }
      return send(res, 200, state);
    }
    if (path === '/json/cfg') {
      if (req.method === 'POST') {
        cfg = { ...cfg, ...log.at(-1).body };
        return send(res, 200, { success: true });
      }
      return send(res, 200, cfg);
    }
    if (path === '/json/fxdata') return send(res, 200, fxdata);
    if (path === '/json/nodes') return send(res, 200, { nodes: [] });
    if (path === '/presets.json') return send(res, 200, presets);
    if (path === '/upload' && req.method === 'POST') {
      const form = await new Request('http://x/upload', { method: 'POST', headers: req.headers, body: raw }).formData();
      const file = form.get('data');
      const name = file.name.startsWith('/') ? file.name : '/' + file.name;
      if (name === '/presets.json') {
        for (const k of Object.keys(presets)) delete presets[k];
        Object.assign(presets, JSON.parse(await file.text()));
      } else files[name] = await file.text();
      log.push({ path: '/upload', name: file.name });
      return send(res, 200, 'File Uploaded!', 'text/plain');
    }
    if (files[path] !== undefined) return send(res, 200, files[path]);
    send(res, 404, 'Not found', 'text/plain');
  });
  server.listen(port);
  return { server, files, log, get state() { return state; }, get cfg() { return cfg; }, presets, url: `http://localhost:${port}` };
}

if (process.argv[1] && process.argv[1].endsWith('mock-wled.mjs')) {
  const m = startMockWled(+(process.argv[2] ?? 8099));
  console.log(`Mock WLED on ${m.url}/eaveglow.htm`);
}
