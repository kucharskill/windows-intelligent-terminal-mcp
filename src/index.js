#!/usr/bin/env node
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import packageInfo from '../package.json' with { type: 'json' };
import { parseArgs } from 'node:util';
import { createServer } from './server.js';
import { createTerminal, inspectSystem } from './terminal.js';
import { launchAdmin, connectToLauncher } from './elevation.js';
import { openHistory } from './history.js';
import { createAdminClient } from './admin-client.js';

const help = `Windows Intelligent Terminal MCP
  windows-intelligent-terminal-mcp             MCP over stdio
  windows-intelligent-terminal-mcp --admin     Administrator connection with UAC
  windows-intelligent-terminal-mcp --list      List open terminal windows
  windows-intelligent-terminal-mcp --doctor    Check installation and connection
  windows-intelligent-terminal-mcp --version   Print package version
Combine --admin with --list or --doctor to inspect elevated terminals.
Start Microsoft Intelligent Terminal before calling terminal tools.`;

async function runSession(input, output, system, operation, lazyAdmin = false) {
  const admin = lazyAdmin ? createAdminClient() : null;
  const terminal = admin ? { mode: 'admin', close() {} } : createTerminal(system);
  const stop = () => { terminal.close(); void admin?.close(); };
  input.once('end', stop);
  input.once('close', stop);
  if (operation !== 'serve') {
    try {
      const result = operation === 'doctor' ? await terminal.doctor() : await terminal.listTerminals({ depth: 'windows' });
      output.write(JSON.stringify(result, null, 2) + '\n');
      if (operation === 'doctor' && !result.connected) process.exitCode = 1;
    } catch (error) {
      output.write(JSON.stringify({ mode: terminal.mode, error: error.message }) + '\n');
      process.exitCode = 1;
    } finally {
      stop();
      if (output !== process.stdout) output.end();
    }
    return;
  }
  const history = admin ? null : openHistory(terminal.mode);
  if (history) process.once('exit', history.close);
  const handle = serveStdio(() => createServer(terminal, { history, forwardTool: admin?.call }), {
    transport: new StdioServerTransport(input, output),
    onerror: error => console.error(error.message),
  });
  const close = () => {
    stop();
    void handle.close();
    if (output !== process.stdout) output.destroy();
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  input.once('error', close);
  output.once('error', close);
}

try {
  const { values } = parseArgs({ options: {
    admin: { type: 'boolean' }, list: { type: 'boolean' }, doctor: { type: 'boolean' }, help: { type: 'boolean' }, version: { type: 'boolean' },
    'admin-launcher': { type: 'boolean' },
    'elevated-pipe': { type: 'string' }, token: { type: 'string' }, operation: { type: 'string' },
  } });
  if (values.version) {
    console.log(packageInfo.version);
  } else if (values.help) {
    console.log(help);
  } else {
    if (process.platform !== 'win32') throw new Error('Ta aplikacja wymaga Windows.');
    if (values.list && values.doctor) throw new Error('Wybierz --list albo --doctor.');
    const system = await inspectSystem();
    if (typeof system.elevated !== 'boolean') throw new Error('Nie można ustalić poziomu uprawnień procesu.');
    if (values['elevated-pipe']) {
      if (!system.elevated || values.admin || values.list || values.doctor || !['serve', 'list', 'doctor'].includes(values.operation)) throw new Error('Niepoprawny tryb wewnętrznego procesu administratora.');
      const socket = await connectToLauncher(values['elevated-pipe'], values.token || '');
      socket.on('error', error => console.error(error.message));
      await runSession(socket, socket, system, values.operation);
    } else {
      if (values.token || values.operation) throw new Error('Parametry wewnętrzne wymagają --elevated-pipe.');
      const operation = values.doctor ? 'doctor' : values.list ? 'list' : 'serve';
      if (values['admin-launcher'] && !system.elevated) launchAdmin(operation);
      else if (values.admin && !system.elevated && operation === 'serve') await runSession(process.stdin, process.stdout, system, operation, true);
      else if (values.admin && !system.elevated) launchAdmin(operation);
      else await runSession(process.stdin, process.stdout, system, operation);
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
