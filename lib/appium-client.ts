import {activeSessionIds} from './driver-ref.js';
import type {AppiumClient} from './node.js';
import type {Caps} from './types.js';

/** Talks to the local Appium server over loopback HTTP, i.e. goes through the regular command pipeline */
export class LoopbackAppiumClient implements AppiumClient {
  /** @param baseUrl - Returns the server URL including the base path; resolved lazily per call */
  constructor(private readonly baseUrl: () => string) {}

  /** Creates a session by posting the capabilities as `alwaysMatch` to `POST /session`. */
  async createSession(caps: Caps): Promise<{status: number; body: string}> {
    const res = await fetch(`${this.baseUrl()}/session`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({capabilities: {alwaysMatch: caps}}),
    });
    return {status: res.status, body: await res.text()};
  }

  /** Returns the subset of the ids that are still active in Appium. */
  async filterActive(ids: string[]): Promise<Set<string>> {
    const active = activeSessionIds();
    return new Set(ids.filter((id) => active.has(id)));
  }

  /** Deletes the session via `DELETE /session/:id`. */
  async deleteSession(id: string): Promise<void> {
    await fetch(`${this.baseUrl()}/session/${id}`, {method: 'DELETE'});
  }
}
