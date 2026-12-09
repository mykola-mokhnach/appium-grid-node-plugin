/** JSON schema of the plugin args (`appium.schema` in package.json). */
const schema = {
  type: 'object',
  title: 'Grid Node Plugin Configuration',
  description: 'Registers this Appium server as a Selenium Grid 4 node',
  properties: {
    hub: {type: 'string', description: 'Grid hub/router URL, e.g. http://localhost:4444'},
    'event-bus': {
      type: 'string',
      description: 'Host of the Grid event bus when it differs from the hub host (distributed Grid)',
    },
    'grid-url': {
      type: 'string',
      description: 'Grid URL as seen by clients; BiDi websocket URLs are rewritten to it (defaults to hub)',
    },
    'node-uri': {
      type: 'string',
      description: 'URL the Grid uses to reach this server (defaults to http://<host>:<port><base-path>)',
    },
    stereotypes: {
      type: 'array',
      items: {type: 'object'},
      description: 'One Grid slot per item; each item is the capabilities this slot advertises',
    },
    'stereotypes-file': {
      type: 'string',
      description: 'JSON file with the stereotypes array; changes are picked up while the server runs',
    },
    'heartbeat-period': {type: 'integer', minimum: 1, description: 'Heartbeat period in seconds (default 30)'},
    'registration-secret': {type: 'string', description: 'Grid registration secret (default: none)'},
    'publish-port': {type: 'integer', description: 'Hub event bus publish port (default 4442)'},
    'subscribe-port': {type: 'integer', description: 'Hub event bus subscribe port (default 4443)'},
  },
  additionalProperties: false,
} as const;

export default schema;
