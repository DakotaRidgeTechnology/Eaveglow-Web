# How Eaveglow works with WLED

Notes on the WLED behaviour Eaveglow relies on, checked against the WLED 16.0.1 and 0.15.0 source.
Source paths refer to `src/engine/` in this repo.

## Principles

1. **WLED is the driver.** The app never streams pixels. Every look becomes regular WLED state, so
   it keeps running without the phone and works with WLED's own timers, presets and UI.
2. **Users think in parts of the house, not segments.** The app owns the mapping from named zones
   to WLED segments and rebuilds the segments every time a look is applied.
3. **The core is pure TypeScript.** `compileLook` takes a layout, a look and an effect catalog and returns
   segments. It doesn't use I/O, which makes it easy to test and to reuse for on-screen previews.

## Data model

| Type | Meaning |
| --- | --- |
| `HouseLayout` | `totalPixels` + ordered `Zone`s for one controller, default `LightSpacing`, optional inches between pixels |
| `LightSpacing` | `lit` lights on, then `skip` off, which maps to WLED segment `grp`/`spc` |
| `Zone` | `name`, `start`, `length`, `reversed` |
| `Look` | Name, emoji, and an ordered list of `LookLayer`s |
| `LookLayer` | A target (all / specific zones / alternate zones), effect name candidates, palette candidates, up to 3 colors, speed, intensity, optional `LightSpacing` override |

Effects and palettes are stored by **name with fallbacks** (e.g. `['Candy Cane', 'Theater', 'Running']`),
because effect ids differ between WLED versions and builds. `EffectCatalog` resolves them against
the device's `/json` effect and palette lists at apply time.

## Segment compilation

`src/engine/segmentCompiler.ts`

1. Walk the zones in strip order. Each zone takes the **last** layer whose target matches it (painter's
   order). Pixels outside every zone, and zones that no layer covers, become "off" runs.
2. Merge adjacent runs that have the same layer and direction.
3. If there are more runs than `info.leds.maxseg`, repeatedly fold the shortest run into a neighbor
   (preferring a neighbor with the same layer), then re-merge. The user gets a warning.
4. Emit `WledSegment`s with consecutive ids. `CompiledLook.toStateJson` adds `{"id": n, "stop": 0}`
   for each segment left over from the previous look, so old segments are deleted, all in one
   `POST /json/state` with a short transition.

## Light spacing

WLED renders every effect onto a segment's *virtual* pixels. With `grp` = lit and `spc` = skip, only
every Nth physical light is used, so **every effect works with spacing**. The compiler applies
`layer.spacing ?? layout.spacing` to each lit segment ("off" segments stay 1/0). The "Bulbs" looks use
WLED's Solid Pattern effect (speed 0, intensity 0 means one light of color 1, then one of color 2), so with
`skip: 3` you get green, off, off, off, red, …

## Custom palettes (★)

Eaveglow's own color themes are WLED custom palettes: `/paletteN.json` files (`{"n": name, "palette": [pos, "RRGGBB", …]}`,
up to 18 entries) that WLED reloads as soon as one is uploaded. Palette ids count down from 200 on WLED 16 (129 slots,
10 on ESP8266) and from 255 on 0.15 (10 slots). The web app installs a palette into the lowest free slot the first
time a look uses it, never overwriting palettes it didn't create, and records slots in `/eaveglow.json`. Each
★ palette names a built-in fallback, which is used where it can't be installed (a PIN lock, no free slots,).

## Holidays

Holiday looks have `category: 'Holidays'` and a `group` (`library.json` → `holidays`: id, name, emoji and a date
rule: fixed, Easter offset, nth/last weekday, or explicit dates for lunar holidays). The web app sorts holidays by
how soon they come and shows a "coming up" card within 45 days.

## Scheduling

`scheduleCompiler.ts` → `scheduleService.ts`.

- Each enabled window becomes two WLED timers: one calls preset **"Eaveglow: Lights On"** (`{"on":true}`)
  and one calls **"Eaveglow: Lights Off"** (`{"on":false}`). The app creates those presets in the highest free
  slots (250 down) the first time. Saving a preset over the API also applies it, so the presets are saved
  in an order that leaves the lights as they were.
