// The only file the service runs directly. It picks which release folder to run, counts trial starts so a
// broken update rolls back by itself, then hands over to that release's agent.js.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { agentPaths, resolveHome } from './config';
import { createLogger } from './log';
import { beginStart, newestRelease, readState, writeState, type ReleaseState } from './update/state';

async function main(): Promise<void> {
  const home = resolveHome();
  const paths = agentPaths(home);
  const log = createLogger({ dir: paths.logs, stdout: true });
  const argv = process.argv.slice(2);
  const isService = argv.length === 0 || argv[0] === 'run';

  let state = readState(paths.state);
  if (!state) {
    const v = newestRelease(paths.releases);
    if (!v) {
      log.error('No agent release is installed. Run the installer again.', { releases: paths.releases });
      process.exit(3);
    }
    state = { current: v, previous: null, state: 'ok', starts: 0, bad: [] } satisfies ReleaseState;
  }
  if (isService) {
    const begun = beginStart(state);
    state = begun.state;
    if (begun.rolledBackFrom)
      log.error('The new version kept failing to start; going back to the previous one', {
        bad: begun.rolledBackFrom,
        now: state.current,
      });
    writeState(paths.state, state);
  }

  const entry = join(paths.releases, state.current, 'agent.js');
  if (!existsSync(entry)) {
    log.error('The release folder is missing', { entry });
    process.exit(3);
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require(entry) as {
    cli: (argv: string[], ctx: { home: string; version: string; console?: boolean }) => Promise<number>;
  };
  process.exit(await mod.cli(argv, { home, version: state.current, console: true }));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
