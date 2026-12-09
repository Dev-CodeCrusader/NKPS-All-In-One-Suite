/** Plain MAJOR.MINOR.PATCH versions only. Pre-release tags are never installed automatically. */
const V = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;

export function parseVersion(v: string): [number, number, number] | null {
  const m = V.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
export function isVersion(v: unknown): v is string {
  return typeof v === 'string' && V.test(v);
}
/** Negative if a < b, 0 if equal, positive if a > b. Versions that do not parse sort lowest. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return (pa[i] as number) - (pb[i] as number);
  return 0;
}
