import {createHash, timingSafeEqual} from 'node:crypto';

import type {Express, Request, Response, Router} from 'express';

import type {GridNode} from './node.js';

const SECRET_HEADER = 'x-registration-secret';

/** Mounts the HTTP endpoints Grid's `RemoteNode` calls on a node (`/se/grid/node/*` and `/status`) */
export function mountNodeRoutes(
  app: Express,
  frontRouter: Router,
  basePath: string,
  node: GridNode,
  secret: string,
): void {
  const p = (path: string) => `${basePath}${path}`;
  const guarded = (handler: (req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
    if (!secretMatches(req.get(SECRET_HEADER) ?? '', secret)) {
      return res
        .status(401)
        .json({value: {error: 'unknown error', message: 'Unauthorized access attempted to ', stacktrace: ''}});
    }
    try {
      return await handler(req, res);
    } catch (e) {
      return res.status(500).json({value: {error: 'unknown error', message: (e as Error).message}});
    }
  };

  // Like Grid's own node, this one needs no secret (only the mutating/session routes do)
  app.get(p('/se/grid/node/status'), async (_req, res) => res.json(await node.status()));

  // Release the slot right after a session quit instead of waiting for the next heartbeat
  frontRouter.delete(p('/session/:id'), (req, res, next) => {
    if (node.isSessionOwner(String(req.params.id))) {
      node.noteQuit(String(req.params.id));
      res.once('finish', () => void node.reconcile());
    }
    next();
  });

  // Grid reads `value.node` from `/status`; extend Appium's own response rather than replace it
  frontRouter.get(p('/status'), async (_req, res, next) => {
    try {
      const node_ = await node.status();
      const send = res.send.bind(res);
      res.send = ((body: unknown) => {
        try {
          const parsed = typeof body === 'string' ? JSON.parse(body) : null;
          if (res.statusCode < 300 && parsed && typeof parsed.value === 'object') {
            parsed.value = {...parsed.value, registered: node.isRegistered, node: node_};
            return send(JSON.stringify(parsed));
          }
        } catch {
          // not JSON: fall through to the original body
        }
        return send(body as string);
      }) as typeof res.send;
      next();
    } catch (e) {
      next(e);
    }
  });

  app.get(p('/readyz'), async (_req, res) => {
    const status = await node.status();
    const hasCapacity = !node.isDraining && (status.slots as {session: unknown}[]).some((s) => !s.session);
    res
      .status(hasCapacity ? 200 : 503)
      .type('text/plain')
      .send(hasCapacity ? 'Node has capacity available' : 'Node has no capacity available');
  });

  app.post(
    p('/se/grid/node/session'),
    guarded(async (req, res) => res.json(await node.newSession(await readJson(req)))),
  );
  app.get(
    p('/se/grid/node/session/:id'),
    guarded((req, res) => res.json({value: node.getSession(String(req.params.id))})),
  );
  app.delete(
    p('/se/grid/node/session/:id'),
    guarded(async (req, res) => {
      await node.stopSession(String(req.params.id));
      res.end();
    }),
  );
  app.get(
    p('/se/grid/node/owner/:id'),
    guarded((req, res) => res.json({value: node.isSessionOwner(String(req.params.id))})),
  );
  // Appium has no per-session connection cap; always grant
  app.post(
    p('/se/grid/node/connection/:id'),
    guarded((_req, res) => res.json({value: true})),
  );
  app.delete(
    p('/se/grid/node/connection/:id'),
    guarded((_req, res) => res.end()),
  );
  app.post(
    p('/se/grid/node/drain'),
    guarded(async (_req, res) => {
      await node.drain();
      res.status(200).end();
    }),
  );
}

async function readJson(req: Request): Promise<any> {
  if (req.body && typeof req.body === 'object' && Object.keys(req.body).length) {
    return req.body;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}

/** Constant-time comparison; both sides are hashed first so their lengths do not leak. */
function secretMatches(given: string, expected: string): boolean {
  const digest = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(digest(given), digest(expected));
}
