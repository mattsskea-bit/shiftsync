import { spawnSync } from 'node:child_process';
const r = spawnSync(process.execPath, ['--test', 'tests/mongo-live.test.js'], {
  env: { ...process.env, RUN_MONGO_TESTS: 'true' },
  stdio: 'inherit',
});
process.exitCode = r.status ?? 1;
