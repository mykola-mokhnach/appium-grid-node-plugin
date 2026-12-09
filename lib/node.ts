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
  createSession(caps: Caps): Promise<{status: number; body: string}>;
  /** Returns the subset of the given session ids that are still active in Appium */
  filterActive(ids: string[]): Promise<Set<string>>;
  deleteSession(id: string): Promise<void>;
}

export type NewSessionResult =
  | {value: {sessionResponse: {downstreamEncodedResponse: string; session: Record<string, unknown>}}}
  | {value: {exception: {error: string; message: string}}};

export class GridNode {
  readonly id = crypto.randomUUID();
  private readonly slots: SlotInfo[];
  private registered = false;
  private draining = false;
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly config: GridNodeConfig,
    private readonly bus: GridEventBus,
    private readonly appium: AppiumClient,
    private readonly version = 'unknown',
  ) {
    this.slots = config.stereotypes.map((stereotype) => ({id: crypto.randomUUID(), stereotype, session: null}));
  }

  get isRegistered(): boolean {
    return this.registered;
  }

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
        lastStarted: slot.session?.start ?? EPOCH,
        session: slot.session && this.toGridSession(slot, slot.session),
        stereotype: slot.stereotype,
      })),
      availability,
      heartbeatPeriod: this.config.heartbeatPeriodSec * 1000,
      sessionTimeout: SESSION_TIMEOUT_MS,
      version: this.version,
      osInfo: {arch: os.arch(), name: os.platform(), version: os.release()},
    };
  }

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

  getSession(id: string): Record<string, unknown> | null {
    const slot = this.findSlot(id);
    return slot?.session ? this.toGridSession(slot, slot.session) : null;
  }

  isSessionOwner(id: string): boolean {
    return Boolean(this.findSlot(id));
  }

  async stopSession(id: string): Promise<void> {
    if (!this.findSlot(id)) {
      return;
    }
    await this.appium.deleteSession(id).catch((e) => log.warn(`Failed to delete session ${id}: ${e.message}`));
    await this.reconcile();
  }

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
      if (session?.sessionId && !live.has(session.sessionId)) {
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
    if (this.draining && this.slots.every((s) => !s.session)) {
      this.draining = false;
      this.registered = false;
      this.timers.forEach(clearInterval);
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
