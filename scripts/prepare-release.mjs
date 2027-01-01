import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const destination = '.tmp/releases';
await mkdir(destination, { recursive: true });
const result = JSON.parse(execFileSync(process.execPath, [
  process.env.npm_execpath, 'pack', '--json', '--ignore-scripts', '--pack-destination', destination,
], { encoding: 'utf8' }));
const archive = Array.isArray(result) ? result[0] : result[pkg.name];
const expected = [
  'package.json', 'README.md', 'LICENSE', 'docs/keyboard.md', 'docs/examples/mc.md',
  'src/it.js', 'src/cli.js', 'src/operations.js', 'src/runtime.js', 'src/tree.js',
  'src/terminal.js', 'src/history.js', 'src/windows.js', 'src/capture.js', 'src/keys.js',
  'src/console-owner.js', 'src/admin.js', 'src/helper.js', 'src/worker.js', 'src/idle.js', 'src/diff.js',
];
expected.sort();
if (JSON.stringify(archive.files.map(file => file.path).sort()) !== JSON.stringify(expected)) {
  throw new Error('Unexpected files in the npm archive.');
}
await writeFile(join(destination, 'archive.json'), JSON.stringify(archive, null, 2));
console.log(JSON.stringify({ archive: join(destination, archive.filename), integrity: archive.integrity }));
