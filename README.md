# Eaveglow

*Beautiful roofline lighting, made easy. Works with WLED.*

Eaveglow's looks, zones, light spacing and schedules, as one small web page (about 40 KB) that lives
**on the ESP32 running WLED**. There's nothing to install on phones, no app store, and nothing expires.
Everyone on your Wi-Fi opens the same page and shares the same settings.

<p>
  <img src="docs/screenshots/home.png" width="240" alt="Home: looks, power, brightness and autopilot">
  <img src="docs/screenshots/editor.png" width="240" alt="Look editor with a different look on the garage">
  <img src="docs/screenshots/autopilot.png" width="240" alt="Seasonal autopilot settings">
</p>

<details>
<summary>More screenshots</summary>
<p>
  <img src="docs/screenshots/holidays.png" width="240" alt="Holiday looks, soonest first">
  <img src="docs/screenshots/zones.png" width="240" alt="House zones">
  <img src="docs/screenshots/schedule.png" width="240" alt="Schedule with sunset on time">
  <img src="docs/screenshots/home-light.png" width="240" alt="Home in light mode">
</p>
</details>

## Install on your controller (one time)

You need the two files `eaveglow.htm.gz` and `eaveglow-icon.png`. Download them from the
[latest release](https://github.com/DakotaRidgeTechnology/Eaveglow-Web/releases/latest), or build them yourself
with `npm run build`, which puts them in `dist/`.

**Option A: from a computer, with one command**

```sh
npm install
npm run build
npm run install-to -- 192.168.1.50      # your controller's IP or wled-xxxx.local
```

**Option B: by hand, in WLED's file manager**

1. Open `http://<your-controller>/edit` in a browser (WLED → Config → Security & Updates →
   "Manage file system" on some versions).
2. Upload `eaveglow.htm.gz` and `eaveglow-icon.png`.

If the controller's settings are locked with a PIN, unlock them first (WLED → Config → Security & Updates).

## Use it

1. On any phone, tablet or computer on the same Wi-Fi, open **`http://<your-controller>/eaveglow.htm`**.
2. On iPhone, tap **Share → Add to Home Screen**. You get an Eaveglow icon that opens full-screen like an app.
3. Settings (house zones, spacing, custom looks, schedule) are saved **on the controller** in `/eaveglow.json`,
   so every device sees the same thing. WLED's own UI is still at `http://<your-controller>/`.

To update, rebuild and upload `eaveglow.htm.gz` again. Your settings are kept. If the list at `/edit` also has an `eaveglow.htm` (without `.gz`), delete it: WLED shows that file instead, so it would keep the old version. `npm run install-to` does this for you.

## Features

- **Looks:** 203 looks (Everyday, Holidays, Bulbs, Party, Sports, NFL, Nature). Holidays are grouped by holiday,
  sorted by which comes next, with a "coming up" card.
- **Make your own look:** 94 effect styles, 66 colors plus any color, and 70 color themes. 27 of the themes are
  Eaveglow's own (★) and get installed on the controller as WLED custom palettes when first used.
- **House zones and light spacing:** e.g. light every 4th LED, with a street-distance preview.
- **Schedules:** several on/off windows, sunrise/sunset with offsets. Saving replaces WLED's timers.
- **NFL and game days:** team-color looks for all 32 teams, by division. Pick your team and its look comes on
  at the normal on-time on game days (schedule read from ESPN's public data while the app is open; off by default).
- **A different look on each part of the house**, e.g. warm white on the garage while the roofline twinkles.
- **Seasonal autopilot:** looks change by date for each holiday (a new look each night if you like), plus special
  dates such as game days and birthdays, and an everyday look the rest of the year.
- **Recent looks, hidden looks, brightness buttons and a sleep timer** on Home, plus a light/dark switch per phone.
- **Share looks** as text to paste into Eaveglow on another phone or house.
- **Zone tools:** split a part after any light, set where each part starts for unusual wiring, or use the segments
  you named in WLED as parts.
- **Make a look from your parts** (🤖) and **test any look on the lights** before saving it.
- **Spread LED wear:** with light spacing, the lit lights can move over by one each day so every LED takes its turn.
- **Props on other controllers:** candy canes with diagonal stripes (from the prop's xLights model file), path
  lights and pixel-wrapped trees that follow the look, on another WLED controller. Eaveglow drives each controller itself, so layouts and
  spacing don't have to match, and writes the schedule to all of them (House zones → Props).
- **Shared settings:** settings live on the controller, so every phone sees the same setup.
- **Backup:** download everything to your phone or computer and restore it later (House zones → Backup).
  WLED's own backup doesn't include it.
- **Local only:** no cloud, account or subscription. The optional exceptions, both off by default: an update
  check that asks GitHub once a day for a newer version (House zones → About), and the game-day schedule read.

Sunrise/sunset needs a zip/postal code or coordinates, because browsers don't allow location access on plain
`http` pages, which is how the controller serves the app.

See [docs/how-it-works.md](docs/how-it-works.md) for the WLED details.

## Development

```sh
npm install
npm test                         # engine + settings tests (Vitest)
npm run build                    # dist/eaveglow.htm.gz, must stay ≤ 60 KB
node scripts/mock-wled.mjs       # pretend WLED 16 on http://localhost:8099/eaveglow.htm
WLED=192.168.1.50 npm run dev    # live dev server talking to a real controller
node e2e/e2e.mjs                 # end-to-end in headless Chromium against the mock
npm run screenshots              # README screenshots (docs/screenshots) from the mock
                                 # (set PLAYWRIGHT_PATH / CHROMIUM_PATH if Playwright isn't installed locally)
```

The look, effect-style, palette, color and holiday library lives in `src/engine/library.json`. Edit it directly; the
tests check that every look works on WLED 0.15 and 16.0.1 and that custom palettes are valid. (It was originally
exported from the Flutter app in DakotaRidgeTechnology/Eaveglow, which is no longer updated.)

### Measuring look brightness

Busy effects (twinkles, chases) light only part of the house at a time, so they look dimmer than steady
looks. Each look has a brightness level that evens this out, worked out by measuring on real lights:

```sh
npm install
npm run measure-looks -- 192.168.1.50      # your controller; about 25 minutes, the lights cycle through every look
npx vite-node scripts/apply-levels.ts -- look-brightness.json   # writes the levels into src/engine/library.json (later reports replace earlier rows)
```

The measurement reads WLED's live colors (over its WebSocket, like WLED's Peek view; needs Node 22 or newer) while each look runs and while the same look stands
still, and puts the lights back afterwards. `--only=nfl,sunrise` measures only looks whose id contains one of those. Past measurements are in `docs/measurements/`.

## License

[MIT](LICENSE) © 2026 Dakota Ridge Technology
