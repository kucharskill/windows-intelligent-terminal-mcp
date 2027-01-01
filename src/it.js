#!/usr/bin/env node
import { buildCli, resultCode, errorCode } from './cli.js';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const controller = new AbortController();
const cancel = () => {
  controller.abort();
  if (process.stdin.readableFlowing !== null) process.stdin.destroy();
};
process.once('SIGINT', cancel);
process.once('SIGTERM', cancel);

async function invoke(method, args, { admin, verbose }) {
  const { signal } = controller;
  const { processInfo } = await import('./windows.js');
  const elevated = processInfo(process.pid).elevated;
  if (elevated == null) throw new Error('Cannot determine process privileges.');
  const request = { method, args, verbose };
  let result;
  if (admin && !elevated) {
    const { requestAdmin } = await import('./admin.js');
    result = await requestAdmin(request, signal);
  } else {
    const { perform } = await import('./runtime.js');
    result = await perform(request, signal);
  }
  if (method === 'captureTab') {
    const { data, ...info } = result;
    const path = resolve(args.output ?? join(tmpdir(), 'it-' + randomUUID() + '.png'));
    await writeFile(path, Buffer.from(data, 'base64'), { flag: 'wx' });
    return { ...info, path };
  }
  process.exitCode = resultCode(method, result);
  return result;
}

try {
  await buildCli(invoke, { signal: controller.signal }).parseAsync();
} catch (error) {
  console.error(error.message);
  process.exitCode = errorCode(error, controller.signal.aborted);
}
