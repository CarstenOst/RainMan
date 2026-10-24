import { defineConfig } from 'vitest/config';

export default defineConfig({
  // relative asset paths: works at <user>.github.io/<any-repo-name>/ and on a custom domain
  base: './',
  build: {
    target: 'es2022',
    sourcemap: true,
    // MapLibre alone is ~1 MB minified; keep it in its own long-lived chunk
    chunkSizeWarningLimit: 1100,
    rolldownOptions: {
      output: { codeSplitting: { groups: [{ name: 'maplibre', test: /node_modules[\\/]maplibre-gl/ }] } },
    },
  },
  worker: { format: 'es' },
  test: { environment: 'node' },
});
