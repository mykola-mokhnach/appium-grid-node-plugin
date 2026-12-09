import os from 'node:os';

import type {GridEventBus} from './event-bus.js';
import {log} from './logger.js';
import type {Availability, Caps, GridNodeConfig, SessionInfo, SlotInfo} from './types.js';

const EPOCH = '1970-01-01T00:00:00Z';
const SESSION_TIMEOUT_MS = 300_000;
const REGISTER_RETRY_MS = 10_000;
const NOT_CREATED = 'org.openqa.selenium.SessionNotCreatedException';

/** Minimal view of the local Appium server the node delegates to */
export interface AppiumClient {
  /** Creates a session; returns Appium's raw HTTP status and response body */
  createSession(caps: Caps): Promise<{status: number; body: string}>;
  /** Returns the subset of the given session ids that are still active in Appium */
  filterActive(ids: string[]): Promise<Set<string>>;
  /** Deletes the session in Appium */
  deleteSession(id: string): Promise<void>;
}

/** Response body of `POST /se/grid/node/session`: either the created session or an exception. */
export type NewSessionResult =
  | {value: {sessionResponse: {downstreamEncodedResponse: string; session: Record<string, unknown>}}}
  | {value: {exception: {error: string; message: string}}};

/** A Grid 4 node backed by the local Appium server: owns slots, registration and session bookkeeping. */
export class GridNode {
  readonly id = crypto.randomUUID();
  private readonly slots: SlotInfo[];
  private registered = false;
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
    this.slots = config.stereotypes.map((stereotype) => ({id: crypto.randomUUID(), stereotype, session: null}));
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

  /** Handles a Grid `CreateSessionRequest` by creating a session in the first free matching slot. */
  async newSession(request: {capabilities?: Caps; desiredCapabilities?: Caps}): Promise<NewSessionResult> {
    const caps = request.capabilities ?? request.desiredCapabilities ?? {};
    const slot = this.draining ? undefined : this.slots.find((s) => !s.session && matches(s.stereotype, caps));
    if (!slot) {
      return failure(`No free slot matches ${JSON.stringify(caps)}`);
    }
    // Reserve synchronously so concurrent requests can't take the same slot
    const pending: SessionInfo = {sessionId: '', capabilities: caps, start: new Date().toISOString()};
    slot.session = pending;
    try {
      const {status, body} = await this.appium.createSession(caps);
      const value = JSON.parse(body)?.value;
      if (status >= 400 || !value?.sessionId) {
        slot.session = null;
        return failure(value?.message ?? `Appium responded with HTTP ${status}`);
      }
      Object.assign(pending, {sessionId: value.sessionId, capabilities: value.capabilities ?? caps});
      return {
        value: {
          sessionResponse: {
            downstreamEncodedResponse: Buffer.from(body).toString('base64'),
            session: this.toGridSession(slot, pending),
          },
        },
      };
    } catch (e) {
      slot.session = null;
      return failure((e as Error).message);
    }
  }

  /** Returns the Grid `Session` for the id, or null if this node does not own it. */
  getSession(id: string): Record<string, unknown> | null {
    const slot = this.findSlot(id);
    return slot?.session ? this.toGridSession(slot, slot.session) : null;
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
    await this.appium.deleteSession(id).catch((e) => log.warn(`Failed to delete session ${id}: ${e.message}`));
    await this.reconcile();
  }

  /** Stops accepting sessions; fires `node-drain-complete` once the active ones have ended. */
  async drain(): Promise<void> {
    this.draining = true;
    await this.bus.fire('node-drain-started', await this.status()).catch(() => {});
    await this.reconcile();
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
            reason: 'QUIT_COMMAND',
            nodeId: this.id,
            nodeUri: this.config.nodeUri,
            capabilities: session.capabilities,
            startTime: session.start,
            endTime: new Date().toISOString(),
          })
          .catch(() => {});
      }
    }
    if (this.draining && !this.drainCompleted && this.slots.every((s) => !s.session)) {
      // Stay in DRAINING for good: Appium keeps running, but the Grid has removed this node
      this.drainCompleted = true;
      this.timers.forEach(clearInterval);
      this.timers = [];
      await this.bus.fire('node-drain-complete', this.id).catch(() => {});
    }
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
