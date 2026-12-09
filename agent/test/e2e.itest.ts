// End to end: the REAL built bundle (launcher.cjs + agent.js) runs as a separate process, pairs from the command line,
// talks to real PostgreSQL through PostgREST, updates itself from a signed release, rolls back a broken one, and stops
// when revoked. The two Edge Functions run their real handler code behind a small local web server; only Supabase Auth
// (GoTrue) is replaced by a stand-in that checks the credential and mints a token. Not covered: Windows, DPAPI, Realtime.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleAuth } from '../../supabase/functions/agent-auth/handler.ts';
import { handleRegister } from '../../supabase/functions/agent-register/handler.ts';
import { jwtFor, mintJwt, startGateway } from '../../scripts/integration/harness';
import { generateSigningKeys, makeAppZip, makeManifest, signBytes } from '../scripts/release-lib';
import { adminClient, psql, serviceClient, until, wait } from './itest-helpers';

const AGENT = resolve(__dirname, '..');
const LAUNCHER = join(AGENT, 'dist/launcher.cjs');
const keys = generateSigningKeys();
const home = mkdtempSync(join(tmpdir(), 'nkps-e2e-home-'));
const releaseDir = mkdtempSync(join(tmpdir(), 'nkps-e2e-rel-'));
const logs: string[] = [];
const children: ChildProcess[] = [];

let gateway: Awaited<ReturnType<typeof startGateway>>;
let edge: Server;
let edgeUrl = '';
let relServer: Server;
let relUrl = '';
let agentId = '';

const env = () => ({ ...process.env, NKPS_AGENT_HOME: home, NKPS_AGENT_ALLOW_PLAIN_SECRETS: '1' });
/** Runs one launcher command to the end. Asynchronous on purpose: the stand-in Edge server lives in this process. */
const launcher = (...args: string[]) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const c = spawn(process.execPath, [LAUNCHER, ...args], { env: env() });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => c.kill('SIGKILL'), 30_000);
    c.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
const core = () => adminClient(gateway.url).schema('core');
const overview = async () =>
  (await core().from('agent_overview').select('*').eq('id', agentId).single()).data;
const rssMb = (pid: number) =>
  Number(/VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) / 1024;

