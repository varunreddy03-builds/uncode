// Single-process entry point: one HTTP server on 127.0.0.1 that answers /api/* with the
// bundled toolchain engine (server/api.ts) and everything else with the built Next.js UI.
import { createServer } from 'node:http';
import next from 'next';
import { handleApi, initServer, shutdownSessions } from '../server/api.ts';

const port = Number(process.env.PORT) || 3000;
const host = '127.0.0.1';

const app = next({ dev: false, dir: import.meta.dirname });
const handle = app.getRequestHandler();
await app.prepare();
initServer();

const server = createServer(async (req, res) => {
  try {
    if (await handleApi(req, res)) return;
  } catch (e) {
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(e?.message ?? e) }));
    return;
  }
  handle(req, res);
});

server.listen(port, host, () => {
  console.log(`UNCODE is running at http://${host}:${port}`);
});

const shutdown = () => {
  shutdownSessions();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
