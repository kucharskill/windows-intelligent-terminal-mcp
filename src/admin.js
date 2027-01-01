import { createServer, connect } from 'node:net';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchElevatedNode, logonSession } from './windows.js';
import pkg from '../package.json' with { type: 'json' };

const home = userInfo().homedir;
const scope = createHash('sha256').update(JSON.stringify([home, logonSession(), process.execPath, import.meta.url, pkg.version])).digest('hex');
export const pipe = '\\\\.\\pipe\\it-' + scope;
const folder = join(home, 'AppData', 'Local', pkg.name, 'admin');
const file = join(folder, scope + '.key');
export async function sessionKey() {
  const value = await readFile(file, 'utf8');
  if (!/^[a-f0-9]{64}$/.test(value)) throw new Error('Invalid admin session key.');
  return value;
}
export const proof = (key, value) => createHmac('sha256', key).update(value).digest('hex');
export const nonce = () => randomBytes(32).toString('hex');

export async function receive(socket, limit) {
  let data = '';
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    data += chunk;
    if (data.length > limit) throw new Error('Admin message exceeds size limit.');
    if (data.endsWith('\n')) return JSON.parse(data);
  }
  throw new Error('Admin connection closed. Check the result before retrying.');
}
export function configure(socket) {
  socket.setEncoding('utf8');
  socket.on('error', () => socket.destroy());
  socket.setTimeout(150000, () => socket.destroy());
  return socket;
}
export function listen(server, path) {
  server.listen(path);
  return once(server, 'listening');
}

async function dial() {
  const socket = configure(connect(pipe));
  try {
    await once(socket, 'connect');
    return socket;
  } catch (error) {
    socket.destroy();
    if (error.code !== 'ENOENT') throw error;
  }
}

async function acquire(signal) {
  const existing = await dial();
  if (existing) return existing;
  // A separate pipe serializes elevation prompts across independent CLI processes.
  const gate = createServer(socket => socket.destroy());
  let child;
  try {
    try { await listen(gate, pipe + '-startup'); }
    catch (error) { if (error.code !== 'EADDRINUSE') throw error; }
    if (gate.listening) {
      const current = await dial();
      if (current) return current;
      signal.throwIfAborted();
      await mkdir(folder, { recursive: true });
      const key = nonce();
      await writeFile(file, key, { mode: 0o600 });
      child = await launchElevatedNode(fileURLToPath(new URL('./helper.js', import.meta.url)), proof(key, 'launch'));
    }
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      await sleep(100, undefined, { signal });
      if (child && child.poll() !== null) throw new Error('Admin helper exited before accepting a request.');
      const current = await dial();
      if (current) return current;
      if (!child) {
        const probe = connect(pipe + '-startup');
        try { await once(probe, 'connect'); }
        catch { throw new Error('Admin startup cancelled or unavailable.'); }
        finally { probe.destroy(); }
      }
    }
    throw new Error('Timed out waiting for admin helper.');
  } finally {
    child?.close();
    if (gate.listening) gate.close();
  }
}

export async function requestAdmin(request, signal) {
  const socket = await acquire(signal);
  const cancel = () => socket.destroy();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    const key = await sessionKey();
    const challenge = nonce();
    socket.write(JSON.stringify({ challenge }) + '\n');
    const hello = await receive(socket, 512);
    if (hello.proof !== proof(key, 'server:' + challenge)) throw new Error('Unexpected admin helper.');
    const payload = JSON.stringify({ request, cwd: process.cwd(), env: process.env });
    signal.throwIfAborted();
    socket.write(JSON.stringify({ payload, proof: proof(key, hello.challenge + payload) }) + '\n');
    let response;
    try {
      response = await receive(socket, 32 * 1024 * 1024);
    } catch (error) {
      response = { error: error.message, code: 'IT_WORKER_LOST' };
    }
    if (response.code === 'IT_WORKER_LOST' && ['sendText', 'sendKeys'].includes(request.method)) {
      throw Object.assign(new Error('Admin confirmation lost. Check the pane with it read before retrying.'),
        { code: 'IT_SEND_UNCERTAIN' });
    }
    if (response.error) throw Object.assign(new Error(response.error), { code: response.code });
    return response.result;
  } finally {
    signal.removeEventListener('abort', cancel);
    socket.destroy();
  }
}
