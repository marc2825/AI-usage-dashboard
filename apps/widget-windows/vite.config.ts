import { defineConfig } from 'vite';

// Tauri expects a fixed port in dev and static files in dist/.
export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { outDir: 'dist', target: 'es2022', emptyOutDir: true },
  test: { environment: 'node' },
} as never);
