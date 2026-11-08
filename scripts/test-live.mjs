// Integration test: creates and closes only its own temporary tabs/panes.
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = fileURLToPath(new URL('..', import.meta.url));
const admin = process.argv.includes('--admin');
const client = new Client({ name: 'terminal-live-test', version: '1.0.0' });
const transport = new StdioClientTransport({ command: process.execPath,
  args: [join(root, 'src', 'index.js'), ...(admin ? ['--admin'] : [])], env: process.env, stderr: 'pipe' });
let stderr = '';
transport.stderr.on('data', chunk => { stderr += chunk; });
const sessions = new Set();
const steps = [];
const deadline = setTimeout(() => { console.error('Live test timeout.'); void client.close(); process.exitCode = 1; }, 180000);

async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120000 });
  if (result.isError) throw new Error(`${name}: ${result.content[0].text}`);
  return JSON.parse(result.content.find(item => item.type === 'text').text);
}
async function waitForOutput(session_id, needle) {
  const end = Date.now() + 15000;
  let output;
  while (Date.now() < end) {
    output = await call('read_pane', { session_id, max_lines: 100 });
    if (output.content.includes(needle)) return output;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('Expected output missing: ' + needle + '\n' + output?.content);
}
try {
  await client.connect(transport, { timeout: 130000 });
  const tools = await client.listTools();
  assert.equal(tools.tools.length, 21);
  const doctor = await call('doctor');
  assert.equal(doctor.mode, admin ? 'admin' : 'user');
  assert.equal(doctor.connected, true);
  steps.push('doctor');
  const context = await call('set_history_context', { project_cwd: root });
  const { windows } = await call('list_windows');
  assert(windows.length > 0, 'Start Intelligent Terminal before this test.');
  const window_id = windows[0].window_id;
  const profiles = await call('list_profiles');
  assert(profiles.profiles.length > 0);
  const tab = await call('create_tab', { window_id, command: 'powershell.exe -NoLogo -NoProfile -NoExit',
    title: 'MCP test zażółć 😀', cwd: root, background: true });
  assert(tab.session_id, JSON.stringify(tab));
  sessions.add(tab.session_id);
  steps.push('create_tab Unicode title');
  const tabs = await call('list_tabs', { window_id });
  assert(tabs.tabs.some(item => item.tab_id === tab.tab_id));
  const panes = await call('list_panes', { window_id, tab_id: tab.tab_id });
  assert(panes.panes.some(item => item.session_id.toLowerCase() === tab.session_id.toLowerCase()));
  steps.push('list_tabs/list_panes');
  const status = await call('pane_status', { session_id: tab.session_id });
  assert(status.state);
  // Verify a file as well, since the terminal may echo the command before executing it.
  await mkdir(join(root, 'runtime'), { recursive: true });
  const outputName = `unicode-${admin ? 'admin' : 'user'}-${Date.now()}.txt`;
  const special = 'Zażółć gęślą jaźń 😀 "quotes" & | % ^ Enter Tab C-c --literal';
  const command = `$s = '${special}'; [IO.File]::WriteAllText((Join-Path (Get-Location) 'runtime/${outputName}'), $s); Write-Output $s`;
  const sent = await call('send_text', { session_id: tab.session_id, text: command, enter: true, read_after_ms: 250 });
  assert.equal(typeof sent.output?.content, 'string');
  const history = new DatabaseSync(join(root, 'runtime', 'interactions.sqlite'), { readOnly: true });
  try {
    const entry = history.prepare('SELECT output, mode FROM interactions WHERE tool = ? AND command = ? ORDER BY id DESC LIMIT 1')
      .get('send_text', command);
    assert.equal(entry?.output, sent.output.content);
    assert.equal(entry.mode, doctor.mode);
  } finally { history.close(); }
  const { entries } = await call('list_history', { context_id: context.context_id, project_cwd: root,
    session_id: tab.session_id, tool: 'send_text', last: 1, include_output: true });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].command, command);
  assert.equal(entries[0].window_title, windows[0].title);
  assert.equal(entries[0].tab_title, tabs.tabs.find(item => item.tab_id === tab.tab_id).title);
  assert.equal(entries[0].output, [...sent.output.content].slice(-2000).join(''));
  steps.push('read_after_ms and SQLite command/output');
  steps.push('history filters, tab and window titles');
  await waitForOutput(tab.session_id, special);
  const { readFile } = await import('node:fs/promises');
  const fileDeadline = Date.now() + 10000;
  let actual;
  while (Date.now() < fileDeadline) {
    try { actual = await readFile(join(root, 'runtime', outputName), 'utf8'); } catch {}
    if (actual === special) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(actual, special);
  steps.push('UTF-8, emoji, quotes, shell metacharacters, raw Enter/Tab/C-c');
  await call('send_text', { session_id: tab.session_id, text: "Write-Output ('KEYS-'+'OK')" });
  await call('send_keys', { session_id: tab.session_id, keys: ['ArrowLeft', 'ArrowRight', 'Enter'] });
  await waitForOutput(tab.session_id, 'KEYS-OK');
  await call('send_text', { session_id: tab.session_id, text: 'Start-Sleep -Seconds 120', enter: true });
  await call('send_keys', { session_id: tab.session_id, keys: ['Ctrl+c'] });
  await call('send_text', { session_id: tab.session_id, text: "Write-Output ('AFTER-'+'CTRL-C')", enter: true });
  await waitForOutput(tab.session_id, 'AFTER-CTRL-C');
  steps.push('Enter and Ctrl+C');
  const split = await call('split_pane', { session_id: tab.session_id, direction: 'right', size: 0.5,
    command: 'cmd.exe /d /q' });
  assert(split.session_id, JSON.stringify(split));
  sessions.add(split.session_id);
  await call('send_text', { session_id: split.session_id, text: 'echo SPLIT-OK', enter: true });
  await waitForOutput(split.session_id, 'SPLIT-OK');
  await call('focus_pane', { session_id: split.session_id });
  const active = await call('active_pane');
  assert.equal(active.session_id.toLowerCase(), split.session_id.toLowerCase());
  steps.push('split_pane/focus_pane/active_pane');
  const tree = await call('list_terminals');
  assert(tree.windows.some(window => window.tabs.some(t => t.panes.some(p => p.session_id.toLowerCase() === split.session_id.toLowerCase()))));
  steps.push('complete terminal tree');
  await call('close_pane', { session_id: split.session_id });
  sessions.delete(split.session_id);
  const gone = await client.callTool({ name: 'read_pane', arguments: { session_id: split.session_id } });
  assert.equal(gone.isError, true);
  await call('close_pane', { session_id: tab.session_id });
  sessions.delete(tab.session_id);
  const after = await call('doctor');
  assert.equal(after.pid, doctor.pid, 'MCP should retain its process across all calls.');
  steps.push('close, closed-pane error, same MCP PID');
  const report = { mode: doctor.mode, pid: doctor.pid, steps, toolCount: tools.tools.length };
  await writeFile(join(root, 'runtime', `live-test-${doctor.mode}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(error);
  if (stderr) console.error(stderr);
  process.exitCode = 1;
} finally {
  for (const session_id of [...sessions].reverse()) {
    try { await call('close_pane', { session_id }); }
    catch (error) { console.error('Test cleanup:', error.message); process.exitCode = 1; }
  }
  clearTimeout(deadline);
  await client.close();
}
