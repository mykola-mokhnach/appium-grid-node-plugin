# Selenium Grid 4 node protocol

Selenium does not document how a node talks to the Grid. This is a reference reconstructed from the
Selenium Java sources (4.54.0: `java/src/org/openqa/selenium/grid/{node,data,distributor,events}`) and
checked against a real 4.54.0 hub with a non-Java node, which is what this plugin is. It is not an
official specification and may change between Grid releases.

A node talks to the Grid over two channels. Clients never use either; they only talk to the Router.

- **Event bus** (ZeroMQ): the node announces itself and reports state. Node to Grid, fire and forget.
- **HTTP**: the Grid calls the node to create sessions, check health and so on. Grid to node.

## Event bus

### Transport

The hub's event bus binds two sockets: an `XPUB` on `4442` (the hub *publishes* here) and an `XSUB` on
`4443` (the hub *subscribes* here). A node therefore connects:

| Node socket | Connects to | Purpose |
| --- | --- | --- |
| `SUB` (subscribe to everything) | hub `:4442` | receive events |
| `PUB` | hub `:4443` | send events |

In a distributed Grid these are the ports of the standalone `event-bus` process.

### Message format

Every message has four frames, all UTF-8:

| # | Frame | Content |
| --- | --- | --- |
| 1 | event name | e.g. `node-status` |
| 2 | secret | the registration secret as a JSON string, `""` when none is set |
| 3 | event id | a random UUID |
| 4 | data | the event payload as JSON |

Receivers ignore events they have no listener for, drop events whose secret does not match, and
deduplicate by event id (the last 128 ids). A rejected event is answered with a
`selenium-rejected-event` message.

### Events

| Event | Direction | Payload | Meaning |
| --- | --- | --- | --- |
| `node-status` | node to Grid | `NodeStatus` | Register, or replace the Grid's view of the node (including slots) |
| `node-heartbeat` | node to Grid | `NodeStatus` | Liveness. An unknown node is registered from it |
| `node-added` | Grid to node | node id (UUID string) | The Grid has registered the node |
| `node-removed` | node to Grid | `NodeStatus` | The node is going away |
| `node-drain-started` | node to Grid | node id | The node began draining |
| `node-drain-complete` | node to Grid | node id | Draining finished; the Grid removes the node |
| `session-closed` | node to Grid | `SessionClosedData` | A session ended; the Grid frees the slot |

## Data types

### NodeStatus

```json
{
  "nodeId": "2eec86fe-c3ac-4695-a5be-8addccf637c8",
  "externalUri": "http://192.168.0.10:4723",
  "maxSessions": 2,
  "slots": [],
  "availability": "UP",
  "heartbeatPeriod": 30000,
  "sessionTimeout": 300000,
  "version": "4.1.0",
  "osInfo": {"arch": "arm64", "name": "darwin", "version": "27.2.0"}
}
```

- `nodeId` is a UUID chosen by the node.
- `externalUri` is where the Grid reaches the node. It must be routable from every Grid component.
- `maxSessions` must be positive, so a node needs at least one slot.
- `availability` is `UP`, `DRAINING` or `DOWN`. The Grid only registers `UP` nodes.
- `heartbeatPeriod` and `sessionTimeout` are in milliseconds.

### Slot

```json
{
  "id": {"hostId": "<nodeId>", "id": "ab4a4e41-ee4b-424e-aed7-153a5c09f753"},
  "lastStarted": "1970-01-01T00:00:00Z",
  "session": null,
  "stereotype": {"platformName": "Fake", "appium:automationName": "Fake"}
}
```

- `id.hostId` is the node id; `id.id` is a UUID that identifies the slot.
- `lastStarted` is an ISO instant; `1970-01-01T00:00:00Z` means never.
- `session` is `null` for a free slot, otherwise a `Session`. A session must have a real id, so a session
  that is still being created should be reported as a free slot.
- `stereotype` is the capabilities the slot advertises. The Grid matches requests against it.

### Session

```json
{
  "sessionId": "dc0792e1-ebbf-44c8-8083-86142ce5aa35",
  "uri": "http://192.168.0.10:4723",
  "stereotype": {"platformName": "Fake"},
  "capabilities": {"platformName": "Fake"},
  "start": "2026-12-09T19:00:00.000Z"
}
```

`uri` is the node's address. After the session exists, the Router sends every request for it
to `<uri>/session/<id>/...`.

### SessionClosedData

```json
{
  "sessionId": "dc0792e1-ebbf-44c8-8083-86142ce5aa35",
  "reason": "QUIT_COMMAND",
  "nodeId": "<nodeId>",
  "nodeUri": "http://192.168.0.10:4723",
  "capabilities": {},
  "startTime": "2026-12-09T19:00:00.000Z",
  "endTime": "2026-12-09T19:05:00.000Z"
}
```

`sessionId`, `reason` and `endTime` are required. `reason` is `QUIT_COMMAND`, `TIMEOUT`,
`NODE_REMOVED` or `NODE_RESTARTED`. This plugin sends `QUIT_COMMAND` for a session that received a quit and
`TIMEOUT` for any other end, such as an idle timeout.

## Registration and liveness

1. The node starts its HTTP server first, because the Grid calls it immediately.
2. The node sends `node-status` every 10 seconds until it is acknowledged. A message can be lost
   (ZeroMQ drops messages sent before the connection is established), so retrying is required.
