import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {GridEventBus} from '../../lib/event-bus.js';
import {GridNode, matches, type AppiumClient} from '../../lib/node.js';
import type {GridNodeConfig} from '../../lib/types.js';

const CONFIG: GridNodeConfig = {
  hubUrl: 'http://localhost:4444',
  nodeUri: 'http://127.0.0.1:4723',
  stereotypes: [{platformName: 'Fake'}, {platformName: 'Fake'}],
  heartbeatPeriodSec: 30,
  secret: '',
  publishPort: 4442,
  subscribePort: 4443,
};

function setup() {
  const fired: {name: string; data: any}[] = [];
  const bus = {
    fire: async (name: string, data: unknown) => void fired.push({name, data}),
    on: () => {},
    start: () => {},
    close: async () => {},
  } as unknown as GridEventBus;
  const live = new Set<string>();
  let counter = 0;
  const appium: AppiumClient = {
    createSession: async (caps) => {
      const sessionId = `s${++counter}`;
      live.add(sessionId);
      return {status: 200, body: JSON.stringify({value: {sessionId, capabilities: caps}})};
    },
    filterActive: async (ids) => new Set(ids.filter((id) => live.has(id))),
    deleteSession: async (id) => void live.delete(id),
  };
  return {node: new GridNode(CONFIG, bus, appium), fired, live};
}

describe('GridNode', () => {
  it('reports Grid-shaped status', async () => {
    const {node} = setup();
    const status: any = await node.status();
    assert.equal(status.nodeId, node.id);
    assert.equal(status.maxSessions, 2);
    assert.equal(status.availability, 'UP');
    assert.equal(status.slots[0].id.hostId, node.id);
    assert.equal(status.slots[0].session, null);
    assert.equal(status.slots[0].lastStarted, '1970-01-01T00:00:00Z');
  });

  it('creates sessions into free slots and rejects when full', async () => {
    const {node} = setup();
    const first: any = await node.newSession({desiredCapabilities: {platformName: 'fake'}});
    assert.ok(first.value.sessionResponse.session.sessionId);
    assert.equal(
      JSON.parse(Buffer.from(first.value.sessionResponse.downstreamEncodedResponse, 'base64').toString()).value
        .sessionId,
      first.value.sessionResponse.session.sessionId,
    );
    await node.newSession({capabilities: {platformName: 'Fake'}});
    const third: any = await node.newSession({capabilities: {platformName: 'Fake'}});
    assert.match(third.value.exception.message, /No free slot/);
  });

  it('rejects capabilities no stereotype matches', async () => {
    const {node} = setup();
    const res: any = await node.newSession({capabilities: {platformName: 'Android'}});
    assert.ok(res.value.exception);
  });

  it('frees the slot and fires session-closed when a session ends in Appium', async () => {
    const {node, fired, live} = setup();
    const res: any = await node.newSession({capabilities: {platformName: 'Fake'}});
    const id = res.value.sessionResponse.session.sessionId;
    assert.ok(node.isSessionOwner(id));
    live.delete(id);
    await node.reconcile();
    assert.ok(!node.isSessionOwner(id));
    const closed = fired.find((e) => e.name === 'session-closed');
    assert.equal(closed?.data.sessionId, id);
  });

  it('frees the reserved slot when Appium fails to create the session', async () => {
    const {node} = setup();
    (node as any).appium.createSession = async () => ({
      status: 500,
      body: JSON.stringify({value: {message: 'boom'}}),
    });
    const res: any = await node.newSession({capabilities: {platformName: 'Fake'}});
    assert.equal(res.value.exception.message, 'boom');
    assert.equal(((await node.status()) as any).slots.filter((s: any) => s.session).length, 0);
  });
});

describe('matches', () => {
  it('compares platformName case-insensitively and ignores caps absent from the request', () => {
    assert.ok(matches({platformName: 'Fake'}, {platformName: 'FAKE'}));
    assert.ok(matches({platformName: 'Fake', 'appium:automationName': 'Fake'}, {platformName: 'Fake'}));
    assert.ok(!matches({'appium:automationName': 'Fake'}, {'appium:automationName': 'UiAutomator2'}));
  });
});
