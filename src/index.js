import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { parseArgs } from 'node:util';
import { createServer } from './server.js';
import { createTerminal, inspectSystem } from './terminal.js';
import { launchAdmin, connectToLauncher } from './elevation.js';
import { openHistory } from './history.js';

const help = `Intelligent Terminal MCP
  node src/index.js             MCP stdio, bieżące uprawnienia
  node src/index.js --admin     MCP stdio jako administrator, UAC raz na połączenie
  node src/index.js --list      jednorazowa lista okien
  node src/index.js --doctor    diagnostyka instalacji i połączenia
  --admin można łączyć z --list lub --doctor.
Uruchom Intelligent Terminal przed wywołaniem narzędzi. Brak modyfikacji ustawień Codexa.`;

async function runSession(input, output, system, operation) {
  const terminal = createTerminal(system);
  const stop = () => terminal.close();
  input.once('end', stop);
  input.once('close', stop);
  if (operation !== 'serve') {
    try {
      const result = operation === 'doctor' ? await terminal.doctor() : await terminal.listWindows();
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
  const history = openHistory(terminal.mode);
  if (history) process.once('exit', history.close);
  const handle = serveStdio(() => createServer(terminal, { history }), {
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
    admin: { type: 'boolean' }, list: { type: 'boolean' }, doctor: { type: 'boolean' }, help: { type: 'boolean' },
    'elevated-pipe': { type: 'string' }, token: { type: 'string' }, operation: { type: 'string' },
  } });
  if (values.help) {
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
      if (values.admin && !system.elevated) launchAdmin(operation);
      else await runSession(process.stdin, process.stdout, system, operation);
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
