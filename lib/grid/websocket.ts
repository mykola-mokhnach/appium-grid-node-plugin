import type {IncomingMessage} from 'node:http';

import {WebSocket, WebSocketServer, type RawData} from 'ws';

import {log} from '../common/logger.js';
import type {GridNode} from './node.js';

const BIDI_PATH = /\/session\/([^/]+)\/se\/bidi/;

/**
 * Creates the websocket server serving `/session/:id/se/bidi` for the Grid Router;
 * every connection is relayed to the session's BiDi endpoint on the local Appium server.
 * @param localOrigin - Origin of the local server with a `ws(s)` scheme
 */
export function createBidiRelay(node: GridNode, localOrigin: string): WebSocketServer {
  const server = new WebSocketServer({noServer: true});
  server.on('connection', (client: WebSocket, req: IncomingMessage) => {
    const sessionId = BIDI_PATH.exec(req.url ?? '')?.[1];
    const path = sessionId ? node.getBidiPath(sessionId) : undefined;
    if (!path) {
      client.close(1008, 'Unknown session');
      return;
    }
    relay(client, new WebSocket(`${localOrigin}${path}`, {rejectUnauthorized: false}));
  });
  return server;
}

function relay(client: WebSocket, upstream: WebSocket): void {
  const queued: {data: RawData; isBinary: boolean}[] = [];
  client.on('message', (data, isBinary) => {
    if (upstream.readyState === WebSocket.OPEN) {
      upstream.send(data, {binary: isBinary});
    } else {
      queued.push({data, isBinary});
    }
  });
  upstream.on('open', () => queued.splice(0).forEach(({data, isBinary}) => upstream.send(data, {binary: isBinary})));
  upstream.on('message', (data, isBinary) => client.send(data, {binary: isBinary}));
  for (const [from, to] of [
    [client, upstream],
    [upstream, client],
  ] as const) {
    from.on('close', () => to.close());
    from.on('error', (e) => {
      log.debug(`BiDi relay socket error: ${e.message}`);
      to.close();
    });
  }
}
