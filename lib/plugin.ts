import type {AppiumServer, WSServer} from '@appium/types';
import {BasePlugin} from 'appium/plugin.js';
import type {Express} from 'express';

import {LoopbackAppiumClient} from './appium/client.js';
import {captureDriver} from './appium/driver-ref.js';
import {log} from './common/logger.js';
import type {Caps} from './common/types.js';
import {loopbackUrl, readStereotypesFile, resolveConfig, type ServerAddress} from './config/config.js';
import {GridEventBus} from './grid/event-bus.js';
import {GridNode} from './grid/node.js';
import {mountNodeRoutes} from './grid/routes.js';
import {createBidiRelay} from './grid/websocket.js';

const PLUGIN_NAME = 'grid-node';
const STEREOTYPES_POLL_MS = 5_000;

/** Registers this Appium server as a Selenium Grid 4 node (see README for options). */
export class GridNodePlugin extends BasePlugin {
  /** Hook only used to grab the umbrella driver; it does not alter session creation */
  async createSession(next: () => Promise<unknown>, driver: unknown): Promise<unknown> {
    captureDriver(driver);
    return await next();
  }

  /** Mounts the Grid node routes and starts registration once the HTTP server is listening. */
  static async updateServer(
    expressApp: Express,
    httpServer: AppiumServer,
    cliArgs: Record<string, any>,
  ): Promise<void> {
    const args = cliArgs.plugin?.[PLUGIN_NAME] ?? cliArgs[PLUGIN_NAME] ?? {};
    const basePath = httpServer.basePath;
    const port = Number(cliArgs.port ?? 4723);
    const server: ServerAddress = {
      host: String(cliArgs.address ?? ''),
      port,
      basePath,
      secure: Boolean(cliArgs.sslCertificatePath && cliArgs.sslKeyPath),
    };
    const config = await resolveConfig(args, server);

    const bus = new GridEventBus(config.eventBusHost, config.publishPort, config.subscribePort, config.secret);
    const appium = new LoopbackAppiumClient(() => loopbackUrl(server));
    const node = new GridNode(config, bus, appium, 'appium');

    // Grid's Router connects to `<node-uri>/session/:id/se/bidi`; relay it to Appium's own BiDi endpoint
    const localWsOrigin = new URL(loopbackUrl(server)).origin.replace(/^http/, 'ws');
    await httpServer.addWebSocketHandler(
      `${basePath}/session/:sessionId/se/bidi`,
      createBidiRelay(node, localWsOrigin) as unknown as WSServer,
    );

    mountNodeRoutes(expressApp, httpServer.frontRouter, basePath, node, config.secret);

    // The routes must be reachable before the Grid is told about this node
    const start = () => {
      log.info(`Registering node ${node.id} (${config.nodeUri}) at ${config.hubUrl}`);
      node.start();
    };
    if (httpServer.listening) {
      start();
    } else {
      httpServer.once('listening', start);
    }
    if (config.stereotypesFile) {
      const watcher = watchStereotypes(
        config.stereotypesFile,
        config.stereotypes,
        (list) => void node.setStereotypes(list),
      );
      httpServer.once('close', () => clearInterval(watcher));
    }
    httpServer.once('close', () => void node.stop());
  }
}

/** Polls the stereotypes file; invalid or empty content is ignored so a bad edit cannot empty the node. */
function watchStereotypes(path: string, initial: Caps[], onChange: (list: Caps[]) => void): NodeJS.Timeout {
  let last = JSON.stringify(initial);
  const poll = async () => {
    const list = await readStereotypesFile(path);
    if (list && JSON.stringify(list) !== last) {
      last = JSON.stringify(list);
      log.info(`Stereotypes changed (${list.length} slots)`);
      onChange(list);
    }
  };
  return setInterval(() => void poll(), STEREOTYPES_POLL_MS).unref();
}
