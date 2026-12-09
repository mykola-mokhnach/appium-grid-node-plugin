# Configuration

Options go under `server.plugin.grid-node` in the Appium config file, and the plugin must be
activated with `use-plugins`:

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
| `hub` | `http://localhost:4444` | Grid hub (or router in a distributed Grid) |
| `grid-url` | value of `hub` | Grid URL as seen by clients; used to rewrite the BiDi `webSocketUrl` ([BiDi](bidi.md)) |
| `event-bus` | host of `hub` | Host of the Grid event bus, if it runs separately ([Grid setup](grid-setup.md)) |
| `publish-port` | `4442` | Event bus publish port |
| `subscribe-port` | `4443` | Event bus subscribe port |
| `node-uri` | `http(s)://<host>:<port><base-path>` | URL the Grid uses to reach this server. Set it when the machine name is not resolvable from the Grid |
| `stereotypes` | required unless `stereotypes-file` | One Grid slot per item ([Stereotypes](stereotypes.md)) |
| `stereotypes-file` | none | JSON file with the stereotypes, re-read while running |
| `heartbeat-period` | `30` | Seconds between heartbeats |
| `registration-secret` | none | Must match the Grid's `--registration-secret` |

The advertised host is the `--address` value, or the machine's hostname when Appium listens on all
interfaces. `https` is used for `node-uri` when Appium runs with TLS.

## Environment variables

Each of these is used when the matching option is not set:

| Variable | Option |
| --- | --- |
| `GRID_NODE_HUB` | `hub` |
| `GRID_NODE_GRID_URL` | `grid-url` |
| `GRID_NODE_EVENT_BUS` | `event-bus` |
| `GRID_NODE_URI` | `node-uri` |
| `GRID_NODE_STEREOTYPES` | `stereotypes` (a JSON array) |
| `GRID_NODE_STEREOTYPES_FILE` | `stereotypes-file` |
| `GRID_NODE_SECRET` | `registration-secret` |

`heartbeat-period`, `publish-port` and `subscribe-port` can only be set in the config file.
