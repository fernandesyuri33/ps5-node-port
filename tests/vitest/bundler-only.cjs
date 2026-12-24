// Loads the bundler's WebAssembly build alone and transforms one TypeScript file with it.
const t0 = performance.now();
console.log('max pages env', process.env.PS5_WASM_MAX_PAGES, 'cwd', process.cwd());
import('rolldown/experimental').then(async (m) => {
  console.log('loaded in ms', Math.round(performance.now() - t0), 'exports', Object.keys(m).filter((k) => /transform/i.test(k)).join(','));
  const t1 = performance.now();
  const fn = m.transformSync || m.transform;
  const out = await fn('a.ts', 'export const x: number = 1 as number; enum E { A, B } export { E };', {});
  console.log('transformed in ms', Math.round(performance.now() - t1), JSON.stringify(String(out.code).slice(0, 80)), 'errors', (out.errors || []).length);
  process.exit(0);
}).catch((e) => { console.log('FAILED', e && (e.stack || e.message)); process.exit(1); });
