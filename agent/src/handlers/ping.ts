import { hostname } from 'node:os';
import type { Handler } from '../registry';

/** Proves the whole loop works: portal, database, agent, and back. Also reports a few health numbers. */
export const ping: Handler = async (payload, ctx) => {
  const sentAt =
    typeof payload === 'object' && payload !== null ? (payload as { sent_at?: unknown }).sent_at : undefined;
  return {
    pong: true,
    received_at: new Date().toISOString(),
    echo_sent_at: typeof sentAt === 'string' ? sentAt : null,
    agent_version: ctx.agent.version,
    hostname: hostname(),
    node: process.version,
    uptime_seconds: Math.round(process.uptime()),
    memory_mb: Math.round(process.memoryUsage().rss / 1048576),
  };
};
