// SPDX-License-Identifier: MIT
// Which npm packages a source file asks for. A regular expression, not a
// parser: a match inside a comment or a string only adds a name that is
// then looked up and, if it is not installed, left out.
import { builtinModules } from 'node:module';

const BUILTIN = new Set(builtinModules);

const PATTERNS = [
  // import x from 'p'; export { y } from 'p'; `import type` is skipped below
  /\b(?:import|export)\s+(type\s+)?[^'"`;()]*?\bfrom\s*['"]([^'"\n]+)['"]/g,
  // import 'p'
  /\bimport\s*()['"]([^'"\n]+)['"]/g,
  // import('p'), require('p'), vi.mock('p'), vi.importActual<T>('p'), ...
  /\b(?:import|require|require\.resolve|(?:vi|vitest|jest)\.(?:mock|doMock|unmock|doUnmock|importActual|importMock|requireActual|requireMock))\s*(?:<[^>]*>)?\(\s*()['"]([^'"\n]+)['"]/g,
];

/** The package a specifier names, or null when it is not a package. */
export function packageName(specifier) {
  if (/^[./#]/.test(specifier) || /^[a-z][a-z0-9+.-]*:/i.test(specifier)) return null;
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  if (BUILTIN.has(name) || BUILTIN.has(specifier)) return null;
  if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i.test(name)) return null;
  return name;
}

/** The specifiers a source text imports, type-only imports left out. */
export function scanImports(text) {
  const found = new Set();
  for (const pattern of PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text))) {
      if (!match[1]) found.add(match[2]);
    }
  }
  return found;
}
