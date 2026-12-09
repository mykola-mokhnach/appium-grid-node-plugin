# Stereotypes and slots

A **stereotype** is the set of capabilities a Grid slot advertises. The node exposes one slot per
stereotype, and each slot can host one session at a time. Two identical stereotypes give two
parallel sessions.

```json
"stereotypes": [
  {"platformName": "Android", "appium:automationName": "UiAutomator2", "appium:udid": "emulator-5554"},
  {"platformName": "Android", "appium:automationName": "UiAutomator2", "appium:udid": "emulator-5556"}
]
```

## Matching

The Grid routes a session request to a node whose stereotype matches the requested capabilities.
The node then picks the first free slot where every capability of the stereotype equals the requested one:

- `platformName` is compared case-insensitively
- stereotype capabilities missing from the request are ignored
- if no free slot matches, session creation fails with `session not created`

Put anything that must be pinned to a particular device (such as `appium:udid`) into the
stereotype, so a request for that device cannot land on another slot.

## Dynamic stereotypes

Use `stereotypes-file` when the set of devices changes while Appium runs, for example when a
device monitor writes the file:

```json
{"stereotypes-file": "/etc/appium/stereotypes.json"}
```

The file is a JSON array in the same format as `stereotypes`, and is checked every 5 seconds.

- New entries become slots, and the Grid is told right away.
- Removed entries are dropped once idle. A slot with a running session stays until that session ends.
- Content that is missing, malformed or empty is ignored, so a bad edit cannot empty the node.

The file is also read at startup, and takes precedence over `stereotypes` when both are given.