- **WLED 16:** `timers.ins` is a list (64 on ESP32, 16 on ESP8266). Posting it clears all existing timers.
  Sunrise = hour 255, sunset = hour 254, `min` = offset (±120). `dow` bit 0 = Monday … bit 6 = Sunday.
- **WLED 0.15:** a fixed layout of 8 clock timers, then sunrise, then sunset (both hour 255; offset ±59). The
  app always writes all 10 slots so old timers are cleared.
- A window that runs past midnight sends its "off" timer on the next day's weekday bit.
- The location (`if.ntp.lt/ln`) and time zone (`if.ntp.tz`, mapped from the phone's IANA zone to WLED's
  25 built-in zones; other zones fall back to UTC plus a fixed offset) are sent with the timers.
- **Partial `/json/cfg` updates reset some settings** to defaults when they're missing (`hw.led.rgbwm`,
  `hw.led.fps`, `light.gc.*`; see `deserializeConfig`). `preservedConfig()` copies those from the current config.
- WLED recalculates sunrise and sunset only on NTP sync, at 00:01, or when its clock jumps by 60 s or more.
  After saving, the app sets the clock 61 s back and then to the exact time, so a new location takes effect today.
- `sunTimes.ts` ports WLED's sunrise algorithm, so times shown in the app match the controller.
- Zip/postal codes are looked up with zippopotam.us (no key). Browsers block geolocation on `http` pages, so there is no "use my location".

## WLED API used

| Call | Purpose |
| --- | --- |
| `GET /json` | Info (LED count, max segments, name), state, effect and palette names |
| `GET /json/info` | Connection check during device setup |
| `POST /json/state` | Apply looks, power, brightness; save schedule presets (`psave`); set the clock (`time`) |
| `GET/POST /json/cfg` | Timers, time zone and location for schedules |
| `GET /presets.json` | Find or place the schedule's On/Off presets |
| mDNS `_wled._tcp` | Discovery |

## Seasonal autopilot

- WLED checks every timer (including sunrise/sunset) with `isTodayInDateRange(monthStart, dayStart, monthEnd, dayEnd)`
  before applying its preset (`wled00/ntp.cpp`), and ranges may wrap the year (Nov 27 – Jan 1). WLED 0.15 has
  date ranges on its 8 clock slots only.
- `seasonPeriods` (`src/engine/autopilot.ts`) splits the year into periods: each enabled season is its holiday's
  next date ± days before/after; on overlapping days the shorter season wins; gaps get the everyday look.
- Each season rotates through up to 7 looks by weekday (`rotationDays`: day d shows look d mod n, `dow` bit 0 =
  Monday). Time 1's "on" time gets one timer per look per period; other windows turn on with the plain
  "Eaveglow: Lights On" preset, keeping the day's look. Defaults use ~45 of the 64 timers (ESP32).
- Each look is saved once as an API preset `Eaveglow season: <look name>` (`seg` + `on: true`, deleting leftover
  segments up to `maxseg`). `psave` also applies the state, so the previous `on`/`bri`/`seg` is restored after.
  Season presets no longer used are deleted with `pdel`.
- Date ranges have no year, so moving holidays drift: when the app opens and today's computed dates differ from
  `autopilot.syncedDates`, it rewrites the timers (presets are only saved if missing).
- Special dates (`Autopilot.dates`, 'YYYY-MM-DD') beat seasons on shared days. One-time dates drop out once
  past; WLED can't tell years apart, so they leave the controller at the next app-open re-sync. A date inside a
  season splits it in two, which costs another set of rotation timers.

## Sleep timer

WLED's nightlight (`json.cpp`): `{nl: {on: true, dur: <minutes ≤255>, mode: 0, tbri: 0}}` switches the lights
off when `dur` runs out; the state reports `nl.rem` (seconds left, −1 when off). `{nl: {on: false}}` cancels.

## Timer backup

Before Eaveglow first replaces timers that call presets it didn't make, `applySchedule` saves
`cfg.timers.ins` to `/eaveglow-timers-backup.json` (never overwritten). "Restore the WLED timers you had before
Eaveglow" on the Schedule page posts them back with `preservedConfig`, and turns the schedule and autopilot off.

