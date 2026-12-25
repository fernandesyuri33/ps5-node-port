// Example: one application's vitest settings for the console. The names
// (`app`, `@scope/lib-a`, the paths) are placeholders; the shape is what
// ran.
//
// It is the application's own config without the two Nx plugins (Nx has
// a native part that the console cannot load). The plugin that read the
// path aliases from tsconfig.base.json is replaced by the same aliases
// written out.
//
// The pool is chosen on the command line (--pool=threads): the default
// pool starts processes, which the console refuses.
import { resolve } from 'node:path';
import { configDefaults, defineConfig } from 'vitest/config';

const here = (p: string) => resolve(import.meta.dirname, p);

export default defineConfig({
  root: here('apps/app'),
  resolve: {
    alias: [
      { find: /^@scope\/lib-a$/, replacement: here('libs/lib-a/src/index.ts') },
      { find: /^@scope\/lib-b$/, replacement: here('libs/lib-b/src/index.ts') },
    ],
  },
  test: {
    name: 'app',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: [...configDefaults.exclude],
    reporters: ['default'],
    // vitest starts its test threads with this list, not with the
    // options Node itself was started with, so a --require on the
    // command line does not reach them. On the console PS5_PRELOAD
    // names a copy of ../../cli/console/tmpdir-preload.cjs.
    execArgv: process.env.PS5_PRELOAD ? ['--require', process.env.PS5_PRELOAD] : [],
  },
});
