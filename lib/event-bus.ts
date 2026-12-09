import {Publisher, Subscriber} from 'zeromq';

import {log} from './logger.js';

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

  constructor(
    private readonly hubHost: string,
    private readonly publishPort: number,
    private readonly subscribePort: number,
    private readonly secret: string,
  ) {}

  on(eventName: string, handler: EventHandler): void {
    this.handlers.set(eventName, [...(this.handlers.get(eventName) ?? []), handler]);
  }

  start(): void {
    // The hub publishes on `publishPort` (we subscribe) and listens on `subscribePort` (we publish)
    this.sub.connect(`tcp://${this.hubHost}:${this.publishPort}`);
    this.sub.subscribe();
    this.pub.connect(`tcp://${this.hubHost}:${this.subscribePort}`);
    void this.pump();
  }

  async fire(eventName: string, data: unknown): Promise<void> {
    await this.pub.send([eventName, JSON.stringify(this.secret), crypto.randomUUID(), JSON.stringify(data)]);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.pub.close();
    this.sub.close();
  }

  private async pump(): Promise<void> {
    try {
      for await (const [name, secret, id, data] of this.sub) {
        const eventName = name.toString();
        const handlers = this.handlers.get(eventName);
        const eventId = id.toString();
        if (!handlers || this.seen.has(eventId)) {
          continue;
        }
        if (this.secret !== parseSecret(secret.toString())) {
          log.debug(`Rejecting '${eventName}' event with a mismatching secret`);
          continue;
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
    } catch (e) {
      if (!this.closed) {
        log.error(`Event bus subscription stopped: ${(e as Error).message}`);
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