## Backup and update checks

- House zones → Backup downloads `makeBackup(settings)` (`src/engine/backup.ts`): `/eaveglow.json` without
  `customPalettes` (palette file slots belong to one controller; the installer re-adds palettes on use) or
  `autopilot.syncedDates`. Restore accepts that file or a raw `/eaveglow.json`, replaces every setting
  (`SettingsStore.replace`), and re-saves the schedule so timers and season presets are rewritten.
- The only request that leaves the network is the optional update check (`src/engine/updates.ts`): off by
  default, per device (localStorage), at most once a day, `GET api.github.com/repos/…/releases/latest` (CORS `*`).

## Overlay layers (Magic Icicles)

A layer with `overlayEvery: N` is drawn on top of the look's other layers on every Nth lit light. For each lit
run, `compileLook` adds a second segment over the same pixels, after all base segments: WLED draws segments in id
order and `blendSegment` (`FX_fcn.cpp`) writes only a segment's grouped pixels, leaving its spacing gaps to the
segments below. With house spacing `lit`/`skip`, the overlay uses `grp = lit` and
`spc = N × (lit + skip) − lit`, so it lands on every Nth *lit* light (both segments start at the same pixel).

Magic Icicles uses Fairytwinkle for the overlay: it fades each light between color 2 (unscaled) and the palette
color, so with color 2 = the dim base color (cool white at ~30%), the bright lights never drop below their neighbours. Twinklefox
would scale its background to 1/16–1/3 and dip darker.

## Props and other controllers

- Eaveglow drives other WLED controllers itself instead of WLED Sync, which copies segments by number and breaks
  when layouts or spacing differ. Each controller gets segments worked out for its own pixels
  (`compileController`, `src/engine/props.ts`; `PropSync`, `src/engine/propSync.ts`).
- The page served by the main controller can call others: `wled_server.cpp` sends `Access-Control-Allow-Origin: *`
  and answers OPTIONS preflights. Both are private addresses, so Chrome's private-network checks don't apply.
- Looks, power, brightness and the sleep timer go to every controller; one failing doesn't stop the others.
  The schedule (timers, On/Off presets, autopilot season presets) is written to each controller, so each runs on
  its own clock.
- Output layout comes from `/json/cfg` `hw.led.ins[]` (`start`, `len`).
- Trees: each tree gets its own copy of the look (`compileLook` over that tree's pixels). If that needs more
  segments than the controller allows, the trees share one copy across all of them, with a warning.
- Each prop has its own brightness (1-100 %), sent as WLED segment brightness (`bri` 0-255) on that prop's
  segments; the overall brightness still applies on top.

### Candy cane stripes: a pixel map, not per-pixel colors

- Per-pixel colors (`seg.i`) freeze a segment, but `json.cpp` unfreezes every segment when the lights turn on
  (`bri && !onBefore`), so stripes would vanish after any off/on or a plain "Lights On" timer.
- Instead Eaveglow writes `/ledmap.json` (`{"n":"Eaveglow","map":[…]}`, logical → physical) and reloads it with
  `{"ledmap":0}`. Each cane prop is reordered so all nodes of the first diagonal band come first, then the second;
  two plain Solid segments then draw the stripes and survive power cycles, presets and timers.
- In 1D, `deserializeMap` (`FX_fcn.cpp`) sizes the map to the whole strip and leaves missing entries unmapped
  (black), so the map always lists every pixel (identity outside canes). `width`/`height` keys would make it a 2D
  map, so they're never written. A ledmap.json Eaveglow didn't write is only replaced after asking, with a copy
  in `/ledmap-backup.json`.
- Node positions come from the prop maker's xLights model (`.xmodel`, `CustomModelCompressed` = `node,row,col`;
  `src/engine/xmodel.ts`). Band = `floor((row + col) / stripeWidth) % 2`.

## Colors vs. palettes (why some looks used to show one color)

