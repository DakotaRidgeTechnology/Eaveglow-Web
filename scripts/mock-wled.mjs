// A pretend WLED 16 controller for development and end-to-end tests.
// Serves the built page like WLED does (gzipped), the JSON API, presets and
// a file system with /upload. Usage: node scripts/mock-wled.mjs [port]
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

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

  // What the lights show, like WLED's live view. Effects other than solid
  // ones light every other light, so they measure dimmer.
  const liveColors = (masterBri = false) =>
    Array.from({ length: leds() }, (_, i) => {
      const s = state.on ? [...state.seg].reverse().find((x) => x.on !== false && i >= x.start && i < x.stop) : undefined;
      if (!s) return [0, 0, 0];
      const lit = (i - s.start) % ((s.grp ?? 1) + (s.spc ?? 0)) < (s.grp ?? 1);
      const steady = /^(Solid|Palette)/.test(effects[s.fx] ?? '');
      if (!lit || !(steady || (i + Math.floor(Date.now() / 100)) % 2)) return [0, 0, 0];
      return (s.col?.[0] ?? [255, 255, 255]).map((v) => Math.round((v * (s.bri ?? 255) * (masterBri ? state.bri : 255)) / 65025));
    });

  let liveStalled = false;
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

    // Like WLED, an uncompressed file wins over its .gz.
    if (path === '/eaveglow.htm' && files['/eaveglow.htm'] !== undefined) return send(res, 200, files['/eaveglow.htm'], 'text/html');
    if (path === '/eaveglow.htm') {
      const gz = new URL('../dist/eaveglow.htm.gz', import.meta.url);
      if (!existsSync(gz)) return send(res, 404, 'build first', 'text/plain');
      return send(res, 200, readFileSync(gz), 'text/html', { 'Content-Encoding': 'gzip' });
    }
    if (path === '/eaveglow-icon.png') return send(res, 200, readFileSync(new URL('../public/eaveglow-icon.png', import.meta.url)), 'image/png');
    if (path === '/json') return send(res, 200, { state, info: { name: opts.name ?? 'Roofline', ver: '16.0.1', arch: 'esp32', leds: { count: leds(), maxseg: 32 } }, effects, palettes });
    if (path === '/json/info') return send(res, 200, { ver: '16.0.1', arch: 'esp32', leds: { count: leds(), maxseg: 32, maxpwr: 0 } });
    // WLED's standard builds don't serve /json/live (501); live colors come over the WebSocket.
    if (path === '/json/live') {
      if (!opts.jsonLive) return send(res, 501, 'Not implemented', 'text/plain');
      return send(res, 200, { leds: liveColors(true).map((c) => c.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()), n: 1 });
    }
    if (path === '/json/state') {
      if (req.method === 'POST') {
        const b = log.at(-1).body;
        if (opts.liveStalls) liveStalled = true; // like a busy WLED: live frames stop until asked again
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
    if (path === '/edit' && url.searchParams.get('func') === 'list') return send(res, 200, Object.entries(files).map(([n, f]) => ({ name: n.slice(1), type: 'file', size: f.length })));
    if (path === '/edit' && url.searchParams.get('func') === 'delete') {
      // WLED only deletes when the request shows where it came from (Origin or Referer).
      if (!req.headers.origin && !req.headers.referer) return send(res, 403, 'CSRF blocked', 'text/plain');
      const name = '/' + (url.searchParams.get('path') ?? '').replace(/^\//, '');
      if (files[name] === undefined) return send(res, 404, 'Not found', 'text/plain');
      delete files[name];
      log.push({ path: '/edit', deleted: name });
      return send(res, 200, 'File deleted', 'text/plain');
    }
    if (files[path] !== undefined) return send(res, 200, files[path]);
    send(res, 404, 'Not found', 'text/plain');
  });
  // WLED's WebSocket (/ws): after {"lv":true}, binary frames 'L', 1, then R,G,B per light.
  server.on('upgrade', (req, socket) => {
    if (!req.url.startsWith('/ws')) return socket.destroy();
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let timer;
    socket.on('data', (d) => {
      if ((d[0] & 0x0f) === 8) return socket.end(); // close
      if (!timer && d.includes(Buffer.from('lv')) === false) {
        // client frames are masked: unmask to look for {"lv":true}
        const len = d[1] & 0x7f, off = len === 126 ? 4 : 2, mask = d.subarray(off, off + 4);
        const text = Buffer.from(d.subarray(off + 4).map((b, i) => b ^ mask[i % 4])).toString();
        if (!text.includes('"lv"')) return;
      }
      liveStalled = false;
      timer ??= setInterval(() => {
        if (liveStalled) return;
        const payload = Buffer.from([0x4c, 1, ...liveColors().flat()]);
        const head = payload.length < 126 ? Buffer.from([0x82, payload.length]) : Buffer.from([0x82, 126, payload.length >> 8, payload.length & 255]);
        socket.write(Buffer.concat([head, payload]));
      }, 40);
    });
    socket.on('close', () => clearInterval(timer));
    socket.on('error', () => clearInterval(timer));
  });
  server.listen(port);
  return { server, files, log, get state() { return state; }, get cfg() { return cfg; }, presets, url: `http://localhost:${port}` };
}

if (process.argv[1] && process.argv[1].endsWith('mock-wled.mjs')) {
  const m = startMockWled(+(process.argv[2] ?? 8099), { liveStalls: !!process.env.LIVE_STALLS });
  console.log(`Mock WLED on ${m.url}/eaveglow.htm`);
}
