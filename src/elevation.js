import { createServer, connect } from 'node:net';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { launchElevatedNode } from './windows.js';

// The launcher forwards MCP bytes only. The same application runs at high integrity.
export function launchAdmin(operation = 'serve') {
  const pipe = '\\\\.\\pipe\\intelligent-terminal-mcp-' + randomUUID();
  const token = randomBytes(32).toString('hex');
  const bufferedInput = new PassThrough();
  let peer;
  let elevated;
  let processWatch;
  let done = false;
  const server = createServer(socket => {
    if (peer) { socket.destroy(); return; }
    socket.setTimeout(5000, () => socket.destroy());
    let auth = Buffer.alloc(0);
    const authenticate = chunk => {
      auth = Buffer.concat([auth, chunk]);
      const newline = auth.indexOf(10);
      if (newline < 0) { if (auth.length > 128) socket.destroy(); return; }
      const candidate = auth.subarray(0, newline);
      if (candidate.length !== token.length || !timingSafeEqual(candidate, Buffer.from(token))) { socket.destroy(); return; }
      socket.removeListener('data', authenticate);
      socket.setTimeout(0);
      peer = socket;
      clearTimeout(deadline);
      server.close();
      const cliOutput = [];
      if (newline + 1 < auth.length) {
        const remainder = auth.subarray(newline + 1);
        process.stdout.write(remainder);
        if (operation !== 'serve') cliOutput.push(remainder);
      }
      if (operation === 'serve') bufferedInput.pipe(socket);
      else socket.on('data', chunk => cliOutput.push(chunk));
      socket.pipe(process.stdout);
      socket.on('close', () => {
        if (operation === 'serve') { finish(0); return; }
        try {
          const result = JSON.parse(Buffer.concat(cliOutput).toString('utf8'));
          finish(result.error || (operation === 'doctor' && !result.connected) ? 1 : 0);
        } catch { finish(1, 'Proces administratora nie zwrócił poprawnej odpowiedzi CLI.'); }
      });
    };
    socket.on('data', authenticate);
    socket.on('error', error => { if (peer === socket) finish(1, error.message); });
  });
  const finish = (code, message) => {
    if (done) return;
    done = true;
    clearTimeout(deadline);
    if (message) console.error(message);
    peer?.destroy();
    server.close();
    clearInterval(processWatch);
    elevated?.close();
    process.stdin.unpipe(bufferedInput);
    bufferedInput.destroy();
    process.stdin.pause();
    // The peer's pipe closes as this process exits, ending its MCP session.
    process.exitCode = code;
  };
  const deadline = setTimeout(() => finish(1, 'UAC: przekroczono limit 120 s oczekiwania na zgodę i połączenie.'), 120000);
  server.on('error', error => finish(1, error.message));
  if (operation === 'serve') {
    process.stdin.pipe(bufferedInput);
    process.stdin.on('end', () => finish(0));
    process.stdin.on('error', error => finish(1, error.message));
  }
  process.stdout.on('error', () => finish(1));
  process.once('SIGINT', () => finish(0));
  process.once('SIGTERM', () => finish(0));
  server.listen(pipe, async () => {
    try {
      elevated = await launchElevatedNode(fileURLToPath(new URL('./index.js', import.meta.url)), pipe, token, operation);
      if (done) { elevated.close(); return; }
      processWatch = setInterval(() => {
        try {
          const code = elevated.poll();
          if (code !== null) finish(peer ? code : 1, !peer ? 'Proces administratora zakończył się przed połączeniem MCP.' : undefined);
        } catch (error) { finish(1, error.message); }
      }, 250);
    } catch (error) { finish(1, error.message); }
  });
}

export async function connectToLauncher(pipe, token) {
  if (!/^\\\\\.\\pipe\\intelligent-terminal-mcp-[0-9a-f-]{36}$/.test(pipe) || !/^[0-9a-f]{64}$/.test(token)) {
    throw new Error('Niepoprawne parametry wewnętrznego połączenia UAC.');
  }
  const socket = connect(pipe);
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  socket.write(token + '\n');
  return socket;
}
