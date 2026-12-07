#!/usr/bin/env node
// CLAUDE.md house rule: text people read uses proper apostrophes and quotation marks (’ “ ”), never straight ones.
// Scans user-facing source for a straight apostrophe inside a word (don't) and straight double quotes in JSX text.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const roots = ['apps/web/src', 'workers/files/src', 'supabase/functions'];
const skip = /(\.test\.|node_modules|\.d\.ts$)/;
const problems = [];

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (skip.test(path)) continue;
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(ts|tsx)$/.test(name)) check(path);
  }
}

function check(path) {
  readFileSync(path, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      const t = line.trim();
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return; // comments are for developers
      const code = line.replace(/\/\*.*?\*\//g, '').replace(/\s\/\/.*$/, '');
      if (/[A-Za-z]'[A-Za-z]/.test(code))
        problems.push([path, i + 1, 'straight apostrophe inside a word; use ’']);
      if (/>[^<>{}=;()]*[A-Za-z][^<>{}=;()]*"[^<>{}]*</.test(code))
        problems.push([path, i + 1, 'straight double quote in text; use “ ”']);
    });
}

for (const r of roots) walk(join(root, r));
if (problems.length) {
  for (const [file, line, why] of problems) console.error(`${relative(root, file)}:${line}  ${why}`);
  process.exit(1);
}
console.log('typography OK: no straight quotes in user-facing text');
