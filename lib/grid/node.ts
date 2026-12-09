import os from 'node:os';

import {util} from 'appium/support.js';

import {log} from '../common/logger.js';
import type {AppiumClient, Availability, Caps, GridNodeConfig, SessionInfo, SlotInfo} from '../common/types.js';
import type {GridEventBus} from './event-bus.js';

const EPOCH = '1970-01-01T00:00:00Z';
const SESSION_TIMEOUT_MS = 300_000;
const REGISTER_RETRY_MS = 10_000;
const RECONCILE_PERIOD_MS = 5_000;
const NOT_CREATED = 'org.openqa.selenium.SessionNotCreatedException';

/** Response body of `POST /se/grid/node/session`: either the created session or an exception. */
export type NewSessionResult =
  | {value: {sessionResponse: {downstreamEncodedResponse: string; session: Record<string, unknown>}}}
  | {value: {exception: {error: string; message: string}}};

/** A Grid 4 node backed by the local Appium server: owns slots, registration and session bookkeeping. */
export class GridNode {
  readonly id = util.uuidV4();
  private slots: SlotInfo[];
  private registered = false;
  private quitting = new Set<string>();
  private draining = false;
  private drainCompleted = false;
  private timers: NodeJS.Timeout[] = [];

  /**
   * @param config - Resolved plugin configuration
   * @param bus - Event bus used to talk to the hub
   * @param appium - Client for the local Appium server
   * @param version - Version string reported to the Grid
   */
  constructor(
    private readonly config: GridNodeConfig,
    private readonly bus: GridEventBus,
    private readonly appium: AppiumClient,
    private readonly version = 'unknown',
  ) {
    this.slots = config.stereotypes.map((stereotype) => ({id: util.uuidV4(), stereotype, session: null}));
  }

  /** True once the hub has acknowledged this node with `node-added`. */
  get isRegistered(): boolean {
    return this.registered;
  }

  /** True while the node refuses new sessions and waits for active ones to end. */
  get isDraining(): boolean {
    return this.draining;
  }

  /** Starts the event bus and the registration/heartbeat loops */
  start(): void {
    this.bus.on('node-added', (nodeId) => {
      if (nodeId === this.id && !this.registered) {
        this.registered = true;
        log.info(`Node ${this.id} has been registered at ${this.config.hubUrl}`);
      }
    });
    this.bus.start();
    void this.announce();
    this.timers.push(setInterval(() => void this.announce(), REGISTER_RETRY_MS).unref());
    this.timers.push(setInterval(() => void this.reconcile(), RECONCILE_PERIOD_MS).unref());
    this.timers.push(setInterval(() => void this.heartbeat(), this.config.heartbeatPeriodSec * 1000).unref());
  }

  /** Stops the loops, announces removal if registered and closes the event bus. */
  async stop(): Promise<void> {
    this.timers.forEach(clearInterval);
    this.timers = [];
    if (this.registered) {
      await this.bus.fire('node-removed', await this.status()).catch(() => {});
    }
    await this.bus.close();
  }

  /** Node status in the shape of Grid's `NodeStatus` */
  async status(): Promise<Record<string, unknown>> {
    await this.reconcile();
    return this.snapshot();
  }

