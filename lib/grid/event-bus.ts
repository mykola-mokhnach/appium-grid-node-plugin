import {util} from 'appium/support.js';
import {Publisher, Subscriber} from 'zeromq';

import {log} from '../common/logger.js';

/** Callback invoked with the parsed JSON payload of a received event. */
export type EventHandler = (data: unknown) => void;

/**
 * Grid 4 event bus client (ZeroMQ pub/sub, node side).
 * Wire format: 4 frames - event name, JSON-encoded secret, event UUID, JSON data.
 */
export class GridEventBus {
  private readonly pub = new Publisher();
  private readonly sub = new Subscriber();
  private readonly handlers = new Map<string, EventHandler[]>();
  private readonly seen = new Set<string>();
  private closed = false;

  /**
   * @param hubHost - Host of the Grid hub
   * @param publishPort - Hub publish port (the node subscribes to it)
   * @param subscribePort - Hub subscribe port (the node publishes to it)
   * @param secret - Registration secret; events with another secret are dropped
   */
  constructor(
    private readonly hubHost: string,
    private readonly publishPort: number,
    private readonly subscribePort: number,
    private readonly secret: string,
  ) {}

  /** Registers a handler for an event; call before {@link start}. */
  on(eventName: string, handler: EventHandler): void {
    this.handlers.set(eventName, [...(this.handlers.get(eventName) ?? []), handler]);
  }

  /** Connects both sockets and begins dispatching received events. */
  start(): void {
    // The hub publishes on `publishPort` (we subscribe) and listens on `subscribePort` (we publish)
    this.sub.connect(`tcp://${this.hubHost}:${this.publishPort}`);
    this.sub.subscribe();
    this.pub.connect(`tcp://${this.hubHost}:${this.subscribePort}`);
    void this.pump();
  }

  /** Publishes an event to the hub. */
  async fire(eventName: string, data: unknown): Promise<void> {
    await this.pub.send([eventName, JSON.stringify(this.secret), util.uuidV4(), JSON.stringify(data)]);
  }

  /** Closes both sockets and stops event dispatching. */
  async close(): Promise<void> {
    this.closed = true;
    this.pub.close();
    this.sub.close();
  }

  private async pump(): Promise<void> {
    try {
      for await (const frames of this.sub) {
        try {
          this.dispatch(frames);
        } catch (e) {
          // A bad message must not end the subscription
          log.warn(`Dropping a malformed event: ${(e as Error).message}`);
        }
      }
    } catch (e) {
      if (!this.closed) {
        log.error(`Event bus subscription stopped: ${(e as Error).message}`);
      }
    }
  }

  private dispatch(frames: Buffer[]): void {
    if (frames.length !== 4) {
      throw new Error(`expected 4 frames, got ${frames.length}`);
    }
    const [name, secret, id, data] = frames;
    const eventName = name.toString();
    const handlers = this.handlers.get(eventName);
    const eventId = id.toString();
    if (!handlers || this.seen.has(eventId)) {
      return;
    }
    if (this.secret !== parseSecret(secret.toString())) {
      log.debug(`Rejecting '${eventName}' event with a mismatching secret`);
      return;
    }
    this.seen.add(eventId);
    if (this.seen.size > 128) {
      this.seen.delete(this.seen.values().next().value as string);
    }
    const payload = JSON.parse(data.toString());
    for (const handler of handlers) {
      try {
        handler(payload);
      } catch (e) {
        log.warn(`Handler of '${eventName}' failed: ${(e as Error).message}`);
      }
    }
  }
}

function parseSecret(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === 'string' ? parsed : null;
  } catch {
    return null;
  }
}
