import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

export default defineConfig({
  root: fileURLToPath(new URL('./', import.meta.url)),
  plugins: [react()],
  resolve: { alias: [
    { find: /^next\/link$/, replacement: fileURLToPath(new URL('./editor-link.tsx', import.meta.url)) },
    { find: /^@\/app\/actions\/audio-studio-settings$/, replacement: fileURLToPath(new URL('./editor-preferences.ts', import.meta.url)) },
    { find: '@', replacement: fileURLToPath(new URL('../../src', import.meta.url)) },
  ] },
  css: { postcss: repositoryRoot },
  build: {
    outDir: fileURLToPath(new URL('../../build/audio-studio-benchmark', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: { input: {
      studio: fileURLToPath(new URL('./index.html', import.meta.url)),
      library: fileURLToPath(new URL('./library.html', import.meta.url)),
      recovery: fileURLToPath(new URL('./recovery.html', import.meta.url)),
      editor: fileURLToPath(new URL('./editor.html', import.meta.url)),
    } },
  },
  preview: { host: '127.0.0.1', port: 4178, strictPort: true },
});
