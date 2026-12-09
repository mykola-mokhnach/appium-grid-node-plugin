import {type ChildProcess, execFile, spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {access, mkdir, mkdtemp, rename, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const APPIUM_BIN = join(ROOT, 'node_modules/appium/index.js');
const FAKE_DRIVER = join(ROOT, 'node_modules/@appium/fake-driver');

/** A spawned background process that is stopped with {@link stop}. */
export interface Proc {
  readonly name: string;
  readonly output: () => string;
  readonly stop: () => Promise<void>;
}

/** Ports and locations of a running Grid hub. */
export interface Hub extends Proc {
  readonly url: string;
  readonly publishPort: number;
  readonly subscribePort: number;
}

/** Ports and locations of a running Appium server with the plugin. */
export interface AppiumServer extends Proc {
  readonly url: string;
  readonly appPath: string;
}

/** Capabilities that make the Grid pick the fake driver. */
export function fakeCaps(appPath: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    platformName: 'Fake',
    'appium:automationName': 'Fake',
    'appium:deviceName': 'e2e',
    'appium:app': appPath,
    ...extra,
  };
}

/** Whether a `java` binary can be run, which the Selenium hub needs. */
export async function hasJava(): Promise<boolean> {
  try {
    await execFileAsync('java', ['-version']);
    return true;
  } catch {
    return false;
  }
}

/** Starts a standalone Grid hub on free ports and waits until it answers. */
export async function startHub(): Promise<Hub> {
  const jar = await ensureSeleniumJar();
  const [port, publishPort, subscribePort] = await freePorts(3);
  const proc = spawnProc('hub', 'java', [
    '-jar',
    jar,
    'hub',
    '--port',
    String(port),
    '--publish-events',
    `tcp://127.0.0.1:${publishPort}`,
    '--subscribe-events',
    `tcp://127.0.0.1:${subscribePort}`,
  ]);
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitFor(async () => (await fetchStatus(url)).ok, 'the hub to start', 60_000);
  } catch (err) {
    await proc.stop();
    throw new Error(`${(err as Error).message}\n${proc.output()}`, {cause: err});
  }
  return {...proc, url, publishPort, subscribePort};
}

/** Starts Appium with the fake driver and the plugin, registered with the given hub. */
export async function startAppium(
  hub: Hub,
  stereotypes: Record<string, unknown>[],
  pluginArgs: Record<string, unknown> = {},
): Promise<AppiumServer> {
  const dir = await mkdtemp(join(tmpdir(), 'grid-node-e2e-'));
  const cleanup = () => rm(dir, {recursive: true, force: true});
  const appiumHome = join(dir, 'home');
  await mkdir(appiumHome);
  const env = {...process.env, APPIUM_HOME: appiumHome};
  const appium = (...args: string[]) => execFileAsync(process.execPath, [APPIUM_BIN, ...args], {env});
  try {
    await appium('driver', 'install', '--source=local', FAKE_DRIVER);
    await appium('plugin', 'install', '--source=local', ROOT);
  } catch (err) {
    await cleanup();
    throw err;
  }

  const appPath = join(dir, 'fake.app');
  await writeFile(appPath, '<AppiumAUT><App/></AppiumAUT>');
  const [port] = await freePorts(1);
  const url = `http://127.0.0.1:${port}`;
  const configPath = join(dir, 'appium.json');
  await writeFile(
    configPath,
    JSON.stringify({
      server: {
        address: '127.0.0.1',
        port,
        'use-drivers': ['fake'],
        'use-plugins': ['grid-node'],
        plugin: {
          'grid-node': {
            hub: hub.url,
            'node-uri': url,
            'publish-port': hub.publishPort,
            'subscribe-port': hub.subscribePort,
            'heartbeat-period': 5,
            stereotypes,
            ...pluginArgs,
          },
        },
      },
    }),
  );
  const proc = spawnProc('appium', process.execPath, [APPIUM_BIN, '--config', configPath], env);
  try {
    await waitFor(async () => (await fetchStatus(url)).ok, 'Appium to start', 60_000);
  } catch (err) {
    await proc.stop();
    await cleanup();
    throw new Error(`${(err as Error).message}\n${proc.output()}`, {cause: err});
  }
  return {
    ...proc,
    url,
    appPath,
    stop: async () => {
      await proc.stop();
      await cleanup();
    },
  };
}

