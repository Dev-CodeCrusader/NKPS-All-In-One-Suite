export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

/** "05 Dec 2026, 10:30 am" in the given time zone (the branch's; India by default). */
export function formatDateTime(iso: string, timeZone: string = DEFAULT_TIMEZONE): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(iso));
}

export function formatDate(iso: string, timeZone: string = DEFAULT_TIMEZONE): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(iso));
}

/** What the wall clock reads in `timeZone` at this instant, expressed as if it were UTC (for offset maths). */
function wallClockAsUtc(ms: number, timeZone: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  );
  return Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second),
  );
}

/**
 * Turn what someone typed into a date-time box (“2026-12-05T10:00”) into the real instant it means in `timeZone`,
 * regardless of the time zone of the device they are typing on. Returns an ISO string (UTC).
 */
export function zonedInputToIso(local: string, timeZone: string = DEFAULT_TIMEZONE): string {
  const naive = Date.parse(`${local.length === 16 ? `${local}:00` : local}Z`);
  if (Number.isNaN(naive)) throw new Error('That date and time is not valid.');
  let utc = naive - (wallClockAsUtc(naive, timeZone) - naive);
  utc = naive - (wallClockAsUtc(utc, timeZone) - utc); // second pass settles daylight-saving edges
  return new Date(utc).toISOString();
}
