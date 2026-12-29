import { createServer, createConnection, type Socket } from 'node:net';

/**
 * Single-connection, loopback-only fault injector for a disposable PostgreSQL
 * CI service. Never use with TLS, production or shared databases.
 * It forwards opaque bytes; it does not parse, log or retain payloads.
 */
export async function startCiCommitResponseProxy(databaseName: string, upstreamPort = 5432) {
  if (process.env.CI !== 'true' || process.env.NODE_ENV === 'production' ||
      !/^rp_upload_ci_[0-9a-f]{12}$/.test(databaseName) ||
      !Number.isInteger(upstreamPort) || upstreamPort < 1024 || upstreamPort > 65535) {
    throw new Error('Disposable local CI database required for response fault injection');
  }
  let accepted = false;
  let armed = false;
  let withheldBytes = 0;
  let downstream: Socket | undefined;
  let upstream: Socket | undefined;
  const disconnect = () => {
    downstream?.destroy();
    upstream?.destroy();
  };
  const server = createServer(client => {
    if (accepted) { client.destroy(); return; }
    accepted = true;
    downstream = client;
    const target = createConnection({ host: '127.0.0.1', port: upstreamPort });
    upstream = target;
    client.on('error', disconnect);
    target.on('error', disconnect);
    client.on('close', disconnect);
    target.on('close', disconnect);
    client.pipe(target);
    target.on('data', chunk => {
      if (armed) {
        // Do not keep contents. Count only bytes suppressed after arming.
        withheldBytes += chunk.length;
      } else if (!client.destroyed) {
        client.write(chunk);
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      server.on('error', disconnect);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    disconnect();
    server.close();
    throw new Error('Local proxy address unavailable');
  }
  return {
    port: address.port,
    arm() {
      if (!accepted || armed || !downstream || downstream.destroyed ||
          !upstream || upstream.destroyed) {
        throw new Error('Local proxy not ready for one-shot response suppression');
      }
      armed = true;
    },
    withheldBytes: () => withheldBytes,
    disconnect,
    async close() {
      disconnect();
      await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    },
  };
}
