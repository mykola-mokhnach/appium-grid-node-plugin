import http from 'node:http';
import https from 'node:https';

/** Minimal loopback HTTP call; TLS certificates are not verified since the target is this very server. */
export function request(url: string, method: string, body?: unknown): Promise<{status: number; body: string}> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const lib = url.startsWith('https:') ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      url,
      {method, headers: payload ? {'content-type': 'application/json'} : {}, rejectUnauthorized: false},
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString()}));
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}
