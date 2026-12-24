// Root config for running several libraries of a workspace in one vitest
// run on the console. Each entry repeats the library's own settings,
// without plugins that have a native part (Nx's, for one).
//
// The pool is chosen on the command line (--pool=threads): a `pool` set
// here, at the root, is not inherited by the projects below, and the
// default pool starts processes, which the console refuses.
import { defineConfig } from 'vitest/config';

const lib = (name: string) => ({
  test: {
    name,
    root: `./libs/${name}`,
    globals: true,
    environment: 'node',
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
  },
});

export default defineConfig({
  test: {
    watch: false,
    reporters: ['default'],
    projects: [lib('lib-a'), lib('lib-b')],
  },
});
