import { useEffect, useRef, useState } from 'preact/hooks';
import { useApp } from '../app';
import { builtinLooks } from '../engine/library';
import { LightSpacing, SOLID_SPACING, Zone, newId, sequential, splitZone, zonesFromSegments, spacingEquals, suggestedSpacing, validateLayout, overlapWarnings } from '../engine/model';
import { rotationPeriod } from '../engine/rotation';
import { EffectCatalog, compileLook } from '../engine/segmentCompiler';
import { backupFileName, makeBackup, readBackup } from '../engine/backup';
import { RELEASES, UpdateCheck, checkForUpdate, setUpdateChecks, updateChecksEnabled } from '../engine/updates';
import { Settings } from '../store';
import { Chip, Dialog, Header, NumberField, SpacingPicker, StripPreview, Toggle } from './common';

const INCHES = [1, 2, 3, 4, 6, 8, 12, 18];

export function ZonesPage() {
  const { settings, store, snapshot, toast, back, saveSchedule } = useApp();
  const saved = settings.layout;
  const ledCount = snapshot?.info.ledCount;
  const [total, setTotal] = useState(saved?.totalPixels ?? ledCount ?? 150);
  const [zones, setZones] = useState<Zone[]>(() => saved?.zones.length ? saved.zones : [{ id: newId(), name: 'Roofline', start: 0, length: saved?.totalPixels ?? ledCount ?? 150 }]);
  const [spacing, setSpacing] = useState<LightSpacing>(saved?.spacing ?? SOLID_SPACING);
  const [rotate, setRotate] = useState(!!saved?.rotateSpacing);
  const [inches, setInches] = useState<number | undefined>(saved?.inchesBetweenLights);
  const touched = useRef(!!saved);

  // Opened before the controller answered: use its real LED count once known.
  useEffect(() => {
    if (!touched.current && ledCount) {
      touched.current = true;
      changeTotal(ledCount);
    }
  }, [ledCount]);

  /** Changes the light count; parts that filled the whole house keep doing
   * so (the last part grows or shrinks). */
  function changeTotal(n: number) {
    touched.current = true;
    setZones((zs) => {
      const sum = zs.reduce((a, z) => a + z.length, 0);
      if (sum !== total || zs.length === 0) return zs;
      const last = zs[zs.length - 1];
      return [...zs.slice(0, -1), { ...last, length: Math.max(1, last.length + n - total) }];
    });
    setTotal(n);
  }

  const [manual, setManual] = useState(!!saved?.manualStarts);
  const placed = manual ? zones : sequential(zones);
  const layout = {
    totalPixels: total,
    zones: placed,
    spacing,
    inchesBetweenLights: inches,
    ...(manual ? { manualStarts: true } : {}),
    ...(rotate && spacing.skip > 0 ? { rotateSpacing: true } : {}),
  };
  const [fromWled, setFromWled] = useState<Zone[]>();
  const wledParts = snapshot ? zonesFromSegments(snapshot.state.seg, total) : [];
  const useWledParts = () => {
    if (!fromWled) return;
    setZones(fromWled);
    setManual(true); // keep WLED's positions (gaps stay off)
    setFromWled(undefined);
    toast(`${fromWled.length} parts from WLED. Tap Save to keep them.`);
  };
  const setManualStarts = (on: boolean) => {
    // Start from where the parts are now, so nothing jumps.
    if (on) setZones(sequential(zones));
    setManual(on);
  };
  const split = (i: number, text: string) => {
    const after = text.split(/[^0-9]+/).filter(Boolean).map(Number);
    const pieces = splitZone(placed[i], after);
    if (pieces.length < 2) return toast(`Enter light numbers between 1 and ${placed[i].length - 1}, e.g. 40, 85.`);
    setZones([...zones.slice(0, i), ...pieces, ...zones.slice(i + 1)]);
    toast(`Split into ${pieces.length} parts.`);
  };
  const preview = compileLook(layout, builtinLooks.find((l) => l.id === 'builtin.christmas_classic')!, new EffectCatalog(['Solid'], []), 64);
  const assigned = zones.reduce((n, z) => n + z.length, 0);
  // With hand-set starts, lights skipped between parts count as not in a part.
  const covered = manual ? new Set(placed.flatMap((z) => Array.from({ length: z.length }, (_, k) => z.start + k)).filter((p) => p < total)).size : assigned;
  const unassigned = manual ? total - covered : total - assigned;

  const updateZone = (i: number, patch: Partial<Zone>) => setZones(zones.map((z, k) => (k === i ? { ...z, ...patch } : z)));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= zones.length) return;
    const next = [...zones];
    [next[i], next[j]] = [next[j], next[i]];
    setZones(next);
  };
  const pickInches = (v: number) => {
    const wasSuggested = inches === undefined || spacingEquals(spacing, suggestedSpacing(inches));
    setInches(v);
    if (wasSuggested) setSpacing(suggestedSpacing(v));
  };

  const save = async () => {
    const problems = validateLayout(layout);
    if (problems.length) return toast(problems[0]);
    const warns = overlapWarnings(layout);
    if (warns.length) toast(warns.map((w) => '⚠️ ' + w).join(' '));
    const timersChange = rotationPeriod(layout) !== rotationPeriod(saved);
    store.update('layout', layout);
    if (timersChange) {
      // The daily shift lives in WLED's timers: write them now.
      try {
        const r = await saveSchedule(settings.schedule, settings.autopilot, false);
        if (r.errors.length) return toast(`House saved, but: ${r.errors.join(' ')}`);
      } catch (e) {
        return toast(`House saved, but the lights couldn't be updated: ${e instanceof Error ? e.message : e}`);
      }
    }
    toast('🏠 House saved');
    back();
  };

  return (
    <main>
      <Header title="House zones" back />
      <label class="field">
        How many lights are on your house?
        <NumberField value={total} min={1} onChange={changeTotal} ariaLabel="Number of lights" />
        {ledCount !== undefined && (
          <small>
            Your controller reports {ledCount}
            {ledCount !== total && (
              <>
                {' · '}
                <button class="link" onClick={() => changeTotal(ledCount)}>Use {ledCount}</button>
              </>
            )}
          </small>
        )}
      </label>

      <h3>Parts of the house, in wiring order</h3>
      {wledParts.some((z) => !/^Part \d+$/.test(z.name)) && (
        <button class="link" onClick={() => setFromWled(wledParts)}>↻ Use the segments named in WLED as parts</button>
      )}
      <Dialog open={!!fromWled} onClose={() => setFromWled(undefined)}>
        <h2>Use WLED's segments?</h2>
        <p>
          This replaces your {zones.length} part{zones.length === 1 ? '' : 's'} with {fromWled?.length} from WLED:{' '}
          {fromWled?.map((z) => z.name).join(', ')}. Nothing is saved until you tap Save.
        </p>
        <div class="buttons">
          <button class="primary" onClick={useWledParts}>Use them</button>
          <button onClick={() => setFromWled(undefined)}>Cancel</button>
        </div>
      </Dialog>
      <Toggle
        label="Set where each part starts"
        hint="For wiring that skips lights or runs out of order. Off: parts follow one another."
        checked={manual}
        onChange={setManualStarts}
      />
      <StripPreview layout={layout} segments={preview.segments} previews={preview.previewColors} />
      {unassigned !== 0 && (
        <p class="hint">
          {unassigned > 0 ? `${unassigned} lights aren't in a part yet (they'll stay off).` : `Parts use ${-unassigned} more lights than the house has.`}
        </p>
      )}
      {zones.map((z, i) => (
        <section class="card zone" key={z.id}>
          <div class="row">
            <input class="name-input" value={z.name} onInput={(e) => updateZone(i, { name: e.currentTarget.value })} />
            <button class="icon" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
            <button class="icon" title="Move down" disabled={i === zones.length - 1} onClick={() => move(i, 1)}>↓</button>
            <button class="icon" title="Remove" disabled={zones.length === 1} onClick={() => setZones(zones.filter((_, k) => k !== i))}>🗑</button>
          </div>
          <div class="row">
            <button class="round" onClick={() => updateZone(i, { length: Math.max(1, z.length - 1) })}>−</button>
            <NumberField class="center" value={z.length} min={1} onChange={(length) => updateZone(i, { length })} ariaLabel={`${z.name} lights`} />
            <button class="round" onClick={() => updateZone(i, { length: z.length + 1 })}>+</button>
            <span>lights</span>
          </div>
          {manual && (
            <div class="row">
              <span>Starts at light</span>
              <NumberField class="center" value={z.start + 1} min={1} onChange={(n) => updateZone(i, { start: n - 1 })} ariaLabel={`${z.name} first light`} />
            </div>
          )}
          <label class="check">
            <input type="checkbox" checked={!!z.reversed} onChange={(e) => updateZone(i, { reversed: e.currentTarget.checked })} /> Runs backwards
          </label>
          <SplitPart name={z.name} length={z.length} onSplit={(text) => split(i, text)} />
        </section>
      ))}
      <button onClick={() => setZones([...zones, { id: newId(), name: `Part ${zones.length + 1}`, start: 0, length: unassigned > 0 ? unassigned : 10 }])}>
        ＋ Add a part
      </button>

      <h3>How far apart are the lights on the strip?</h3>
      <div class="chips">
        {INCHES.map((v) => (
          <Chip key={v} selected={inches === v} onClick={() => pickInches(v)}>{v}"</Chip>
        ))}
      </div>

      <h3>Space out the lights</h3>
      <p class="hint">Turn off lights in between so it looks like separate bulbs from the street. Every look uses this unless you change it for that look.</p>
      <SpacingPicker value={spacing} onChange={setSpacing} inches={inches} />
      {spacing.skip > 0 && (
        <Toggle
          label="Move the lit lights over each day"
          hint={`So every light takes its turn: each day the pattern moves over by one (WLED does it at noon, no phone needed).${spacing.lit + spacing.skip > 7 ? ' With more than 7 lights in the pattern, 7 of them take turns.' : ''}`}
          checked={rotate}
          onChange={setRotate}
        />
      )}

      <div class="buttons">
        <button class="primary" onClick={save}>Save</button>
      </div>

      <FadeCard />
      <PropsLink />
      <BackupCard />
      <AboutCard />
    </main>
  );
}

