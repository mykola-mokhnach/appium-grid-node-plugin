# BiDi through the Grid

When a client requests `webSocketUrl: true`, Appium returns a BiDi URL pointing at the Appium server
itself. With the plugin, that URL is rewritten to the Grid, so clients only need to reach the Grid:

```
ws://<grid-url>/session/<session-id>/se/bidi
```

The Grid's router connects to the node at the same path, and the plugin relays the connection to
the session's BiDi endpoint on Appium.

Set `grid-url` to the address your clients use for the Grid when it differs from `hub`, for
example when clients connect through a load balancer:

```json
{"hub": "http://router.internal:4444", "grid-url": "https://grid.example.com"}
```

`https` becomes `wss` in the rewritten URL. CDP (`/se/cdp`) is not relayed, since Appium drivers do not
advertise it.
