import { createServer } from 'node:net';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { configure, listen, nonce, pipe, proof, receive, sessionKey } from './admin.js';
import { processInfo } from './windows.js';
import { idleTimer } from './idle.js';

if (!processInfo(process.pid).elevated) throw new Error('Expected elevation.');
const key = await sessionKey();
if (process.argv[2] !== proof(key, 'launch')) throw new Error('Invalid admin session.');

function execute(socket, payload) {
  return new Promise((resolve, reject) => {
    if (socket.destroyed) return resolve(false);
    const child = fork(fileURLToPath(new URL('./worker.js', import.meta.url)), [], {
      execPath: process.execPath, execArgv: [], windowsHide: true, silent: true,
    });
    let answer, failure;
    child.stdout.resume();
    child.stderr.resume();
    const cancel = () => { if (child.connected) child.send({ cancel: true }); };
    socket.once('close', cancel);
    child.once('message', message => { answer = message; });
    child.on('error', error => { failure = error; });
    child.once('close', () => {
      socket.removeListener('close', cancel);
      if (!answer) {
        const error = failure ?? new Error('Worker exited. Check the result before retrying.');
        return reject(Object.assign(error, { code: 'IT_WORKER_LOST' }));
      }
      if (!socket.destroyed) socket.end(JSON.stringify(answer) + '\n');
      resolve(answer.lastClosed);
    });
    child.send(payload);
  });
}

let queue = Promise.resolve();
let stopping = false;
const server = createServer(async socket => {
  configure(socket);
  socket.setTimeout(5000);
  try {
    const hello = await receive(socket, 512);
    if (!/^[a-f0-9]{64}$/.test(hello.challenge)) throw new Error('Invalid challenge.');
    const challenge = nonce();
    socket.write(JSON.stringify({ challenge, proof: proof(key, 'server:' + hello.challenge) }) + '\n');
    const message = await receive(socket, 2 * 1024 * 1024);
    if (stopping || message.proof !== proof(key, challenge + message.payload)) throw new Error('Admin session unavailable.');
    const payload = JSON.parse(message.payload);
    socket.setTimeout(0);
    const finish = begin();
    const work = queue.then(() => execute(socket, payload));
    queue = work.catch(() => {});
    try { finish(await work); }
    finally { finish(); }
  } catch (error) {
    if (!socket.destroyed) socket.end(JSON.stringify({ error: error.message, code: error.code }) + '\n');
  }
});
const begin = idleTimer(() => {
  stopping = true;
  server.close();
});
await listen(server, pipe);