/** How long looks take to fade into each other (WLED transition). */
function FadeCard() {
  const { settings, store } = useApp();
  const tenths = settings.transition ?? 7;
  return (
    <section class="card">
      <b>✨ Fade between looks</b>
      <div class="row">
        <input
          type="range"
          min={0}
          max={30}
          aria-label="Fade between looks"
          value={tenths}
          onInput={(e) => store.update('transition', +e.currentTarget.value)}
        />
        <span class="pct">{tenths === 0 ? 'Instant' : `${(tenths / 10).toFixed(1)} s`}</span>
      </div>
      <small class="hint">Used the next time a look is turned on, by hand or by the schedule.</small>
    </section>
  );
}

/** Split a part after some of its lights, e.g. to give a peak its own look. */
function SplitPart(props: { name: string; length: number; onSplit: (text: string) => void }) {
  const [text, setText] = useState('');
  return (
    <details class="split">
      <summary>Split this part</summary>
      <div class="row">
        <input
          inputMode="numeric"
          aria-label={`Split ${props.name} after lights`}
          placeholder={`After light, e.g. ${Math.max(1, Math.floor(props.length / 2))}`}
          value={text}
          onInput={(e) => setText(e.currentTarget.value)}
        />
        <button disabled={!text.trim()} onClick={() => (props.onSplit(text), setText(''))}>Split</button>
      </div>
      <small class="hint">Several numbers make several parts: "40, 41" turns light 41 into its own 1-light part.</small>
    </details>
  );
}

