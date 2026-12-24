import { expect, it } from 'vitest';
import { countWords, slug } from '../src/text';

it('makes a slug', () => { expect(slug('Olá, Mundo Açaí!')).toBe('ola-mundo-acai'); });
it('counts words', () => { expect(countWords('a b a').get('a')).toBe(2); });
it('matches a snapshot', () => { expect({ slug: slug('Two Words') }).toMatchInlineSnapshot(`
  {
    "slug": "two-words",
  }
`); });
