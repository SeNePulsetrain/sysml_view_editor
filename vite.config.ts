import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { normalizePath } from 'vite';

// Scope ignores to this checkout. A parent directory may itself be named sandbox.
const generated = ['./sandbox', './static/vendor'].map((path) =>
  normalizePath(fileURLToPath(new URL(path, import.meta.url))),
);
function ignoreGenerated(file: string) {
  const path = normalizePath(file);
  return generated.some(
    (directory) => path === directory || path.startsWith(directory + '/'),
  );
}
export default defineConfig({
  plugins: [react(), tailwindcss()],
  publicDir: 'static',
  // Generated engine sources, caches and captures are not app inputs.
  server: { watch: { ignored: [ignoreGenerated] } },
  resolve: {
    alias: { $lib: fileURLToPath(new URL('./src/lib', import.meta.url)) },
  },
  build: { outDir: 'build' },
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
