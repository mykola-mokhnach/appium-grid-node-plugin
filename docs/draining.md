# Draining a node

Draining takes a node out of rotation without interrupting running sessions, for example before
restarting the machine.

Ask the Grid to drain the node by its id (listed in `http://<hub>:4444/status`):

```bash
curl -X POST "http://<hub>:4444/se/grid/distributor/node/<node-id>/drain" \
  -H "X-REGISTRATION-SECRET: <secret>"
```

Send the header with an empty value if the Grid has no registration secret; a missing header is rejected.

Then:

1. The node reports `DRAINING`, and the Grid stops sending it new sessions.
2. Running sessions continue as usual.
3. When the last session ends, the node tells the Grid, which removes it.

Appium itself keeps running afterwards, so stop or restart it yourself. A drained node stays drained
until Appium is restarted.
