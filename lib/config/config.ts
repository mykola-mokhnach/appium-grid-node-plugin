import os from 'node:os';

import {fs} from 'appium/support.js';

import type {GridNodeConfig, Caps} from '../common/types.js';

const DEFAULT_HUB = 'http://localhost:4444';

/** Where the Appium HTTP server listens */
export interface ServerAddress {
  /** `--address` value; empty or a wildcard means all interfaces */
  host: string;
  port: number;
  basePath: string;
  /** True when the server runs with TLS */
  secure: boolean;
}

/** URL for calling this server from the same machine */
export function loopbackUrl({host, port, basePath, secure}: ServerAddress): string {
  const wildcard = !host || host === '0.0.0.0';
  const target = wildcard ? '127.0.0.1' : host === '::' ? '[::1]' : host.includes(':') ? `[${host}]` : host;
  return `${secure ? 'https' : 'http'}://${target}:${port}${basePath}`;
}

/** Reads plugin args (cli/config file) with `GRID_NODE_*` env fallbacks. */
export async function resolveConfig(args: Record<string, any>, server: ServerAddress): Promise<GridNodeConfig> {
  const {host, port, basePath, secure} = server;
  const stereotypesFile: string | undefined = args['stereotypes-file'] ?? process.env.GRID_NODE_STEREOTYPES_FILE;
  const stereotypes: Caps[] =
    (stereotypesFile && (await readStereotypesFile(stereotypesFile))) ||
    args.stereotypes ||
    parseJsonEnv(process.env.GRID_NODE_STEREOTYPES) ||
    [];
  if (!stereotypes.length) {
    throw new Error('grid-node plugin requires at least one item in "stereotypes" (or "stereotypes-file")');
  }
  const bound = !host || host === '0.0.0.0' || host === '::' ? os.hostname() : host;
  const advertisedHost = bound.includes(':') && !bound.startsWith('[') ? `[${bound}]` : bound;
  const hubUrl: string = args.hub ?? process.env.GRID_NODE_HUB ?? DEFAULT_HUB;
  return {
    hubUrl,
    eventBusHost: args['event-bus'] ?? process.env.GRID_NODE_EVENT_BUS ?? new URL(hubUrl).hostname,
    gridUrl: args['grid-url'] ?? process.env.GRID_NODE_GRID_URL ?? hubUrl,
    nodeUri:
      args['node-uri'] ??
      process.env.GRID_NODE_URI ??
      `${secure ? 'https' : 'http'}://${advertisedHost}:${port}${basePath}`,
    stereotypes,
    stereotypesFile,
    heartbeatPeriodSec: args['heartbeat-period'] ?? 30,
    secret: args['registration-secret'] ?? process.env.GRID_NODE_SECRET ?? '',
    publishPort: args['publish-port'] ?? 4442,
    subscribePort: args['subscribe-port'] ?? 4443,
  };
}

/** Reads a JSON array of capabilities; returns null if the file is unreadable, malformed or empty. */
export async function readStereotypesFile(path: string): Promise<Caps[] | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(path, 'utf8'));
    return Array.isArray(parsed) && parsed.length && parsed.every((x) => x && typeof x === 'object') ? parsed : null;
  } catch {
    return null;
  }
}

function parseJsonEnv(value?: string): Caps[] | undefined {
  try {
    return value ? JSON.parse(value) : undefined;
  } catch (e) {
    throw new Error(`GRID_NODE_STEREOTYPES is not valid JSON: ${(e as Error).message}`, {cause: e});
  }
}
