import os from 'node:os';

import type {GridNodeConfig, Caps} from './types.js';

const DEFAULT_HUB = 'http://localhost:4444';

/** Reads plugin args (cli/config file) with `GRID_NODE_*` env fallbacks. */
export function resolveConfig(args: Record<string, any>, host: string, port: number, basePath: string): GridNodeConfig {
  const stereotypes: Caps[] = args.stereotypes ?? parseJsonEnv(process.env.GRID_NODE_STEREOTYPES) ?? [];
  if (!stereotypes.length) {
    throw new Error('grid-node plugin requires at least one item in "stereotypes"');
  }
  const advertisedHost = !host || host === '0.0.0.0' || host === '::' ? os.hostname() : host;
  return {
    hubUrl: args.hub ?? process.env.GRID_NODE_HUB ?? DEFAULT_HUB,
    nodeUri: args['node-uri'] ?? process.env.GRID_NODE_URI ?? `http://${advertisedHost}:${port}${basePath}`,
    stereotypes,
    heartbeatPeriodSec: args['heartbeat-period'] ?? 30,
    secret: args['registration-secret'] ?? process.env.GRID_NODE_SECRET ?? '',
    publishPort: args['publish-port'] ?? 4442,
    subscribePort: args['subscribe-port'] ?? 4443,
  };
}

function parseJsonEnv(value?: string): Caps[] | undefined {
  return value ? JSON.parse(value) : undefined;
}