function PropsLink() {
  const { settings, go } = useApp();
  const n = settings.props?.length ?? 0;
  return (
    <button class="banner action" onClick={() => go('/props')}>
      🍭 Props &amp; other controllers
      <small> · {n ? `${n} prop${n === 1 ? '' : 's'} set up` : 'candy canes, path lights on another WLED'} →</small>
    </button>
  );
}

/** Download everything set up in Eaveglow to this device, or put it back. */
function BackupCard() {
  const { store, settings, toast, saveSchedule, back } = useApp();
  const file = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ settings: Settings; savedAt?: string; summary: string }>();
  const [busy, setBusy] = useState(false);

  const download = async () => {
    await store.flush().catch(() => undefined);
    const blob = new Blob([JSON.stringify(makeBackup(store.settings), null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = backupFileName();
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  const pick = async (f: File | undefined) => {
    if (!f) return;
    try {
      setPending(readBackup(await f.text()));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      if (file.current) file.current.value = '';
    }
  };

  const restore = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      // Palette file slots belong to this controller; keep its own.
      const next = { ...pending.settings, customPalettes: settings.customPalettes };
      await store.replace(next);
      if (next.schedule?.enabled) {
        const r = await saveSchedule(next.schedule, next.autopilot);
        if (r.errors.length) toast(`Backup restored, but the schedule couldn't be saved: ${r.errors.join(' ')}`);
        else toast('Backup restored, and your schedule is back on your lights.');
      } else toast('Backup restored.');
      setPending(undefined);
      back();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class="card backup">
      <b>💾 Backup</b>
      <p class="hint">Your looks, house parts, schedule and autopilot live on the controller. WLED's own backup doesn't include them, so keep a copy before updating WLED or swapping hardware.</p>
      <div class="row">
        <button onClick={download}>⬇️ Download backup</button>
        <button onClick={() => file.current?.click()}>Restore from backup…</button>
      </div>
      <input ref={file} type="file" accept=".json,application/json" hidden aria-label="Backup file" onChange={(e) => pick(e.currentTarget.files?.[0])} />
      <Dialog open={!!pending} onClose={() => !busy && setPending(undefined)}>
        <h2>Restore this backup?</h2>
        <p>
          {pending?.savedAt ? `From ${new Date(pending.savedAt).toLocaleDateString()}: ` : ''}
          {pending?.summary}
        </p>
        <p class="hint">This replaces everything set up in Eaveglow on these lights, for every phone in the house.</p>
        <div class="buttons">
          <button class="primary" disabled={busy} onClick={restore}>{busy ? 'Restoring…' : 'Restore'}</button>
          <button disabled={busy} onClick={() => setPending(undefined)}>Cancel</button>
        </div>
      </Dialog>
    </section>
  );
}

/** Version, and the optional once-a-day update check (off by default). */
function AboutCard() {
  const [enabled, setEnabled] = useState(updateChecksEnabled);
  const [result, setResult] = useState<UpdateCheck | 'checking'>();
  const check = async () => {
    setResult('checking');
    setResult(await checkForUpdate(__APP_VERSION__, true));
  };
  return (
    <section class="card">
      <b>Eaveglow {__APP_VERSION__}</b>
      <Toggle
        label="Check online for updates"
        hint="Off by default. When on, this phone asks GitHub once a day if there's a newer version. Nothing else leaves your network."
        checked={enabled}
        onChange={(on) => {
          setUpdateChecks(on);
          setEnabled(on);
          if (on) void check();
          else setResult(undefined);
        }}
      />
      {enabled && (
        <p class="hint">
          {result === 'checking' ? (
            'Checking…'
          ) : result?.status === 'available' ? (
            <>Version {result.update.version} is available. <a href={result.update.url} target="_blank" rel="noopener">See what's new and download</a></>
          ) : result?.status === 'current' ? (
            <>You're up to date. <button class="link" onClick={check}>Check again</button></>
          ) : result?.status === 'failed' ? (
            <>Couldn't reach GitHub (is this phone online?). <button class="link" onClick={check}>Try again</button></>
          ) : (
            <button class="link" onClick={check}>Check now</button>
          )}
        </p>
      )}
      <p class="hint">
        <a href={RELEASES} target="_blank" rel="noopener">All releases on GitHub</a>
      </p>
    </section>
  );
}
