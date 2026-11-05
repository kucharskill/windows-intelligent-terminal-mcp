import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { listWindows } from './terminal.js';

function createServer() {
  const server = new McpServer({ name: 'intelligent-terminal-mcp', version: '0.1.0' });
  server.registerTool('list_windows', {
    description: 'List Intelligent Terminal windows accessible at this process privilege level. The CLI may activate Terminal if it is not running.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async () => {
    try {
      const result = await listWindows();
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  });
  return server;
}

try {
  if (process.platform !== 'win32') throw new Error('Ta aplikacja wymaga Windows.');
  if (process.argv.includes('--list')) {
    console.log(JSON.stringify(await listWindows(), null, 2));
  } else if (process.argv.length > 2) {
    throw new Error('Użycie: node src/index.js [--list]');
  } else {
    serveStdio(createServer);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
