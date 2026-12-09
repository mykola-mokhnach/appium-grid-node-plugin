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
| `hub` | `http://localhost:4444` | Grid hub/router (event bus host is derived from it) |
| `node-uri` | `http://<host>:<port><base-path>` | URL the Grid uses to reach this server |
| `stereotypes` | required | One Grid slot per item (capabilities the slot advertises) |
| `heartbeat-period` | `30` | Seconds |
| `registration-secret` | none | Must match the Grid's `--registration-secret` |
| `publish-port` / `subscribe-port` | `4442` / `4443` | Hub event bus ports |

Each option has a `GRID_NODE_*` env fallback (`HUB`, `URI`, `STEREOTYPES`, `SECRET`).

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
   reported with a `session-closed` event.

## Known gaps / open questions

- Drain (`/se/grid/node/drain`) is implemented but not verified end-to-end.
- No Grid-side websocket proxying checked (BiDi/CDP through the Router).
- `/status` is extended by wrapping `res.send` in the server's `frontRouter`; a first-class
  Appium hook for contributing to `/status` would be cleaner.
- Grid dependency: the protocol is internal to Selenium and may change between Grid releases.
- Only the in-memory event bus (hub/standalone ports) is supported; no Redis/JDBC session map variants tested.
- Dynamic stereotypes (e.g. from connected devices) are not supported yet.
