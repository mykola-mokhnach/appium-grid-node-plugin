import type {AppiumServer} from '@appium/types';
import {BasePlugin} from 'appium/plugin.js';
import type {Express} from 'express';

import {LoopbackAppiumClient} from './appium/client.js';
import {captureDriver} from './appium/driver-ref.js';
import {log} from './common/logger.js';
import {loopbackUrl, resolveConfig, type ServerAddress} from './config/config.js';
import {GridEventBus} from './grid/event-bus.js';
import {GridNode} from './grid/node.js';
import {mountNodeRoutes} from './grid/routes.js';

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
    const server: ServerAddress = {
      host: String(cliArgs.address ?? ''),
      port,
      basePath,
      secure: Boolean(cliArgs.sslCertificatePath && cliArgs.sslKeyPath),
    };
    const config = resolveConfig(args, server);

    const hubHost = new URL(config.hubUrl).hostname;
    const bus = new GridEventBus(hubHost, config.publishPort, config.subscribePort, config.secret);
    const appium = new LoopbackAppiumClient(() => loopbackUrl(server));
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