  /** Handles a Grid `CreateSessionRequest` by creating a session in the first free matching slot. */
  async newSession(request: {capabilities?: Caps; desiredCapabilities?: Caps}): Promise<NewSessionResult> {
    const caps = request.capabilities ?? request.desiredCapabilities ?? {};
    const slot = this.draining
      ? undefined
      : this.slots.find((s) => !s.session && !s.retired && matches(s.stereotype, caps));
    if (!slot) {
      return failure(`No free slot matches ${JSON.stringify(caps)}`);
    }
    // Reserve synchronously so concurrent requests can't take the same slot
    const pending: SessionInfo = {sessionId: '', capabilities: caps, start: new Date().toISOString()};
    slot.session = pending;
    let createdId: string | undefined;
    try {
      const {status, body} = await this.appium.createSession(caps);
      const value = JSON.parse(body)?.value;
      if (status >= 400 || !value?.sessionId) {
        slot.session = null;
        return failure(value?.message ?? `Appium responded with HTTP ${status}`);
      }
      createdId = value.sessionId;
      const responseBody = this.routeBidiThroughGrid(pending, value, body);
      Object.assign(pending, {sessionId: value.sessionId, capabilities: value.capabilities ?? caps});
      return {
        value: {
          sessionResponse: {
            downstreamEncodedResponse: Buffer.from(responseBody).toString('base64'),
            session: this.toGridSession(slot, pending),
          },
        },
      };
    } catch (e) {
      slot.session = null;
      if (createdId) {
        // Don't leave an Appium session running that the Grid never learned about
        await this.appium.deleteSession(createdId).catch(() => {});
      }
      return failure((e as Error).message);
    }
  }

  /** Returns the Grid `Session` for the id, or null if this node does not own it. */
  getSession(id: string): Record<string, unknown> | null {
    const slot = this.findSlot(id);
    return slot?.session ? this.toGridSession(slot, slot.session) : null;
  }

  /** Path of the session's BiDi endpoint on the local Appium server, if the session has one. */
  getBidiPath(id: string): string | undefined {
    return this.findSlot(id)?.session?.bidiPath;
  }

  /** Records that a quit was requested, so the session's end is reported as `QUIT_COMMAND`, not `TIMEOUT`. */
  noteQuit(id: string): void {
    if (this.findSlot(id)) {
      this.quitting.add(id);
    }
  }

  /** True if the session runs on this node. */
  isSessionOwner(id: string): boolean {
    return Boolean(this.findSlot(id));
  }

  /** Deletes the session in Appium and releases its slot; no-op for unknown ids. */
  async stopSession(id: string): Promise<void> {
    if (!this.findSlot(id)) {
      return;
    }
    this.noteQuit(id);
    await this.appium.deleteSession(id).catch((e) => log.warn(`Failed to delete session ${id}: ${e.message}`));
    await this.reconcile();
  }

  /** Stops accepting sessions; fires `node-drain-complete` once the active ones have ended. */
  async drain(): Promise<void> {
    this.draining = true;
    await this.bus.fire('node-drain-started', this.id).catch(() => {});
    await this.reconcile();
  }

  /**
   * Replaces the slots with the given stereotypes: matching slots are kept, new ones are added,
   * and removed ones are retired once idle. Announces the change to the Grid.
   */
  async setStereotypes(stereotypes: Caps[]): Promise<void> {
    const wanted = stereotypes.map((s) => JSON.stringify(s));
    const next: SlotInfo[] = [];
    for (const slot of this.slots) {
      const idx = wanted.indexOf(JSON.stringify(slot.stereotype));
      if (idx >= 0 && !slot.retired) {
        wanted.splice(idx, 1);
        next.push(slot);
      } else if (slot.session) {
        slot.retired = true;
        next.push(slot);
      }
    }
    for (const json of wanted) {
      next.push({id: util.uuidV4(), stereotype: JSON.parse(json), session: null});
    }
    this.slots = next;
    if (this.registered) {
      await this.bus.fire('node-status', this.snapshot()).catch((e) => log.warn(e.message));
    }
  }

