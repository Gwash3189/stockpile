import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  // splitting is always enabled in tsdown, cannot be disabled
  sourcemap: true,
  // clean is true by default in tsdown
  treeshake: true,
  minify: false,
  outDir: 'dist',
  target: 'es2022',
  platform: 'node',
  skipNodeModulesBundle: true,
  external: ['knex'],
})
