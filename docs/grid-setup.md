# Grid setup

The plugin works with a stock Selenium Grid 4 (verified with 4.54.0). It needs no relay
process and no extra Grid configuration besides the registration secret, if one is used.

## Hub mode

Start the hub:

```bash
java -jar selenium-server-4.54.0.jar hub
```

Then start Appium with the plugin. It connects to the event bus on the hub host (ports `4442` and
`4443`) and registers itself. Check the result at `http://<hub>:4444/status`, which lists the node
and its slots.

## Distributed Grid

When the Grid components run as separate processes, point `hub` at the **router**, and set
`event-bus` if the event bus runs on another host:

```json
{
  "hub": "http://router-host:4444",
  "event-bus": "eventbus-host"
}
```

The event bus must publish on `4442` and accept on `4443`, or you need to set `publish-port` and
`subscribe-port` to match:

```bash
java -jar selenium-server.jar event-bus --publish-events 'tcp://*:4442' --subscribe-events 'tcp://*:4443' --port 5557
```

## Registration secret

If the Grid is started with `--registration-secret`, set the same value as `registration-secret`.
The node then rejects calls to its `/se/grid/node/*` endpoints that lack the secret, and ignores
event bus messages signed with a different one.

## Reachability

The Grid must be able to reach the node at `node-uri` (HTTP, and websocket for BiDi), and the
node must be able to reach the event bus ports. If the node's hostname does not resolve from the Grid,
set `node-uri` explicitly.
