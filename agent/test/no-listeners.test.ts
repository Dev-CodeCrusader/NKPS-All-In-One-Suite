import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The agent connects outward only (PLAN 8.2): no ports opened on the school network. This keeps it that way.
const FORBIDDEN = [
  /\.listen\s*\(/,
  /createServer\s*\(/,
  /from ['"]node:(net|dgram|http2|tls|http|https)['"]/,
  /require\(['"](net|dgram|http|https)['"]\)/,
  /WebSocketServer/,
  /\bnew\s+Server\s*\(/,
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('the agent opens no ports', () => {
  it('has no server, listener or raw socket code in its own sources', () => {
    const hits: string[] = [];
    for (const file of sources(join(__dirname, '../src'))) {
      const text = readFileSync(file, 'utf8');
      for (const re of FORBIDDEN) if (re.test(text)) hits.push(`${file}: ${re}`);
    }
    expect(hits).toEqual([]);
  });
});
