# How it works

The Grid 4 node protocol is not documented; this plugin follows the Selenium Java sources. This page is an
overview of how the plugin uses it; the full reference is in [Grid node protocol](grid-node-protocol.md).

1. **Event bus (ZeroMQ pub/sub):** the node connects a `SUB` socket to the hub's publish port and a
   `PUB` socket to its subscribe port. A message has 4 frames: event name, JSON-encoded secret,
   event UUID and JSON data.
2. **Registration:** the node sends `node-status` (a `NodeStatus` JSON) every 10 seconds until the
   hub answers with `node-added` for its id, then sends `node-heartbeat` every `heartbeat-period`.
   The hub also calls `GET /status` on the node and requires `value.node` in the response, so
   the plugin adds it to Appium's own response.
3. **HTTP endpoints the hub calls on the node** (under the Appium base path): `GET /status`, `GET /readyz`,
   `POST/GET/DELETE /se/grid/node/session[/:id]`, `GET /se/grid/node/owner/:id`,
   `POST/DELETE /se/grid/node/connection/:id`, `POST /se/grid/node/drain` and `GET /se/grid/node/status`.
   Protected ones check the `X-REGISTRATION-SECRET` header.
4. **Sessions:** `POST /se/grid/node/session` carries a `CreateSessionRequest`. The plugin creates the
   session by calling Appium's own `POST /session` on loopback, and answers with the W3C response plus a
   Grid `Session` whose URI is `node-uri`. Later commands go from the Grid's router straight to `node-uri`.
5. **Slot tracking:** sessions that end inside Appium (quit, idle timeout, a quit that bypassed the Grid)
   are detected by reading Appium's in-process session table. No commands are sent, so
   `newCommandTimeout` is not reset. The Grid is told with a `session-closed` event, right after a quit and
   otherwise within 5 seconds.
6. **BiDi and drain:** see [BiDi](bidi.md) and [Draining](draining.md).
