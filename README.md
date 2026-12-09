# appium-grid-node-plugin

Appium plugin that registers the server as a **native Selenium Grid 4 node**, so the separate
Grid relay process (and its `config.toml`) is no longer needed.
Background: [appium/appium#17984](https://github.com/appium/appium/issues/17984).

> Status: spike. Verified against `selenium-server` 4.54.0 (hub mode) + Appium 4.1 + fake driver.

## Usage

```bash
appium plugin install --source=npm appium-grid-node-plugin
appium --use-plugins=grid-node --config appium.json
```

```json
{
  "server": {
    "use-plugins": ["grid-node"],
    "plugin": {
      "grid-node": {
        "hub": "http://grid-host:4444",
        "node-uri": "http://this-host:4723",
        "stereotypes": [{"platformName": "Android", "appium:automationName": "UiAutomator2"}]
      }
    }
  }
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `hub` | `http://localhost:4444` | Grid hub/router |
| `grid-url` | `hub` | Grid URL as seen by clients; BiDi `webSocketUrl` is rewritten to it |
| `event-bus` | `hub` host | Host of the Grid event bus, if it runs separately (distributed Grid) |
| `node-uri` | `http(s)://<host>:<port><base-path>` | URL the Grid uses to reach this server |
| `stereotypes` | required unless `stereotypes-file` | One Grid slot per item (capabilities the slot advertises) |
| `stereotypes-file` | none | JSON array of stereotypes, re-read every 5s; see below |
| `heartbeat-period` | `30` | Seconds |
| `registration-secret` | none | Must match the Grid's `--registration-secret` |
| `publish-port` / `subscribe-port` | `4442` / `4443` | Event bus ports |

Env fallbacks: `GRID_NODE_HUB`, `GRID_NODE_GRID_URL`, `GRID_NODE_EVENT_BUS`, `GRID_NODE_URI`,
`GRID_NODE_STEREOTYPES` (JSON), `GRID_NODE_STEREOTYPES_FILE`, `GRID_NODE_SECRET`.

### Dynamic stereotypes

With `stereotypes-file`, slots follow the file while Appium runs (for example written by a device
monitor). New entries become slots, removed ones are dropped once idle (a busy slot stays until its session
ends), and the Grid is told right away. Unreadable, malformed or empty content is ignored.

## How it works

The Grid 4 node protocol is not documented; this was derived from the Selenium Java sources.

1. **Event bus (ZeroMQ pub/sub)**: the node connects a `SUB` socket to the hub's publish port
   (4442) and a `PUB` socket to its subscribe port (4443). A message is 4 frames:
   `event name`, `JSON-encoded secret`, `event UUID`, `JSON data`.
2. **Registration**: node fires `node-status` (a `NodeStatus` JSON) every 10s until the hub replies with
   `node-added` for its id; then `node-heartbeat` every `heartbeat-period`.
   The hub calls `GET /status` on the node and requires `value.node` (a `NodeStatus`) in it.
3. **HTTP endpoints the hub calls on the node** (mounted under the Appium base path):
   `GET /status` (Appium's response + `registered`/`node`), `GET /readyz`,
   `POST/GET/DELETE /se/grid/node/session[/:id]`, `GET /se/grid/node/owner/:id`,
   `POST/DELETE /se/grid/node/connection/:id`, `POST /se/grid/node/drain`, `GET /se/grid/node/status`.
   Protected ones check the `X-REGISTRATION-SECRET` header.
4. **Sessions**: `POST /se/grid/node/session` receives a `CreateSessionRequest`; the plugin creates
   the session by calling the local Appium `POST /session`, and answers with the base64 W3C response plus a
   Grid `Session` (uri = `node-uri`). Later commands go from the Router straight to `node-uri`.
5. **Slot tracking**: session end (quit, idle timeout, direct quit bypassing the Grid) is detected by
   reading Appium's in-process session table (no commands sent, so `newCommandTimeout` is not reset) and
   reported with a `session-closed` event, right after a quit and otherwise within 5s.
6. **BiDi**: `webSocketUrl` is rewritten to `<grid-url>/session/:id/se/bidi`; the node serves that path
   for the Router and relays it to the session's BiDi endpoint on Appium.
7. **Drain**: `POST /se/grid/distributor/node/:id/drain` on the Grid marks the node `DRAINING`; it refuses new
   sessions and tells the Grid when the last one ends. Appium itself keeps running.

## Verified

Against `selenium-server` 4.54.0 with Appium 4.1 and the fake driver:

- hub mode, and a fully distributed Grid (separate event-bus, sessions, queue, distributor, router) with a
  registration secret
- registration, session create/commands/quit, queueing when slots are full, slot release on quit,
  idle timeout and direct quit
- BiDi commands through the Grid, drain with an active session, dynamic stereotypes

## Known gaps

- The session map backend (Redis, JDBC) is not tested. The node never talks to it, so it should be
  transparent, but it was not exercised.
- CDP (`/se/cdp`) is not relayed; Appium drivers do not advertise `se:cdp`.
- `/status` is extended by wrapping `res.send` in the server's `frontRouter`; a first-class
  Appium hook for contributing to `/status` would be cleaner.
- The node protocol is internal to Selenium and may change between Grid releases.
- Node shutdown does not wait for the last events to be flushed to the hub.
