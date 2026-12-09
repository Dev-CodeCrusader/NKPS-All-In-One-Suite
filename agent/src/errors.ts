/** Throw from a job handler when trying again cannot help (bad input, file missing). The job fails at once. */
export class PermanentError extends Error {
  override name = 'PermanentError';
}

/** The portal refused this agent: revoked by IT Admin, or its credential is no longer valid. Retrying will not help. */
export class AgentRejectedError extends Error {
  override name = 'AgentRejectedError';
  constructor(
    public readonly reason: 'revoked' | 'unauthorized',
    message?: string,
  ) {
    super(
      message ??
        (reason === 'revoked' ? 'This agent was revoked by IT Admin.' : 'This agent is not registered.'),
    );
  }
}

/** No answer from the cloud (offline, DNS, timeout, server busy). Retrying later is the right response. */
export class CloudUnavailableError extends Error {
  override name = 'CloudUnavailableError';
}

/** The cloud answered with an error about this request (not a network problem). */
export class CloudError extends Error {
  override name = 'CloudError';
  constructor(
    message: string,
    public readonly code?: string,
  ) {
    super(message);
  }
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
