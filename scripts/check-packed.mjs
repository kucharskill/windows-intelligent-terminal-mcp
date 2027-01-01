import { execFileSync } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const archive = resolve('.tmp', 'releases', `${pkg.name}-${pkg.version}.tgz`);
const dir = await mkdtemp(resolve('.tmp', 'cli-check-'));
try {
  execFileSync(process.execPath, [process.env.npm_execpath, 'install', '--prefix', dir,
    '--ignore-scripts', '--no-audit', '--no-fund', archive], { stdio: 'inherit' });
  const entry = join(dir, 'node_modules', pkg.name, pkg.bin.it);
  const run = (...args) => execFileSync(process.execPath, [entry, ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, LOCALAPPDATA: dir },
  });
  assert.equal(run('--version').trim(), pkg.version);
  assert.match(run('--admin', '--help'), /--json/);
  assert.match(run('send', '--help'), /--stdin/);
  assert.deepEqual(JSON.parse(run('history', '--json')).entries, []);
  assert.match(run('history'), /entries: \[\]/);
  console.log('Packed CLI version, help, JSON and YAML passed.');
} finally {
  await rm(dir, { recursive: true, force: true });
}
