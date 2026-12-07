import { UserFacingError } from '../errors';

export type StorageStep = 'link' | 'put' | 'confirm';

/**
 * A failed storage step. `message` is plain and safe for anyone to read. `detail` is technical text for IT Admin
 * (shown on the Storage test screen). Neither ever contains a signed link or a key.
 */
export class StorageStepError extends UserFacingError {
  constructor(
    message: string,
    public step: StorageStep,
    public detail: string,
  ) {
    super(message);
  }
}

/** The browser could not complete the request at all: blocked by CORS or the site’s security rules, or no connection. */
export function explainNetworkFailure(step: StorageStep, host: string, reason: string): StorageStepError {
  if (step === 'put') {
    return new StorageStepError(
      'The file could not be sent to storage. IT Admin: check that the storage bucket’s CORS setting lists this website.',
      step,
      `The browser could not complete the upload request to ${host} (${reason}). Usual causes: the R2 bucket CORS policy does not list this website’s address, or the website’s Content-Security-Policy (.htaccess) blocks ${host}.`,
    );
  }
  return new StorageStepError(
    'The file service could not be reached. IT Admin: check that the Worker allows this website, and that its address is allowed in the website’s security rules.',
    step,
    `The browser could not complete the request to ${host} (${reason}). Usual causes: the Worker’s ALLOWED_ORIGINS does not list this website’s address, the Worker address is missing from connect-src in .htaccess, or VITE_FILES_WORKER_URL is wrong.`,
  );
}

/** Storage answered, but refused. R2 names the reason in a small XML body, for example <Code>AccessDenied</Code>. */
export function explainPutFailure(status: number, body: string, host: string): StorageStepError {
  const code = /<Code>([^<]{1,60})<\/Code>/.exec(body)?.[1];
  const answered = `Storage (${host}) answered ${status}${code ? ` ${code}` : ''}.`;

  if (code === 'SignatureDoesNotMatch') {
    return new StorageStepError(
      'Storage did not accept the upload link. IT Admin: check the R2 secret key and account ID saved in the Worker.',
      'put',
      `${answered} The Worker signed the link with a secret key or account ID that does not match. Re-save R2_SECRET_ACCESS_KEY, R2_ACCESS_KEY_ID and R2_ACCOUNT_ID with wrangler secret put.`,
    );
  }
  if (code === 'RequestTimeTooSkewed' || code === 'ExpiredRequest' || /expired/i.test(code ?? '')) {
    return new StorageStepError(
      'The upload link ran out before the upload started. Please try again. If it keeps happening, check this device’s date and time.',
      'put',
      `${answered} The link had expired or the device clock is wrong.`,
    );
  }
  if (code === 'NoSuchBucket' || status === 404) {
    return new StorageStepError(
      'Storage could not find the bucket. IT Admin: check the bucket names and the R2 account ID.',
      'put',
      `${answered} Expected buckets named nkps-private and nkps-sensitive in the R2 account whose ID is saved as R2_ACCOUNT_ID.`,
    );
  }
  if (code === 'AccessDenied' || code === 'InvalidAccessKeyId' || status === 401 || status === 403) {
    return new StorageStepError(
      'Storage refused the upload. IT Admin: check that the R2 access key can write to this bucket.',
      'put',
      `${answered} The R2 API token is wrong, or it is not allowed to write to this bucket. Create a token with Object Read & Write for both buckets.`,
    );
  }
  return new StorageStepError(
    'Storage could not accept the file. Please try again.',
    'put',
    `${answered} Unexpected answer.`,
  );
}
