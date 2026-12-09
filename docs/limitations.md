# Verification and limitations

## Verified

Against `selenium-server` 4.54.0 with Appium 4.0.0 and 4.1.0 (the minimum supported is 4.0.0) and the fake driver:

- hub mode, and a fully distributed Grid (separate event bus, sessions, queue, distributor and router)
  with a registration secret
- registration, session creation, commands and quit, queueing when all slots are busy
- slot release on quit, idle timeout and a quit sent directly to Appium
- BiDi commands through the Grid, drain with an active session, and dynamic stereotypes

## Known limitations

- The session map backend (Redis, JDBC) was not tested. The node never talks to it, so it should
  behave the same, but it was not exercised.
- CDP (`/se/cdp`) is not relayed; Appium drivers do not advertise `se:cdp`.
- `/status` and `/se/grid/node/status` need no secret (as on Grid's own node) and list running sessions with
  their capabilities, so anyone who can reach the Appium port can read them. Restrict network access to the node.
- `/status` is extended by wrapping the response in the server's `frontRouter`. An Appium hook for
  contributing to `/status` would be cleaner.
- The node protocol is internal to Selenium and may change between Grid releases.
- On shutdown the node does not wait for its last events to reach the hub.
- `zeromq` installs a native binary, so installing the plugin needs its prebuilt download to
  succeed, or a C++ toolchain as a fallback.
