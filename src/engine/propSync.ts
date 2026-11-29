// Drives the other WLED controllers (props) alongside the main one. Each
// controller gets segments worked out for its own pixels, so spacing and
// layouts never have to match (unlike WLED Sync).
import { Look, WledSnapshot, WledState } from './model';
import { Controller, LEDMAP_NAME, Prop, buildLedmap, compileController, isIdentity, ledmapFile } from './props';
import { EffectCatalog, toStateJson } from './segmentCompiler';
import { WledClient } from './wledClient';

export const LEDMAP = '/ledmap.json';
export const LEDMAP_BACKUP = '/ledmap-backup.json';

export interface PropSetup {
  controllers: Controller[];
  props: Prop[];
  /** Fade between looks, tenths of a second. */
  transition?: number;
}

export type Outcome = { controller: Controller; error?: string };

export class PropSync {
  private clients = new Map<string, WledClient>();
  /** Pixel maps known to be on each controller this session. */
  private synced = new Map<string, string>();

  constructor(
    private setup: () => PropSetup,
    private makeClient: (host: string) => WledClient = (host) => new WledClient(`http://${host}`, undefined, 5000),
  ) {}

  clientFor(c: Controller): WledClient {
    const key = c.host;
    let client = this.clients.get(key);
    if (!client) this.clients.set(key, (client = this.makeClient(c.host)));
    return client;
  }

  /** Controllers that have props (the main one isn't listed here). */
  active(): { controller: Controller; props: Prop[] }[] {
    const { controllers, props } = this.setup();
    return controllers.map((controller) => ({ controller, props: props.filter((p) => p.controllerId === controller.id) })).filter((x) => x.props.length);
  }

  /**
   * The state that shows `look` on a controller's props. Uploads the pixel
   * map first when the canes changed. A ledmap.json that isn't Eaveglow's is
   * only replaced with `replaceForeignMap` (a copy is kept).
   */
  async stateFor(c: Controller, props: Prop[], look: Look, snap?: WledSnapshot, replaceForeignMap = false) {
    const client = this.clientFor(c);
    snap ??= await client.fetchSnapshot();
    await this.ensureLedmap(c, props, snap.info.ledCount, replaceForeignMap);
    const catalog = new EffectCatalog(snap.effects, snap.palettes, {}, await client.fetchFxData());
    const compiled = compileController(props, look, catalog, snap.info.ledCount, snap.info.maxSegments);
    return toStateJson({ ...compiled, previewColors: [] }, Math.max(snap.state.seg.length, snap.info.maxSegments), this.setup().transition ?? 7);
  }

  async ensureLedmap(c: Controller, props: Prop[], totalPixels: number, replaceForeign = false) {
    const ledmap = buildLedmap(totalPixels, props);
    const file = ledmapFile(ledmap);
    if (this.synced.get(c.id) === file) return;
    const client = this.clientFor(c);
    const current = await client.readFile(LEDMAP).catch(() => null);
    const ours = !current || current.n === LEDMAP_NAME;
    if (current && JSON.stringify(current.map) === JSON.stringify(ledmap.map)) {
      this.synced.set(c.id, file);
      return;
    }
    if (!current && isIdentity(ledmap)) {
      this.synced.set(c.id, file);
      return;
    }
    if (!ours) {
      if (!replaceForeign) throw new ForeignLedmapError(c);
      await client.uploadFile(LEDMAP_BACKUP, JSON.stringify(current));
    }
    await client.uploadFile(LEDMAP, file);
    await client.setState({ ledmap: 0 });
    this.synced.set(c.id, file);
  }

  /** Does `fn` on every prop controller at once; one failing doesn't stop the others. */
  async each(fn: (c: Controller, client: WledClient, props: Prop[]) => Promise<unknown>): Promise<Outcome[]> {
    return Promise.all(
      this.active().map(async ({ controller, props }) => {
        try {
          await fn(controller, this.clientFor(controller), props);
          return { controller };
        } catch (e) {
          return { controller, error: e instanceof Error ? e.message : String(e) };
        }
      }),
    );
  }

  applyLook = (look: Look) => this.each(async (c, client, props) => client.setState(await this.stateFor(c, props, look)));

  setState = (state: object) => this.each((_, client) => client.setState(state));

  /** Each prop controller's current state (for "Test on lights"). */
  async saveStates(): Promise<Map<string, WledState>> {
    const saved = new Map<string, WledState>();
    await this.each(async (c, client) => saved.set(c.id, await client.fetchState()));
    return saved;
  }

  /** Puts each prop controller back the way `saveStates` found it. */
  restoreStates = (saved: Map<string, WledState>) =>
    this.each(async (c, client) => {
      const before = saved.get(c.id);
      if (before) await client.setState(restoreState(before, (await client.fetchState()).seg.length));
    });
}

/** The state that puts a controller back as it was: its old segments, and
 * any segments added since deleted. */
export function restoreState(before: WledState, segmentsNow: number) {
  const seg: object[] = before.seg.map((s) => ({ ...s }));
  for (let id = before.seg.length; id < segmentsNow; id++) seg.push({ id, stop: 0 });
  return { on: before.on, bri: before.bri, transition: 0, seg };
}

export class ForeignLedmapError extends Error {
  constructor(readonly controller: Controller) {
    super(`${controller.name} already has a custom LED map (ledmap.json). Open Props to replace it.`);
  }
}

/** "Props (10.0.70.12): couldn't reach…" for each controller that failed. */
export const describeFailures = (outcomes: Outcome[]) =>
  outcomes.filter((o) => o.error).map((o) => `${o.controller.name} (${o.controller.host}): ${o.error}`);
