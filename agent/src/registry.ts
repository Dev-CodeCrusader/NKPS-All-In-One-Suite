import type { Logger } from './log';

/** A job as the agent receives it from core.claim_agent_job. */
export type Job = {
  id: string;
  branch_id: string;
  type: string;
  payload: unknown;
  attempts: number;
  max_attempts: number;
  timeout_seconds: number;
  cancel_requested?: boolean;
};

export type HandlerContext = {
  job: Job;
  /** Aborts on timeout, on a cancel from the portal, and when the agent shuts down. Handlers should stop promptly. */
  signal: AbortSignal;
  log: Logger;
  agent: { version: string; hostname: string };
};
/** Returns the job's result (JSON, under 60 KB). Throw PermanentError when trying again cannot help. */
export type Handler = (payload: unknown, ctx: HandlerContext) => Promise<unknown>;

const TYPE = /^[a-z][a-z0-9_.]{1,60}$/;

export class HandlerRegistry {
  private readonly handlers = new Map<string, Handler>();
  register(type: string, fn: Handler): this {
    if (!TYPE.test(type)) throw new Error(`Invalid job type “${type}”.`);
    if (this.handlers.has(type)) throw new Error(`A handler for “${type}” is already registered.`);
    this.handlers.set(type, fn);
    return this;
  }
  get(type: string): Handler | undefined {
    return this.handlers.get(type);
  }
  types(): string[] {
    return [...this.handlers.keys()].sort();
  }
}

/** The registry the running agent uses. Later milestones call registerHandler('print.pdf', ...) from their own files. */
export const defaultRegistry = new HandlerRegistry();
export const registerHandler = (type: string, fn: Handler) => defaultRegistry.register(type, fn);