function runAgent(): ChildProcess {
  const c = spawn(process.execPath, [LAUNCHER, 'run'], { env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
  c.stdout?.on('data', (d) => logs.push(String(d)));
  c.stderr?.on('data', (d) => logs.push(String(d)));
  children.push(c);
  return c;
}
const exited = (c: ChildProcess) =>
  new Promise<number | null>((r) =>
    c.exitCode !== null ? r(c.exitCode) : c.once('exit', (code) => r(code)),
  );
async function stopAgent(c: ChildProcess): Promise<number | null> {
  c.kill('SIGTERM');
  return Promise.race([exited(c), wait(10_000).then(() => 'timeout' as never)]);
}

/** Stands in for Supabase Auth only; the Edge Functions' own handler code runs unchanged. */
function startEdge(): Promise<Server> {
  const logins = new Map<string, { userId: string; password: string }>();
  const svc = () => serviceClient(gateway.url).schema('core');
  const readBody = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
  };
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      const path = req.url ?? '';
      if (path.startsWith('/functions/v1/agent-register')) {
        const r = await handleRegister(JSON.parse((await readBody(req)).toString()), {
          redeem: async (code) => (await svc().rpc('agent_redeem_pairing', { p_code: code })).data ?? null,
          createLogin: async ({ email, password }) => {
            const userId = crypto.randomUUID();
            psql(`insert into auth.users (id, email) values ('${userId}', '${email}')`);
            logins.set(email, { userId, password });
            return { userId };
          },
          complete: async ({ agentId: id, userId, hostname, version, capabilities }) =>
            !(
              await svc().rpc('agent_complete_registration', {
                p_agent_id: id,
                p_auth_user_id: userId,
                p_hostname: hostname ?? null,
                p_version: version ?? null,
                p_capabilities: capabilities,
              })
            ).error,
          deleteLogin: async () => undefined,
        });
        return send(r.status, r.body);
      }
      if (path.startsWith('/functions/v1/agent-auth')) {
        const r = await handleAuth(JSON.parse((await readBody(req)).toString()), {
          lookup: async (id) => (await svc().rpc('agent_lookup', { p_agent_id: id })).data ?? null,
          signIn: async (email, password) => {
            const l = logins.get(email);
            if (!l || l.password !== password) return null;
            return {
              access_token: mintJwt(l.userId),
              expires_in: 3600,
              expires_at: Math.floor(Date.now() / 1000) + 3600,
            };
          },
          dropOtherSessions: async () => undefined,
          banLogin: async () => undefined,
        });
        return send(r.status, r.body);
      }
      if (path.startsWith('/rest/v1/')) {
        const up = await fetch(gateway.url + path, {
          method: req.method,
          headers: Object.fromEntries(
            Object.entries(req.headers)
              .filter(([k]) => !['host', 'connection', 'content-length'].includes(k))
              .map(([k, v]) => [k, String(v)]),
          ),
          body: ['GET', 'HEAD'].includes(req.method ?? '') ? undefined : await readBody(req),
        });
        res.writeHead(up.status, { 'Content-Type': up.headers.get('content-type') ?? 'application/json' });
        return res.end(Buffer.from(await up.arrayBuffer()));
      }
      res.writeHead(404).end();
    } catch (e) {
      send(500, { error: String(e) });
    }
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

function startReleaseServer(): Promise<Server> {
  const server = createServer((req, res) => {
    const file = join(releaseDir, (req.url ?? '/').replace(/^\/+/, '').replace(/\.\./g, ''));
    if (!existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200);
    createReadStream(file).pipe(res);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

function publish(version: string, agentJs: string | Buffer) {
  const zip = makeAppZip({ 'agent.js': agentJs, 'package.json': '{"type":"commonjs"}' });
  const { name, json } = makeManifest(version, zip);
  const bytes = Buffer.from(json);
  writeFileSync(join(releaseDir, name), zip);
  writeFileSync(join(releaseDir, 'latest.json'), bytes);
  writeFileSync(join(releaseDir, 'latest.json.sig'), signBytes(keys.privateKeyPem, bytes));
}
const state = () => JSON.parse(readFileSync(join(home, 'release-state.json'), 'utf8'));

beforeAll(async () => {
  execFileSync(process.execPath, ['scripts/build.mjs'], {
    cwd: AGENT,
    env: { ...process.env, AGENT_UPDATE_PUBLIC_KEY: keys.publicKey },
    stdio: 'pipe',
  });
  gateway = await startGateway();
  edge = await startEdge();
  edgeUrl = `http://127.0.0.1:${(edge.address() as AddressInfo).port}`;
  relServer = await startReleaseServer();
  relUrl = `http://127.0.0.1:${(relServer.address() as AddressInfo).port}`;
  // the first release is installed by hand, the way the installer does it
  mkdirSync(join(home, 'releases/1.0.0'), { recursive: true });
  copyFileSync(join(AGENT, 'dist/release/agent.js'), join(home, 'releases/1.0.0/agent.js'));
  copyFileSync(join(AGENT, 'dist/release/package.json'), join(home, 'releases/1.0.0/package.json'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      supabaseUrl: edgeUrl,
      supabaseAnonKey: 'anon-placeholder',
      releaseBaseUrl: relUrl,
      logLevel: 'debug',
    }),
  );
  psql(`update core.settings set value = '1'::jsonb where key = 'agent.poll_seconds'`);
  psql(`update core.settings set value = '2'::jsonb where key = 'agent.heartbeat_seconds'`);
});
afterAll(async () => {
  for (const c of children) c.kill('SIGKILL');
  await gateway?.close();
  edge?.close();
  relServer?.close();
});

describe('the built agent, as a separate process', () => {
  let main: ChildProcess;

  it('pairs from the command line with the code from the portal', async () => {
    const bId = psql(`select id from core.branches where code = 'B1'`);
    const created = await core().rpc('create_agent', {
      p_branch_id: bId,
      p_name: `E2E ${crypto.randomUUID().slice(0, 4)}`,
    });
    expect(created.error).toBeNull();
    agentId = created.data.agent_id;
    const bad = await launcher('register', '--code', 'AAAAA-BBBBB');
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain('not valid or has expired');
    const ok = await launcher('register', '--code', created.data.pairing_code);
    expect(ok.status, ok.stdout + ok.stderr).toBe(0);
    expect(ok.stdout).toContain('Paired as');
    expect((await launcher('register', '--code', created.data.pairing_code)).status).toBe(1); // a code works once
    expect(existsSync(join(home, 'credential.json'))).toBe(true);
    expect((await launcher('status')).status).toBe(0);
  });

  it('runs, shows Online, and answers a ping in seconds', async () => {
    main = runAgent();
    const o = await until(
      async () => {
        const r = await overview();
        return r?.online ? r : false;
      },
      20_000,
      'the agent to show as Online',
    );
    expect(o.version).toBe('1.0.0');
    expect(o.capabilities).toEqual(['ping']);
    const t0 = Date.now();
    const sent = await core().rpc('send_agent_ping', { p_agent_id: agentId });
    await until(
      () => psql(`select status from core.agent_jobs where id = '${sent.data}'`) === 'done',
      10_000,
      'the ping',
    );
    console.log(`ping through the built bundle: ${((Date.now() - t0) / 1000).toFixed(2)} s`);
    expect(Date.now() - t0).toBeLessThan(5000);
    const result = JSON.parse(psql(`select result from core.agent_jobs where id = '${sent.data}'`));
    expect(result.pong).toBe(true);
  });

  it('stays small while idle', async () => {
    await wait(6000);
    const mb = rssMb(main.pid as number);
    console.log(`idle memory of the agent process: ${mb.toFixed(0)} MB (target: under 150 MB)`);
    expect(mb).toBeLessThan(150);
  });

  it('opens no listening port (the Linux version of the port listing in the acceptance check)', () => {
    const pid = main.pid as number;
    const listening = execFileSync('ss', ['-H', '-lntup'], { encoding: 'utf8' })
      .split('\n')
      .filter((l) => l.includes(`pid=${pid},`));
    expect(listening, listening.join('\n')).toEqual([]);
    // and it does have outbound connections, so the check is looking at the right process
    const all = execFileSync('ss', ['-H', '-ntup'], { encoding: 'utf8' }).split('\n');
    expect(all.some((l) => l.includes(`pid=${pid},`))).toBe(true);
  });

  it('never writes its credential into the logs', () => {
    const credential = JSON.parse(JSON.parse(readFileSync(join(home, 'credential.json'), 'utf8')).data)
      .credential as string;
    expect(credential.length).toBeGreaterThan(30);
    expect(logs.join('')).not.toContain(credential);
    expect(readFileSync(join(home, 'logs/agent.log'), 'utf8')).not.toContain(credential);
  });

  it('installs a newer signed release and confirms it once it has reported to the portal', async () => {
    publish('1.0.1', readFileSync(join(AGENT, 'dist/release/agent.js')));
    const r = await launcher('check-update');
    expect(r.stdout).toContain('1.0.1 is ready');
    expect(state()).toMatchObject({ current: '1.0.1', previous: '1.0.0', state: 'trial' });
    expect(await stopAgent(main)).toBe(0); // a stop request ends the agent cleanly
    main = runAgent();
    await until(async () => (await overview())?.version === '1.0.1', 20_000, 'the new version to report in');
    await until(() => state().state === 'ok', 10_000, 'the new version to be confirmed');
    expect(state()).toMatchObject({ current: '1.0.1', previous: '1.0.0', state: 'ok', starts: 0 });
  });

  it('rejects an update signed with the wrong key', async () => {
    const other = generateSigningKeys();
    const zip = makeAppZip({ 'agent.js': 'process.exit(0)' });
    const { name, json } = makeManifest('1.0.5', zip);
    writeFileSync(join(releaseDir, name), zip);
    writeFileSync(join(releaseDir, 'latest.json'), json);
    writeFileSync(join(releaseDir, 'latest.json.sig'), signBytes(other.privateKeyPem, Buffer.from(json)));
    const r = await launcher('check-update');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('signature');
    expect(state().current).toBe('1.0.1');
  });

  it('rolls a broken release back by itself after it fails to start three times', async () => {
    await stopAgent(main);
    publish('1.0.2', 'console.error("this release is broken"); process.exit(1);');
    expect((await launcher('check-update')).stdout).toContain('1.0.2 is ready');
    expect(state()).toMatchObject({ current: '1.0.2', previous: '1.0.1', state: 'trial' });
    for (const n of [1, 2, 3]) expect((await launcher('run')).status, `start ${n}`).toBe(1);
    const before = (await overview())?.last_heartbeat_at as string;
    main = runAgent(); // the fourth start
    await until(
      async () => {
        const o = await overview();
        return o?.version === '1.0.1' && o.last_heartbeat_at > before;
      },
      20_000,
      'the agent to be back on 1.0.1 and reporting again',
    );
    await until(() => state().state === 'ok', 10_000, 'the restored version to be confirmed');
    expect(state()).toMatchObject({ current: '1.0.1', previous: null, state: 'ok', bad: ['1.0.2'] });
    expect((await launcher('check-update')).stdout).toContain('skipped'); // and it does not try 1.0.2 again
  });

  it('stops working the moment IT Admin revokes it, but stays running', async () => {
    const r = await core().rpc('revoke_agent', { p_agent_id: agentId });
    expect(r.error).toBeNull();
    await until(() => logs.join('').includes('revoked'), 15_000, 'the agent to log the revocation');
    const beat = psql(`select last_heartbeat_at from core.agent_status where agent_id = '${agentId}'`);
    const j = psql(
      `select core.enqueue_agent_job('${psql(`select id from core.branches where code = 'B1'`)}', 'ping')`,
    );
    await wait(4000);
    expect(psql(`select last_heartbeat_at from core.agent_status where agent_id = '${agentId}'`)).toBe(beat);
    expect(psql(`select status from core.agent_jobs where id = '${j}'`)).toBe('queued');
    expect(main.exitCode).toBeNull();
    expect(psql(`select status from core.agents where id = '${agentId}'`)).toBe('revoked');
  });

  it('exits cleanly on a stop request', async () => {
    expect(await stopAgent(main)).toBe(0);
  });
});

void jwtFor;