3. On a `node-status` for an unknown, `UP` node, the Grid builds a remote node from `externalUri`, calls
   `GET /status` on it, and replies with `node-added` carrying the node id.
4. On `node-added` for its own id, the node considers itself registered and stops sending `node-status`.
5. The node then sends `node-heartbeat` every `heartbeatPeriod`.

The Grid tracks liveness two ways:

- **Heartbeats:** a node not heard from for 2 x `heartbeatPeriod` becomes `DOWN`, and is removed once it has been
  `DOWN` for 4 x `heartbeatPeriod`.
- **Health checks:** the distributor calls `GET /status` on every node (every 120 seconds by default)
  and reads `value.node.availability`. A node that stays unhealthy is removed.

A later `node-status` for a known node replaces the Grid's view of it, **including its slots**. Sending
one is how a node adds or removes slots at runtime.

## HTTP endpoints the Grid calls on the node

These are relative to the node's `externalUri` (so under Appium's base path, if one is set).

| Method and path | Secret | Response |
| --- | --- | --- |
| `GET /status` | no | `{"value": {"ready": bool, "message": str, "registered": bool, "node": NodeStatus}}` |
| `GET /readyz` | no | `200` when the node has a free slot, `503` otherwise (plain text) |
| `GET /se/grid/node/status` | no | a bare `NodeStatus` (not wrapped in `value`) |
| `POST /se/grid/node/session` | yes | see below |
| `GET /se/grid/node/session/{id}` | yes | `{"value": Session}`, or `{"value": null}` |
| `DELETE /se/grid/node/session/{id}` | yes | `200`, empty body |
| `GET /se/grid/node/owner/{id}` | yes | `{"value": true}` if the session runs on this node |
| `POST /se/grid/node/connection/{id}` | yes | `{"value": true}` if another websocket connection is allowed |
| `DELETE /se/grid/node/connection/{id}` | yes | `200`; releases a connection |
| `POST /se/grid/node/drain` | yes | `200` if the node is now draining, `500` otherwise |

`/status` is the one that matters most: the Grid reads `value.node` from it, and a node whose `/status`
lacks that field never finishes registering. Appium's own `/status` has `value` but not `node`, so the plugin
adds it to the existing response.

### Secret

When a registration secret is configured, the Grid adds `X-REGISTRATION-SECRET: <secret>` to its calls.
The header is present even when the secret is empty. A node compares it with its own secret and answers
protected routes with:

```
HTTP 401
{"value": {"error": "unknown error", "message": "Unauthorized access attempted to ", "stacktrace": ""}}
```

### Creating a session

`POST /se/grid/node/session` body:

```json
{
  "downstreamDialects": ["W3C"],
  "desiredCapabilities": {"platformName": "Fake", "appium:app": "/tmp/x.app"},
  "metadata": {}
}
```

The capabilities are already merged into a flat map (no `alwaysMatch` or `firstMatch`), and the field is
`desiredCapabilities`. Success response:

```json
{
  "value": {
    "sessionResponse": {
      "downstreamEncodedResponse": "<base64 of the W3C new-session response body>",
      "session": {"sessionId": "...", "uri": "...", "stereotype": {}, "capabilities": {}, "start": "..."}
    }
  }
}
```

`downstreamEncodedResponse` is returned to the client as-is, so it must be the complete
`{"value": {"sessionId": ..., "capabilities": ...}}` body. Failure response (still HTTP 200):

```json
{"value": {"exception": {"error": "org.openqa.selenium.SessionNotCreatedException", "message": "..."}}}
```

`error` is a Java exception class name; the Grid turns it into the matching WebDriver error for the client.

### Commands

The node is not involved in command routing beyond being the session's `uri`. The Router forwards
`/session/{id}/...` requests there unchanged, including `DELETE /session/{id}`.

That has one consequence: **the Grid does not tell the node when a session ends, and does not free the slot
itself.** The node has to notice and send `session-closed`, otherwise the slot stays busy in the Grid.
The Java node does this when forwarding the quit; this plugin watches Appium's session table instead, so
timeouts are caught too.

### WebSockets

For BiDi, the Router opens a websocket to `<session uri>/session/{id}/se/bidi` and proxies frames to the
client. The node must serve that path and connect it to the browser/driver. Selenium's node does the same
for `/se/cdp` and `/se/vnc`. The `webSocketUrl` capability returned to the client must point at the
Grid, not the node.

## Draining

1. The client asks the Grid: `POST /se/grid/distributor/node/{nodeId}/drain` (needs the secret header, which may be empty).
2. The Grid calls `POST /se/grid/node/drain` on the node. The node answers `200` and reports
   availability `DRAINING`.
3. The node sends `node-drain-started`, and refuses new sessions. Running sessions continue.
4. When the last session ends, the node sends `node-drain-complete`. The Grid removes it.

The Java node exits after this. A node that keeps running must itself avoid re-registering.

## Pitfalls

- Requests to the Grid's own client API need `Content-Type: application/json; charset=utf-8`;
  without the charset the Router rejects them.
- The event bus names are from the hub's point of view: the node subscribes on the hub's *publish* port.
- Keep slot ids and the node id stable for the lifetime of the node.
- Do not report a half-created session in a slot; an empty `sessionId` confuses the Grid's model.
- Keep sending `node-status` until `node-added` arrives. Stopping after the first send loses the node when
  the message was dropped.
- Protected routes return `401` for a wrong or missing secret, but the secret-free routes must stay open or the
  Grid's health checks fail.
