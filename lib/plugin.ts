import type {AppiumServer} from '@appium/types';
import {BasePlugin} from 'appium/plugin.js';
import type {Express} from 'express';

import {LoopbackAppiumClient} from './appium-client.js';
import {resolveConfig} from './config.js';
import {captureDriver} from './driver-ref.js';
import {GridEventBus} from './event-bus.js';
import {log} from './logger.js';
import {GridNode} from './node.js';
import {mountNodeRoutes} from './routes.js';

const PLUGIN_NAME = 'grid-node';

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
    const config = resolveConfig(args, String(cliArgs.address ?? ''), port, basePath);

    const hubHost = new URL(config.hubUrl).hostname;
    const bus = new GridEventBus(hubHost, config.publishPort, config.subscribePort, config.secret);
    const appium = new LoopbackAppiumClient(() => `http://127.0.0.1:${port}${basePath}`);
    const node = new GridNode(config, bus, appium, 'appium');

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
    httpServer.once('close', () => void node.stop());
  }
}
