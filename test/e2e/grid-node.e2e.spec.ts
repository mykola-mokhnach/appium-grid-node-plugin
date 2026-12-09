import assert from 'node:assert/strict';
import {after, before, describe, it} from 'node:test';

import {WebSocket} from 'ws';

import {type AppiumServer, fakeCaps, type Hub, hasJava, request, startAppium, startHub, waitFor} from './helpers.js';

const STEREOTYPE = {platformName: 'Fake', 'appium:automationName': 'Fake'};
const javaAvailable = await hasJava();

describe('grid node plugin against a real Selenium Grid', {skip: !javaAvailable && 'java is not installed'}, () => {
  let hub: Hub;
  let appium: AppiumServer;

  before(async () => {
    hub = await startHub();
    appium = await startAppium(hub, [STEREOTYPE, STEREOTYPE]);
  });

  after(async () => {
    await appium?.stop();
    await hub?.stop();
  });

  const gridNode = async () => {
    const {body} = await request('GET', `${hub.url}/status`);
    return body.value.nodes[0] as {id: string; availability: string; slots: any[]} | undefined;
  };
  const busySlots = async () => (await gridNode())?.slots.filter((s) => s.session).length;

  async function createSession(extra: Record<string, unknown> = {}) {
    const {status, body} = await request('POST', `${hub.url}/session`, {
      capabilities: {alwaysMatch: fakeCaps(appium.appPath, extra)},
    });
    assert.equal(status, 200, JSON.stringify(body));
    return body.value as {sessionId: string; capabilities: Record<string, any>};
  }

  it('registers the node with its slots', async () => {
    await waitFor(async () => (await gridNode())?.availability === 'UP', 'the node to register');
    const node = await gridNode();
    assert.equal(node?.slots.length, 2);
    assert.equal(node?.slots[0].stereotype.platformName, 'Fake');
  });

  it('serves a session through the Grid and frees the slot on quit', async () => {
    const {sessionId, capabilities} = await createSession();
    assert.equal(capabilities.platformName, 'Fake');
    assert.equal(await busySlots(), 1);

    const source = await request('GET', `${hub.url}/session/${sessionId}/source`);
    assert.equal(source.status, 200);
    assert.match(source.body.value, /AppiumAUT/);

    const quit = await request('DELETE', `${hub.url}/session/${sessionId}`);
    assert.equal(quit.status, 200);
    await waitFor(async () => (await busySlots()) === 0, 'the slot to be freed');
  });

  it('relays BiDi through the Grid', async () => {
    const {sessionId, capabilities} = await createSession({webSocketUrl: true});
    const wsUrl: string = capabilities.webSocketUrl;
    assert.ok(wsUrl.startsWith(`ws://${new URL(hub.url).host}/session/${sessionId}`), wsUrl);

    const reply = await new Promise<any>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => reject(new Error('no BiDi reply')), 15_000);
      ws.on('open', () => ws.send(JSON.stringify({id: 1, method: 'session.status', params: {}})));
      ws.on('message', (data) => {
        clearTimeout(timer);
        ws.close();
        resolve(JSON.parse(data.toString()));
      });
      ws.on('error', reject);
    });
    assert.equal(reply.id, 1);
    assert.equal(reply.type, 'success');

    await request('DELETE', `${hub.url}/session/${sessionId}`);
    await waitFor(async () => (await busySlots()) === 0, 'the slot to be freed');
  });

  it('drains the node once its running session ends', async () => {
    const {sessionId} = await createSession();
    const node = await gridNode();
    const drain = await fetch(`${hub.url}/se/grid/distributor/node/${node?.id}/drain`, {
      method: 'POST',
      headers: {'X-REGISTRATION-SECRET': ''},
    });
    assert.equal(drain.status, 200);

    const running = await request('GET', `${hub.url}/session/${sessionId}/source`);
    assert.equal(running.status, 200, 'a running session survives the drain');

    await request('DELETE', `${hub.url}/session/${sessionId}`);
    await waitFor(async () => (await gridNode()) === undefined, 'the drained node to be removed');
  });
});
