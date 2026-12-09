import {activeSessionIds} from './driver-ref.js';
import type {AppiumClient} from './node.js';
import type {Caps} from './types.js';

/** Talks to the local Appium server over loopback HTTP, i.e. goes through the regular command pipeline */
export class LoopbackAppiumClient implements AppiumClient {
  constructor(private readonly baseUrl: () => string) {}

  async createSession(caps: Caps): Promise<{status: number; body: string}> {
    const res = await fetch(`${this.baseUrl()}/session`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({capabilities: {alwaysMatch: caps}}),
    });
    return {status: res.status, body: await res.text()};
  }

  async filterActive(ids: string[]): Promise<Set<string>> {
    const active = activeSessionIds();
    return new Set(ids.filter((id) => active.has(id)));
  }

  async deleteSession(id: string): Promise<void> {
    await fetch(`${this.baseUrl()}/session/${id}`, {method: 'DELETE'});
  }
}
