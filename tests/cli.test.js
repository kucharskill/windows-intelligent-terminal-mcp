import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { parse } from 'yaml';
import { buildCli, formatResult, resultCode } from '../src/cli.js';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const id = randomUUID();
async function run(args, data = '') {
  const calls = [];
  let output = '';
  const app = buildCli(async (method, params) => {
    calls.push([method, params]);
    return { ok: true };
  }, { input: Readable.from([Buffer.from(data)]), write: text => output += text });
  for (const command of [app, ...app.commands]) command.exitOverride().configureOutput({ writeErr() {}, writeOut() {} });
  await app.parseAsync(args, { from: 'user' });
  return { calls, output };
}

test('YAML and compact JSON preserve values', async () => {
  const data = { title: 'true', cwd: 'E:\\one # test', content: 'one\n  two\n', tabs: [{ value: '003' }], absent: undefined };
  assert.deepEqual(parse(await formatResult(data)), JSON.parse(await formatResult(data, true)));
  assert.equal((await run(['list', '--json'])).output, '{"ok":true}\n');
  assert.equal((await run(['--json', 'tabs'])).calls[0][1].depth, 'tabs');
});

test('read defaults and explicit limits', async () => {
  assert.deepEqual((await run(['read', id])).calls, [['readPane', { session_id: id, max_lines: 200, last_prompt: false }]]);
  assert.equal((await run(['read', id, '--lines', '40'])).calls[0][1].max_lines, 40);
  await assert.rejects(run(['read', id, '--lines', '0']));
  await assert.rejects(run(['read', 'bad-id']));
});

test('send uses exactly one source without interpreting its contents', async () => {
  const text = 'echo "$HOME" | cat\r\nŁódź\n';
  const file = '.tmp/tests/' + randomUUID() + '.sh';
  await mkdir('.tmp/tests', { recursive: true });
  await writeFile(file, text);
  try {
    for (const source of [[text], ['--stdin'], ['--file', file]]) {
      const { calls } = await run(['send', id, '--wait', '0', '--enter', ...source], text);
      assert.deepEqual(calls, [['sendText', { session_id: id, text: source[0] === text ? text : text.slice(0, -1), enter: true, read_after_ms: 0 }]]);
    }
  } finally { await unlink(file); }
  const { calls } = await run(['send', id, '--', '--enter']);
  assert.equal(calls[0][1].text, '--enter');
  assert.equal(calls[0][1].enter, false);
  for (const opts of [[], ['abc', '--stdin'], ['--file', file, '--stdin'], ['a\0b'], ['x'.repeat(12001)], ['x', '--wait', '5001']]) {
    await assert.rejects(run(['send', id, ...opts]));
  }
});

test('keys validates sequences before dispatch', async () => {
  const { calls } = await run(['keys', id, 'Ctrl+c', 'Shift+Tab', '--wait', '200']);
  assert.equal(calls[0][1].read_after_ms, 200);
  assert.deepEqual(calls[0][1].keys, ['Ctrl+c', 'Shift+Tab']);
  await assert.rejects(run(['keys', id, 'InvalidKey']));
});

test('stdin preserves the input except for one newline replaced by --enter', async () => {
  for (const suffix of ['\r\n', '\n', '\r']) {
    const text = 'Ł\n' + suffix;
    const raw = await run(['send', id, '--stdin'], text);
    const enter = await run(['send', id, '--stdin', '--enter'], text);
    assert.equal(raw.calls[0][1].text, text);
    assert.equal(enter.calls[0][1].text, 'Ł\n');
  }
});

test('UTF-16 files with either BOM are decoded before sending', async () => {
  const file = '.tmp/tests/' + randomUUID() + '.txt';
  await mkdir('.tmp/tests', { recursive: true });
  const bytes = Buffer.from('\ufeffŁódź\r\n', 'utf16le');
  try {
    for (const data of [bytes, Buffer.from(bytes).swap16()]) {
      await writeFile(file, data);
      const result = await run(['send', id, '--file', file, '--enter']);
      assert.equal(result.calls[0][1].text, 'Łódź');
    }
  } finally { await unlink(file); }
});

test('send and keys require wait for a custom range', async () => {
  for (const cmd of ['send', 'keys']) {
    const args = [cmd, id, 'Enter', '--lines', '40'];
    await assert.rejects(run(args), /--wait/);
    const { calls } = await run([...args, '--wait', '0', '--diff-mode-id=reader']);
    assert.equal(calls[0][1].max_lines, 40);
    assert.equal(calls[0][1].reader, 'reader');
  }
});

test('exit code distinguishes a failed read from a failed send', () => {
  for (const method of ['sendText', 'sendKeys']) {
    assert.equal(resultCode(method, { ok: true, sent: true, output_error: 'gone' }), 3);
    assert.equal(resultCode(method, { ok: false }), 1);
    assert.equal(resultCode(method, { ok: true }), 0);
  }
  assert.equal(resultCode('doctor', { connected: false }), 1);
});

test('info --tree accepts only pane targets', async () => {
  for (const target of [id, 'p:abcdef', 'w:abcdef/t:012345/p:abcdef']) {
    assert.deepEqual((await run(['info', target, '--tree'])).calls, [['info', { target, tree: true }]]);
  }
  await assert.rejects(run(['info', 'w:abcdef', '--tree']), /Expected a p:/);
});
