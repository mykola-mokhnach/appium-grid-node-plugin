import {activeSessionIds} from './driver-ref.js';
import {request} from './http.js';
import type {AppiumClient} from './node.js';
import type {Caps} from './types.js';

/** Talks to the local Appium server over loopback HTTP, i.e. goes through the regular command pipeline */
export class LoopbackAppiumClient implements AppiumClient {
  /** @param baseUrl - Returns the server URL including the base path; resolved lazily per call */
  constructor(private readonly baseUrl: () => string) {}

  /** Creates a session by posting the capabilities as `alwaysMatch` to `POST /session`. */
  async createSession(caps: Caps): Promise<{status: number; body: string}> {
    return await request(`${this.baseUrl()}/session`, 'POST', {capabilities: {alwaysMatch: caps}});
  }

  /** Returns the subset of the ids that are still active in Appium; throws if Appium's session table is unavailable. */
  async filterActive(ids: string[]): Promise<Set<string>> {
    if (!ids.length) {
      return new Set();
    }
    const active = activeSessionIds();
    if (!active) {
      throw new Error("Appium's session table is unavailable");
    }
    return new Set(ids.filter((id) => active.has(id)));
  }

  /** Deletes the session via `DELETE /session/:id`. */
  async deleteSession(id: string): Promise<void> {
    await request(`${this.baseUrl()}/session/${id}`, 'DELETE');
  }
}
