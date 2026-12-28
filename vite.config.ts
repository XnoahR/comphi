import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Tauri expects a fixed dev port and needs the dev server output to stay visible.
export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: '127.0.0.1',
  },
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    target: 'es2022',
    minify: false,
    sourcemap: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        panel: resolve(__dirname, 'panel.html'),
        settings: resolve(__dirname, 'settings.html'),
      },
    },
  },
});
