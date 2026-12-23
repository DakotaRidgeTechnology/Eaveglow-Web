Eaveglow is a simple phone app for WLED that lives on the controller itself. It's one small web page you upload to the ESP32 running WLED, so there's no extra hardware, no cloud account and no app store.

<p>
  <img src="https://raw.githubusercontent.com/DakotaRidgeTechnology/Eaveglow-Web/v1.5.0/docs/screenshots/home.png" width="240">
  <img src="https://raw.githubusercontent.com/DakotaRidgeTechnology/Eaveglow-Web/v1.5.0/docs/screenshots/editor.png" width="240">
  <img src="https://raw.githubusercontent.com/DakotaRidgeTechnology/Eaveglow-Web/v1.5.0/docs/screenshots/autopilot.png" width="240">
</p>

## Install

1. Download `eaveglow.htm.gz` and `eaveglow-icon.png` below.
2. Open `http://<your-controller-ip>/edit` and upload both files. If WLED's settings are PIN-locked, unlock them first.
3. Open `http://<your-controller-ip>/eaveglow.htm` on your phone. On iPhone, use Share > Add to Home Screen.

To update later, upload the new `eaveglow.htm.gz` over the old one. Your settings are kept. If the list at `/edit` also has an `eaveglow.htm` (without `.gz`), delete it: WLED shows that file instead, so it would keep the old version.

## New in 1.6.0

- **Looks are about equally bright.** Every built-in look was measured on a real roofline, and the brightest ones (whites, chases, sparklers) are now turned down to about the brightness of a typical look, so switching looks no longer jumps from glaring to dim. You may want to raise your overall brightness a little.
- **Dim looks are fuller.** Twinkles, meteors, fire, rain and drips use their densest settings. Popcorn looks became color pops, Bouncing Balls looks became meteors, Disco became moving color bands, and several color-wave looks now use Flow.
- **Sunrise looks show right away,** instead of starting dark and taking minutes to fade in.
- **Look brightness for your own looks.** The look editor has a brightness slider.

## New in 1.5.0

- **NFL team looks.** All 32 teams in their colors, in a new NFL section with a chip for each division. Each look is named by city and colors.
- **Game day.** Pick your team on the Schedule page and its look comes on at your normal on-time on days it plays, props included. When you open the app, it reads the team's schedule from ESPN's public data and puts the next 4 game days on the lights. It's off by default, and when it's on it's the only thing that leaves your network. ESPN's data is unofficial; if it ever changes, game days already on the lights still run.
- **Fix: turning on seasonal autopilot could crash the controller.** Eaveglow saved each season look as its own preset, one after another, and WLED can crash writing that many in a row. All of them are now written in one go and checked before the schedule changes, and the lights no longer flash through every look while saving. If it happened to you, save the schedule again after updating.

## New in 1.4.0

Several of these ideas came from a contribution by @cmgj74. Thank you!

- **Move the lit lights over each day.** With light spacing (like every 4th light), the same LEDs used to do all the work. Turn this on under House zones and the pattern moves over by one each day, so every light takes its turn. WLED does it by itself at midday, no phone needed.
- **Make a look from your parts.** On "Make a look", 🤖 builds a look with matching effects and colors for each part of the house, chosen by the part's name (peaks, garage, front…). Type a word to get the same look again.
- **Test on lights before saving.** Try a look on the whole house, props included, then keep it or restore what was on before.
- **Use WLED's named segments as parts.** If you named segments in WLED, House zones can turn them into Eaveglow's parts in one tap.

## New in 1.3.1

- **Fix: looks that showed only one color.** With WLED's "Default" palette most effects draw only their first color, so looks like Rainbow Wave came out solid red, and about 25 others lost colors. Eaveglow now reads each effect's details from your controller and uses the look's own colors as the palette when needed. Rainbow Wave and Rainbow Drip use WLED's Rainbow palette, and C7 Classic is now a proper three-color bulb pattern. Your own looks get the same fix.

## New in 1.3.0

Many of these ideas came from a contribution by @cmgj74. Thank you!

- **39 new looks** (171 in all) across Nature, Party, Everyday, Bulbs, Christmas, Thanksgiving and Sports.
- **Look tiles** show a preview bar under the colors. Hide looks you never use with the small ✕ ("Show hidden" brings them back), and clear the Recent row.
- **Brightness buttons** (25 / 50 / 75 / 100 %) under the slider, and a **fade between looks** setting under House zones.
- **Share a look** as text and paste it into Eaveglow on another phone or house (📤 / 📥 in the look editor). Parts of the house are matched by name.
- **Zone tools:** split a part after any light (for example to give a peak its own look), or set where each part starts for unusual wiring.
- **Light / dark switch** on Home, saved per phone.
- **Fix:** looks that use fewer than three colors no longer pick up colors from the previous look, and glitter effects sparkle in the look's own color (thanks @craigteegarden).

## What's in it

- About 130 ready-made looks, grouped by category and holiday, plus your own custom looks
- House zones (roofline, garage, peaks...) that become WLED segments automatically, with a different look on each part if you want
- Light spacing, like one on and three off, applied across every look
- On/off schedules with several time windows a day, sunrise and sunset by zip code
- Seasonal autopilot: looks change by date for each holiday and can rotate to a different look each day, with an everyday look the rest of the year. It runs on WLED presets and timers, so no phone has to stay open.
- Custom color palettes installed on the controller when a look needs them
- Settings are stored on the controller, so everyone in the house sees the same thing

## Good to know

- Built for WLED 16. WLED 0.15 works too, with fewer timers available for schedules.
- Saving a schedule replaces any timers already set up in WLED.
- Turning on autopilot saves a preset for each look it uses. The lights flash through those looks while saving, then go back to what they were showing.
- About 40 KB gzipped.
