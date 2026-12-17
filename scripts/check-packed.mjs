import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const archive = resolve('.tmp', 'releases', `${pkg.name}-${pkg.version}.tgz`);
const destination = resolve('.tmp', 'packed');
execFileSync(process.execPath, [process.env.npm_execpath, 'install', '--prefix', destination,
  '--ignore-scripts', '--no-audit', '--no-fund', archive], { stdio: 'inherit' });
const entry = join(destination, 'node_modules', pkg.name, 'src', 'index.js');
assert.equal(execFileSync(process.execPath, [entry, '--version'], { cwd: destination, encoding: 'utf8' }).trim(), pkg.version);
const client = new Client({ name: 'packed-package-check', version: '1' });
const transport = new StdioClientTransport({ command: process.execPath, args: [entry], cwd: destination, stderr: 'pipe' });
await client.connect(transport);
try {
  const { tools } = await client.listTools();
  const unified = existsSync('src/console-owner.js');
  const listing = tools.find(tool => tool.name === 'list_terminals');
  const compact = listing.inputSchema.properties.depth !== undefined;
  assert.equal(tools.length, compact ? 18 : unified ? 21 : 23);
  if (compact) assert.equal(listing.inputSchema.properties.depth.default, 'panes');
  if (unified) {
    assert.deepEqual(tools.find(tool => tool.name === 'close_window').inputSchema.required, ['window_id']);
    assert(existsSync(join(destination, 'node_modules', pkg.name, 'src', 'console-owner.js')));
  }
  assert(tools.some(tool => tool.name === 'list_history'));
  const result = await client.callTool({ name: 'doctor', arguments: {} });
  assert(!result.isError, result.content[0]?.text);
  assert(['user', 'admin'].includes(JSON.parse(result.content[0].text).mode));
  console.log('Packed CLI version, MCP discovery and diagnostics passed.');
} finally { await client.close(); }
