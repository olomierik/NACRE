/**
 * Tiny, dependency-free syntax colouring for the short marketing/docs snippets we ship.
 * Not a general highlighter: strings, comments, a few keywords, numbers.
 */
export type TokenKind = 'plain' | 'string' | 'comment' | 'keyword' | 'number' | 'punct';
export interface Token {
  kind: TokenKind;
  text: string;
}

const KEYWORDS = new Set([
  'from',
  'import',
  'const',
  'await',
  'new',
  'async',
  'return',
  'let',
  'for',
  'of',
  'in',
  'print',
  'curl',
  'true',
  'false',
  'None',
  'True',
  'False',
]);

const TOKEN_RE =
  /(#.*$|\/\/.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][\w-]*)|([{}()[\],.:=\\])|(\s+)|(.)/g;

export function tokenizeLine(line: string): Token[] {
  const out: Token[] = [];
  for (const m of line.matchAll(TOKEN_RE)) {
    const [text, comment, str, num, word, punct] = m;
    if (comment) out.push({ kind: 'comment', text });
    else if (str) out.push({ kind: 'string', text });
    else if (num) out.push({ kind: 'number', text });
    else if (word) out.push({ kind: KEYWORDS.has(word) ? 'keyword' : 'plain', text });
    else if (punct) out.push({ kind: 'punct', text });
    else out.push({ kind: 'plain', text });
  }
  return out;
}
