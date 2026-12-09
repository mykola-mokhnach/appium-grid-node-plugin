# @appium/grid-node-plugin

Appium plugin that registers the server as a **native Selenium Grid 4 node**, so the separate
Grid relay process (and its `config.toml`) is no longer needed.
Background: [appium/appium#17984](https://github.com/appium/appium/issues/17984).

> Status: spike. Verified against `selenium-server` 4.54.0 with Appium 4.0 and 4.1; see [limitations](docs/limitations.md).

## Quick start

```bash
appium plugin install --source=npm @appium/grid-node-plugin
appium --use-plugins=grid-node --config appium.json
```

```json
{
  "server": {
    "use-plugins": ["grid-node"],
    "plugin": {
      "grid-node": {
        "hub": "http://grid-host:4444",
        "stereotypes": [{"platformName": "Android", "appium:automationName": "UiAutomator2"}]
      }
    }
  }
}
```

Each stereotype becomes one Grid slot, and sessions requested through the Grid start on this server.

## Documentation

- [Configuration](docs/configuration.md): all options and environment variables
- [Stereotypes and slots](docs/stereotypes.md): slot matching and dynamic stereotypes
- [Grid setup](docs/grid-setup.md): hub and distributed Grids, registration secret
- [BiDi through the Grid](docs/bidi.md)
- [Draining a node](docs/draining.md)
- [How it works](docs/how-it-works.md): how the plugin implements a node
- [Grid node protocol](docs/grid-node-protocol.md): reference for the (undocumented) Grid 4 node protocol
- [Verification and limitations](docs/limitations.md)