`Segment::color_from_palette` (`FX_fcn.cpp`) returns the segment's color 1 when the palette is 0 ("Default") and
the effect asks for color slot 0, which most effects do. So with the Default palette, an effect shows only as many
colors as it has color slots (Colorwaves: 1, Twinkle: 2 = twinkle + background), and the rest of a look's colors
are dropped. WLED also only has 3 color slots per segment.

Eaveglow reads each effect's metadata from `/json/fxdata` (the `@…` part of WLED's `_data_FX_MODE_*` strings:
`sliders;colors;palette;flags;defaults`). When a layer has no palette, the effect uses one, and the look gives
more non-black colors than the effect's slots, `compileLook` sends WLED's "* Colors Only" palette (colors 1-3).
Looks with more than 3 colors need a real palette (Rainbow Wave uses "Rainbow"); a library test enforces this.
`e2e/wled16-fxdata.json` is generated from WLED's source for the effects in `e2e/wled16-effects.json`.

## Moving the lit lights each day

With light spacing (e.g. every 4th light), the same LEDs would do all the work. With "Move the lit lights over
each day" on, every LED takes a turn:

- WLED's segment offset (`of`) is applied to the *physical* position after grouping/spacing and wraps within the
  segment (`blendSegment` in `FX_fcn.cpp`), so `of: k` lights the next LED over. Overlay segments (Magic Icicles)
  move with their base.
- Weekday `k = weekday mod period` (Monday = 0; at most 7 positions take turns). Eaveglow saves one preset per
  shift (`Eaveglow shift: k of P`) that only sets `{seg: [{id, of: k}, …]}` for every possible segment id; WLED
  ignores ids that don't exist (no `stop`), so the presets work under any look. Midday timers (12:00, dow masks)
  call them.
- Looks applied by hand use today's shift. Presets saved for the schedule and autopilot leave `of` out, so they
  don't undo the shift when they run (`toStateJson(…, offset = null)`).
- Turning it off removes the shift presets and timers. Needs WLED 16 (0.15 has too few timer slots).
- Seam: if a segment's length isn't a multiple of the spacing, the wrap can put two lit LEDs close together at
  the segment's start on some days.

## NFL looks and game days

- 32 team-color looks (category "NFL", grouped by division, named by city and colors, not team nicknames).
  Colors come from ESPN's team data, tuned for LEDs; black stays black (off), so black-and-color teams show their
  color every other light. They're stored compactly in `library.json` (`nflTeams`) and expanded in `library.ts`.
- Game day (Schedule page, off by default): the app reads the chosen team's schedule from ESPN's public, unofficial
  JSON (`site.api.espn.com/…/nfl/teams/{abbr}/schedule`, plus `?seasontype=3` for playoffs; CORS `*`) when it's
  opened, at most every 12 hours. That is the only request that leaves the network, and only when this is on.
- The next 4 game days go to the controller (main and prop controllers): one preset with the team look
  (`Eaveglow game day: …`) and one timer per game day at Time 1's on-time, with a one-day date range. They come
  after the season timers: when several timers fire in the same minute, WLED applies the last one
  (`checkTimers` → `applyPreset` only records the preset), so the team look wins. If the app isn't opened for a
  few weeks, later games aren't written.
- The build is near its 60 KB limit (terser minification now; ~1 KB to spare).

## Look brightness levels

A look's `level` (1–100 %, default 100) becomes the WLED segment brightness (`bri`) of every segment it
makes; props multiply it with their own brightness. Looks give very different amounts of light: on a
roofline measured with 889 lights (`docs/measurements/`), Cool White and the white chases gave 85–98 % of full
output, the middle look 24 %, and sparse effects (Popcorn, Bouncing Balls, meteors) under 1 %.
`scripts/measure-looks.ts` measures each look via WLED's live view (the `/ws` WebSocket's binary `L` frames, as
WLED's Peek uses; `/json/live` is left out of standard builds), undoing gamma. `computeLevels` in
`src/engine/lookLevels.ts` turns looks brighter than the median (flashes left out) down to it, never below
35 %; flash effects stay at 100. Levels can't brighten a look, so the sparsest effects were retuned instead
(densest settings; Sunrise at speed 0, which WLED shows as a static sun instead of a minutes-long fade from
dark; dim Colorwaves looks moved to Flow).