/** Sends a JSON request and returns the status with the parsed body. */
export async function request(method: string, url: string, body?: unknown): Promise<{status: number; body: any}> {
  const res = await fetch(url, {
    method,
    headers: {'content-type': 'application/json; charset=utf-8'},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return {status: res.status, body: parseBody(text)};
}

/** Polls `check` until it returns true, or throws after `timeoutMs`. */
export async function waitFor(check: () => Promise<boolean>, what: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await check()) {
        return;
      }
    } catch {
      // not ready yet
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

function parseBody(text: string): unknown {
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return text;
  }
}

function fetchStatus(url: string): Promise<Response> {
  return fetch(`${url}/status`, {signal: AbortSignal.timeout(5_000)});
}

function spawnProc(name: string, command: string, args: string[], env: NodeJS.ProcessEnv = process.env): Proc {
  const child: ChildProcess = spawn(command, args, {env, stdio: ['ignore', 'pipe', 'pipe']});
  const lines: string[] = [];
  const collect = (chunk: Buffer) => {
    lines.push(chunk.toString());
    if (lines.length > 500) {
      lines.splice(0, lines.length - 500);
    }
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  return {
    name,
    output: () => lines.join(''),
    stop: async () => {
      if (child.exitCode !== null || child.signalCode !== null) {
        return;
      }
      const exited = new Promise<void>((r) => child.once('exit', () => r()));
      child.kill('SIGTERM');
      const killer = setTimeout(() => child.kill('SIGKILL'), 10_000);
      await exited;
      clearTimeout(killer);
    },
  };
}

async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(
    Array.from(
      {length: count},
      () =>
        new Promise<ReturnType<typeof createServer>>((res) => {
          const s = createServer();
          s.listen(0, '127.0.0.1', () => res(s));
        }),
    ),
  );
  const ports = servers.map((s) => (s.address() as {port: number}).port);
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  return ports;
}

async function ensureSeleniumJar(): Promise<string> {
  if (process.env.SELENIUM_SERVER_JAR) {
    return process.env.SELENIUM_SERVER_JAR;
  }
  const version = process.env.SELENIUM_VERSION ?? (await latestSeleniumVersion());
  const dir = join(ROOT, 'node_modules/.cache/grid-node-e2e');
  const jar = join(dir, `selenium-server-${version}.jar`);
  if (
    await access(jar).then(
      () => true,
      () => false,
    )
  ) {
    return jar;
  }
  await mkdir(dir, {recursive: true});
  const res = await fetch(
    `https://github.com/SeleniumHQ/selenium/releases/download/selenium-${version}/selenium-server-${version}.jar`,
  );
  if (!res.ok || !res.body) {
    throw new Error(`Cannot download selenium-server ${version}: HTTP ${res.status}`);
  }
  const tmp = `${jar}.part`;
  await pipeline(res.body as any, createWriteStream(tmp));
  await rename(tmp, jar);
  return jar;
}

async function latestSeleniumVersion(): Promise<string> {
  const token = process.env.GITHUB_TOKEN;
  const res = await fetch('https://api.github.com/repos/SeleniumHQ/selenium/releases/latest', {
    headers: token ? {authorization: `Bearer ${token}`} : {},
  });
  if (!res.ok) {
    throw new Error(`Cannot look up the latest Selenium release: HTTP ${res.status}`);
  }
  const {tag_name: tag} = (await res.json()) as {tag_name: string};
  return tag.replace(/^selenium-/, '');
}
