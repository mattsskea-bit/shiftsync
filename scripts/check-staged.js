import { execFileSync } from 'node:child_process';
import { check, getFileInfo, resolveConfig } from 'prettier';

function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

async function checkStaged() {
  // Raw records pair a mode and blob ID with a NUL-delimited path. Renames
  // become a deletion (ignored) and an addition at the new path.
  const records = git(
    'diff',
    '--cached',
    '--raw',
    '--no-abbrev',
    '--no-renames',
    '--diff-filter=AMT',
    '-z',
    '--',
  ).split('\0');
  const failures = [];
  for (let i = 0; i < records.length - 1; i += 2) {
    const [, mode, , blob] = records[i].split(' ');
    if (mode !== '100644' && mode !== '100755') continue;
    const filepath = records[i + 1];
    const info = await getFileInfo(filepath, {
      ignorePath: ['.gitignore', '.prettierignore'],
      resolveConfig: false,
    });
    if (info.ignored || !info.inferredParser) continue;

    // Never use the working copy as the input or write it back to the index.
    const source = git('cat-file', 'blob', blob);
    try {
      const options = await resolveConfig(filepath);
      if (await check(source, { ...options, filepath })) continue;
    } catch {
      // Parser errors can contain source excerpts. Report only the path.
    }
    failures.push(JSON.stringify(filepath));
  }
  if (failures.length) {
    console.error('Prettier could not verify these staged files:');
    for (const file of failures) console.error('  ' + file);
    console.error('Review formatting and stage only the intended changes before retrying.');
    process.exitCode = 1;
  }
}

checkStaged().catch(() => {
  console.error(
    'Staged formatting check failed. Check Git, Prettier and the project configuration.',
  );
  process.exitCode = 1;
});
