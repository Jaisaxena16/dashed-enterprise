import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// The UI lives in web/. In development the Dashed server mounts Vite as middleware on port 4646,
// so there is only ever one port. `npm run build` writes the production bundle to dist/.
export default defineConfig({
  root: fileURLToPath(new URL('./web', import.meta.url)),
  publicDir: 'public',
  plugins: [react()],
  build: { outDir: fileURLToPath(new URL('./dist', import.meta.url)), emptyOutDir: true, chunkSizeWarningLimit: 2500, sourcemap: false },
  server: { host: '127.0.0.1', strictPort: true },
});
