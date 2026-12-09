import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import {LoopbackAppiumClient} from '../../lib/appium/client.js';
import type {AppiumClient, GridNodeConfig} from '../../lib/common/types.js';
import {loopbackUrl, readStereotypesFile, resolveConfig} from '../../lib/config/config.js';
import type {GridEventBus} from '../../lib/grid/event-bus.js';
import {GridNode, matches} from '../../lib/grid/node.js';

const CONFIG: GridNodeConfig = {
  hubUrl: 'http://localhost:4444',
  gridUrl: 'http://localhost:4444',
  eventBusHost: 'localhost',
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

describe('GridNode lifecycle edge cases', () => {
  it('stays DRAINING after the drain completes and refuses new sessions', async () => {
    const {node, fired} = setup();
    await node.drain();
    assert.equal(fired.find((e) => e.name === 'node-drain-started')?.data, node.id);
    assert.equal(fired.filter((e) => e.name === 'node-drain-complete').length, 1);
    await node.reconcile();
    assert.equal(fired.filter((e) => e.name === 'node-drain-complete').length, 1);
    assert.equal(((await node.status()) as any).availability, 'DRAINING');
    const res: any = await node.newSession({capabilities: {platformName: 'Fake'}});
    assert.ok(res.value.exception);
  });

  it('does not report a slot as busy while its session is still being created', async () => {
    const {node, live} = setup();
    let release!: () => void;
    (node as any).appium.createSession = () =>
      new Promise((resolve) => {
        release = () => {
          live.add('x');
          resolve({status: 200, body: JSON.stringify({value: {sessionId: 'x', capabilities: {}}})});
        };
      });
    const pending = node.newSession({capabilities: {platformName: 'Fake'}});
    assert.equal(((await node.status()) as any).slots.filter((s: any) => s.session).length, 0);
    release();
    await pending;
    assert.equal(((await node.status()) as any).slots.filter((s: any) => s.session).length, 1);
  });

  it('keeps sessions when the Appium session table is unavailable', async () => {
    const {node} = setup();
    await node.newSession({capabilities: {platformName: 'Fake'}});
    (node as any).appium.filterActive = async () => {
      throw new Error('unavailable');
    };
    await node.reconcile();
    assert.equal(((await node.status()) as any).slots.filter((s: any) => s.session).length, 1);
  });
});

describe('GridNode session creation edge cases', () => {
  const bidiResponse = (webSocketUrl: string) => ({
    status: 200,
    body: JSON.stringify({value: {sessionId: 's1', capabilities: {webSocketUrl}}}),
  });

  it('rewrites webSocketUrl to the Grid and remembers the Appium BiDi path', async () => {
    const {node} = setup();
    (node as any).appium.createSession = async () => bidiResponse('ws://10.0.0.5:4723/bidi/s1?x=1');
    const res: any = await node.newSession({capabilities: {platformName: 'Fake'}});
    const body = JSON.parse(Buffer.from(res.value.sessionResponse.downstreamEncodedResponse, 'base64').toString());
    assert.equal(body.value.capabilities.webSocketUrl, 'ws://localhost:4444/session/s1/se/bidi');
    assert.equal(node.getBidiPath('s1'), '/bidi/s1?x=1');
  });

  it('keeps the session when webSocketUrl cannot be parsed', async () => {
    const {node, live} = setup();
    (node as any).appium.createSession = async () => {
      live.add('s1');
      return bidiResponse('not a url');
    };
    const res: any = await node.newSession({capabilities: {platformName: 'Fake'}});
    assert.equal(res.value.sessionResponse.session.sessionId, 's1');
    assert.equal(node.getBidiPath('s1'), undefined);
  });

  it('deletes the Appium session when handling its creation fails afterwards', async () => {
    const {node, live} = setup();
    live.add('s1');
    (node as any).appium.createSession = async () => bidiResponse('ws://10.0.0.5:4723/bidi/s1');
    (node as any).routeBidiThroughGrid = () => {
      throw new Error('boom');
    };
    const res: any = await node.newSession({capabilities: {platformName: 'Fake'}});
    assert.equal(res.value.exception.message, 'boom');
    assert.ok(!live.has('s1'));
    assert.equal(((await node.status()) as any).slots.filter((s: any) => s.session).length, 0);
  });
});

describe('session-closed reasons', () => {
  it('reports QUIT_COMMAND for a quit and TIMEOUT otherwise', async () => {
    const {node, fired, live} = setup();
    const quit: any = await node.newSession({capabilities: {platformName: 'Fake'}});
    const idle: any = await node.newSession({capabilities: {platformName: 'Fake'}});
    const quitId = quit.value.sessionResponse.session.sessionId;
    const idleId = idle.value.sessionResponse.session.sessionId;
    node.noteQuit(quitId);
    live.delete(quitId);
    live.delete(idleId);
    await node.reconcile();
    const reasonOf = (id: string) =>
      fired.find((e) => e.name === 'session-closed' && e.data.sessionId === id)?.data.reason;
    assert.equal(reasonOf(quitId), 'QUIT_COMMAND');
    assert.equal(reasonOf(idleId), 'TIMEOUT');
  });
});

describe('resolveConfig', () => {
  it('brackets an IPv6 address in the default node-uri', async () => {
    const server = {host: 'fe80::1', port: 4723, basePath: '', secure: false};
    const config = await resolveConfig({stereotypes: [{platformName: 'Fake'}]}, server);
    assert.equal(config.nodeUri, 'http://[fe80::1]:4723');
  });
});

describe('GridNode.setStereotypes', () => {
  const slotCount = async (node: GridNode) => ((await node.status()) as any).slots.length;

  it('adds new slots and drops idle removed ones', async () => {
    const {node} = setup();
    await node.setStereotypes([{platformName: 'Fake'}, {platformName: 'Other'}, {platformName: 'Other'}]);
    const slots = ((await node.status()) as any).slots;
    assert.deepEqual(slots.map((s: any) => s.stereotype.platformName).sort(), ['Fake', 'Other', 'Other']);
    await node.setStereotypes([{platformName: 'Other'}]);
    assert.equal(await slotCount(node), 1);
  });

  it('keeps a busy slot until its session ends, without offering it to new sessions', async () => {
    const {node, live} = setup();
    const res: any = await node.newSession({capabilities: {platformName: 'Fake'}});
    const id = res.value.sessionResponse.session.sessionId;
    await node.setStereotypes([{platformName: 'Other'}]);
    assert.equal(await slotCount(node), 2);
    assert.ok(((await node.newSession({capabilities: {platformName: 'Fake'}})) as any).value.exception);
    live.delete(id);
    await node.reconcile();
    assert.equal(await slotCount(node), 1);
  });

  it('announces the change once registered', async () => {
    const {node, fired} = setup();
    (node as any).registered = true;
    await node.setStereotypes([{platformName: 'Other'}]);
    assert.ok(fired.some((e) => e.name === 'node-status'));
  });
});

describe('readStereotypesFile', () => {
  it('returns null for missing, malformed or empty files', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'grid-node-'));
    const write = async (name: string, content: string) => {
      const path = join(dir, name);
      await fs.writeFile(path, content);
      return path;
    };
    assert.equal(await readStereotypesFile(join(dir, 'missing.json')), null);
    assert.equal(await readStereotypesFile(await write('bad.json', '{nope')), null);
    assert.equal(await readStereotypesFile(await write('empty.json', '[]')), null);
    assert.deepEqual(await readStereotypesFile(await write('ok.json', '[{"platformName":"Fake"}]')), [
      {platformName: 'Fake'},
    ]);
  });
});

