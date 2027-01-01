import { perform } from './runtime.js';
import { processInfo } from './windows.js';

if (!process.send || !processInfo(process.pid).elevated) throw new Error('Expected an elevated child process.');
const controller = new AbortController();
process.once('disconnect', () => controller.abort());
process.once('message', async ({ request, env, cwd }) => {
  process.on('message', () => controller.abort());
  let lastClosed = false;
  try {
    // Apply the caller's environment only after the fixed worker and its dependencies have loaded.
    process.chdir(cwd);
    for (const name of Object.keys(process.env)) if (!Object.hasOwn(env, name)) delete process.env[name];
    Object.assign(process.env, env);
    const result = await perform(request, controller.signal, () => { lastClosed = true; });
    if (process.connected) process.send({ result, lastClosed });
  } catch (error) {
    if (process.connected) process.send({ error: error.message, code: error.code });
  } finally {
    if (process.connected) process.disconnect();
  }
});
