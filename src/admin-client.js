import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { fileURLToPath } from 'node:url';

// Discovery uses the shared local schema; only tool calls start the elevated server.
export function createAdminClient(connect = async signal => {
  const client = new Client({ name: 'intelligent-terminal-admin-launcher', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./index.js', import.meta.url)), '--admin-launcher'],
    stderr: 'inherit',
  });
  const abort = () => { void transport.close(); };
  signal.addEventListener('abort', abort, { once: true });
  try { await client.connect(transport, { timeout: 130000 }); }
  catch (error) { await client.close(); throw error; }
  finally { signal.removeEventListener('abort', abort); }
  return client;
}) {
  let connection;
  let closed = false;
  const shutdown = new AbortController();
  async function getClient() {
    if (closed) throw new Error('Administrator connection is closed.');
    if (!connection) {
      connection = Promise.resolve().then(() => connect(shutdown.signal)).catch(error => { connection = undefined; throw error; });
    }
    const client = await connection;
    if (closed) { await client.close(); throw new Error('Administrator connection is closed.'); }
    return client;
  }
  return {
    async call(name, args, signal) {
      const client = await getClient();
      return client.callTool({ name, arguments: args }, undefined, { signal, timeout: 130000 });
    },
    async close() {
      if (closed) return;
      closed = true;
      shutdown.abort();
      if (connection) await connection.then(client => client.close()).catch(() => {});
    },
  };
}
