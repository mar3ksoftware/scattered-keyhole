import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    // livekit-client ships as a single pre-bundled 1.49 MB ESM file that
    // exceeds the 500 kB chunk warning no matter how it is grouped. The
    // published TypeScript source (same version, in "files") lets rolldown
    // tree-shake it down to what Room actually uses.
    // Exact match only: a string alias would also swallow the
    // `livekit-client/e2ee-worker` subpath export and mangle its entry.
    alias: [
      {
        find: /^livekit-client$/,
        replacement: fileURLToPath(
          new URL('./node_modules/livekit-client/src/index.ts', import.meta.url),
        ),
      },
    ],
  },
  build: {
    // Keep every emitted chunk under the 500 kB warning threshold by
    // splitting heavy vendors out of the entry graph instead of raising
    // the limit.
    rolldownOptions: {
      output: {
        codeSplitting: {
          // Pull only the matching modules into each group; otherwise
          // livekit-client's dependency tree is dragged along with it.
          includeDependenciesRecursively: false,
          groups: [
            { name: 'vendor-react', test: /node_modules[\\/]react(-dom)?[\\/]/ },
            { name: 'vendor-socket', test: /node_modules[\\/]socket\.io/ },
            { name: 'vendor-livekit', test: /node_modules[\\/]livekit-client[\\/]/ },
            {
              name: 'vendor-livekit-protocol',
              test: /node_modules[\\/]@livekit[\\/]protocol[\\/]/,
            },
          ],
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/socket.io': {
        target: 'http://localhost:3000',
        ws: true,
      },
      '/media': {
        target: 'http://localhost:3000',
      },
      '/avatar': {
        target: 'http://localhost:3000',
      },
    },
  },
});
