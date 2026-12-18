import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
test('local setup creates credentials without printing them or overwriting existing .env', () => {
  const dir = mkdtempSync(join(process.cwd(), 'setup-test-'));
  try {
    mkdirSync(join(dir, 'scripts'));
    copyFileSync('scripts/setup-local.js', join(dir, 'scripts', 'setup-local.js'));
    const invoke = () =>
      spawnSync(process.execPath, [join(dir, 'scripts', 'setup-local.js')], {
        cwd: dir,
        encoding: 'utf8',
      });
    const first = invoke();
    assert.equal(first.status, 0);
    const bytes = readFileSync(join(dir, '.env'), 'utf8'),
      vars = Object.fromEntries(
        bytes
          .split('\n')
          .filter((l) => l && !l.startsWith('#'))
          .map((l) => {
            const idx = l.indexOf('=');
            return [l.slice(0, idx), l.slice(idx + 1)];
          }),
      );
    assert.equal(vars.DEMO_MODE, 'false');
    assert.equal(Buffer.from(vars.TOKEN_KEY, 'base64').length, 32);
    assert.notEqual(vars.MONGO_ROOT_PASSWORD, vars.MONGO_APP_PASSWORD);
    assert.ok(vars.MONGO_URI.includes(vars.MONGO_APP_PASSWORD));
    assert.ok(!first.stdout.includes(vars.TOKEN_KEY));
    assert.ok(!first.stdout.includes(vars.MONGO_APP_PASSWORD));
    const second = invoke();
    assert.equal(second.status, 1);
    assert.equal(readFileSync(join(dir, '.env'), 'utf8'), bytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