describe('LoopbackAppiumClient', () => {
  it('rejects instead of reporting every session ended when no driver was captured', async () => {
    const client = new LoopbackAppiumClient(() => 'http://127.0.0.1:1');
    assert.deepEqual([...(await client.filterActive([]))], []);
    await assert.rejects(client.filterActive(['s1']), /unavailable/);
  });
});

describe('loopbackUrl', () => {
  const base = {port: 4723, basePath: '/wd/hub', secure: false};
  it('uses loopback for wildcard addresses and the bound host otherwise', () => {
    assert.equal(loopbackUrl({...base, host: ''}), 'http://127.0.0.1:4723/wd/hub');
    assert.equal(loopbackUrl({...base, host: '0.0.0.0'}), 'http://127.0.0.1:4723/wd/hub');
    assert.equal(loopbackUrl({...base, host: '::'}), 'http://[::1]:4723/wd/hub');
    assert.equal(loopbackUrl({...base, host: '192.168.1.5'}), 'http://192.168.1.5:4723/wd/hub');
    assert.equal(loopbackUrl({...base, host: 'fe80::1'}), 'http://[fe80::1]:4723/wd/hub');
  });
  it('switches to https when TLS is enabled', () => {
    assert.equal(loopbackUrl({...base, host: '', secure: true}), 'https://127.0.0.1:4723/wd/hub');
  });
});

describe('matches', () => {
  it('compares platformName case-insensitively and ignores caps absent from the request', () => {
    assert.ok(matches({platformName: 'Fake'}, {platformName: 'FAKE'}));
    assert.ok(matches({platformName: 'Fake', 'appium:automationName': 'Fake'}, {platformName: 'Fake'}));
    assert.ok(!matches({'appium:automationName': 'Fake'}, {'appium:automationName': 'UiAutomator2'}));
  });
});