  /** Frees slots whose sessions ended inside Appium (quit/timeout) and notifies the Grid */
  async reconcile(): Promise<void> {
    const ids = this.slots.map((s) => s.session?.sessionId).filter(Boolean) as string[];
    const live = await this.appium.filterActive(ids).catch(() => null);
    if (!live) {
      return;
    }
    for (const slot of this.slots) {
      const session = slot.session;
      if (session?.sessionId && ids.includes(session.sessionId) && !live.has(session.sessionId)) {
        slot.session = null;
        await this.bus
          .fire('session-closed', {
            sessionId: session.sessionId,
            reason: this.quitting.delete(session.sessionId) ? 'QUIT_COMMAND' : 'TIMEOUT',
            nodeId: this.id,
            nodeUri: this.config.nodeUri,
            capabilities: session.capabilities,
            startTime: session.start,
            endTime: new Date().toISOString(),
          })
          .catch(() => {});
      }
    }
    const slotCount = this.slots.length;
    this.slots = this.slots.filter((s) => !s.retired || s.session);
    if (this.slots.length !== slotCount && this.registered) {
      await this.bus.fire('node-status', this.snapshot()).catch(() => {});
    }
    if (this.draining && !this.drainCompleted && this.slots.every((s) => !s.session)) {
      // Stay in DRAINING for good: Appium keeps running, but the Grid has removed this node
      this.drainCompleted = true;
      this.timers.forEach(clearInterval);
      this.timers = [];
      await this.bus.fire('node-drain-complete', this.id).catch(() => {});
    }
  }

  /** Node status without syncing slots first */
  private snapshot(): Record<string, unknown> {
    const availability: Availability = this.draining ? 'DRAINING' : 'UP';
    return {
      nodeId: this.id,
      externalUri: this.config.nodeUri,
      maxSessions: this.slots.length,
      slots: this.slots.map((slot) => ({
        id: {hostId: this.id, id: slot.id},
        // A slot still being created has no session id yet; report it as free
        lastStarted: slot.session?.sessionId ? slot.session.start : EPOCH,
        session: slot.session?.sessionId ? this.toGridSession(slot, slot.session) : null,
        stereotype: slot.stereotype,
      })),
      availability,
      heartbeatPeriod: this.config.heartbeatPeriodSec * 1000,
      sessionTimeout: SESSION_TIMEOUT_MS,
      version: this.version,
      osInfo: {arch: os.arch(), name: os.platform(), version: os.release()},
    };
  }

  private async announce(): Promise<void> {
    if (!this.registered && !this.draining) {
      await this.bus.fire('node-status', await this.status()).catch((e) => log.warn(e.message));
    }
  }

  private async heartbeat(): Promise<void> {
    if (this.registered) {
      await this.bus.fire('node-heartbeat', await this.status()).catch((e) => log.warn(e.message));
    }
  }

  /** Points `webSocketUrl` at the Grid (the node relays it) and returns the adjusted response body. */
  private routeBidiThroughGrid(session: SessionInfo, value: any, body: string): string {
    const original = value.capabilities?.webSocketUrl;
    if (typeof original !== 'string') {
      return body;
    }
    try {
      const url = new URL(original);
      session.bidiPath = url.pathname + url.search;
    } catch {
      log.warn(`Leaving the unparsable webSocketUrl '${original}' as is`);
      return body;
    }
    const grid = this.config.gridUrl.replace(/^http/, 'ws').replace(/\/$/, '');
    value.capabilities.webSocketUrl = `${grid}/session/${value.sessionId}/se/bidi`;
    return JSON.stringify({value});
  }

  private findSlot(id: string): SlotInfo | undefined {
    return this.slots.find((s) => s.session?.sessionId === id);
  }

  private toGridSession(slot: SlotInfo, session: SessionInfo): Record<string, unknown> {
    return {
      capabilities: session.capabilities,
      sessionId: session.sessionId,
      stereotype: slot.stereotype,
      start: session.start,
      uri: this.config.nodeUri,
    };
  }
}

/** True if every stereotype capability is satisfied by the request (platformName is case-insensitive) */
export function matches(stereotype: Caps, requested: Caps): boolean {
  return Object.entries(stereotype).every(([key, expected]) => {
    const actual = requested[key];
    if (actual === undefined) {
      return true;
    }
    return key === 'platformName' && typeof actual === 'string' && typeof expected === 'string'
      ? actual.toLowerCase() === expected.toLowerCase()
      : actual === expected;
  });
}

function failure(message: string): NewSessionResult {
  return {value: {exception: {error: NOT_CREATED, message}}};
}
