// Deploy apps/web/dist to Hostinger over SFTP.  Usage:  tsx scripts/deploy-sftp.ts [--rollback]
// Environment: DEPLOY_HOST, DEPLOY_PORT (Hostinger uses 65002), DEPLOY_USER, DEPLOY_PASSWORD or DEPLOY_PRIVATE_KEY, DEPLOY_PATH
import { resolve } from 'node:path';
import SftpClient from 'ssh2-sftp-client';
import { deploy, rollback, type SftpLike } from './deploy-core';

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing ${name}. See docs/DEPLOY.md.`);
    process.exit(1);
  }
  return v;
}

const host = need('DEPLOY_HOST');
const username = need('DEPLOY_USER');
const remoteRoot = need('DEPLOY_PATH');
const password = process.env.DEPLOY_PASSWORD;
const privateKey = process.env.DEPLOY_PRIVATE_KEY;
if (!password && !privateKey) {
  console.error('Set DEPLOY_PASSWORD or DEPLOY_PRIVATE_KEY.');
  process.exit(1);
}

const sftp = new SftpClient();
try {
  await sftp.connect({ host, port: Number(process.env.DEPLOY_PORT ?? 22), username, password, privateKey });
  const api = sftp as unknown as SftpLike;
  const log = (m: string) => console.log(m);
  if (process.argv.includes('--rollback')) {
    await rollback(api, { remoteRoot, log });
    console.log('Rolled back to the previous version.');
  } else {
    const r = await deploy(api, {
      distDir: resolve(import.meta.dirname, '../apps/web/dist'),
      remoteRoot,
      log,
    });
    console.log(
      `Deployed ${r.files} files.${r.previousKept ? ' The previous version is kept for rollback.' : ' This was the first deploy, so there is no previous version yet.'}`,
    );
  }
} catch (e) {
  console.error(`Deploy failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  await sftp.end().catch(() => {});
}
