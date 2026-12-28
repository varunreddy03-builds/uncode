import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));

export default {
  turbopack: { root },
  outputFileTracingRoot: root,
  rewrites: async () => [{ source: '/api/:path*', destination: 'http://127.0.0.1:4000/:path*' }],
  experimental: { proxyTimeout: 120000 },
};
