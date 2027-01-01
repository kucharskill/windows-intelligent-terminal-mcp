import { createTerminal, inspectSystem } from './terminal.js';
import { openHistory } from './history.js';
import { operate } from './operations.js';

export async function perform({ method, args, verbose }, signal, lastClosed) {
  signal.throwIfAborted();
  const system = inspectSystem(signal);
  if (system.elevated == null) throw new Error('Cannot determine process privileges.');
  const terminal = createTerminal(system);
  const history = openHistory(terminal.mode);
  try {
    const result = await operate(terminal, history, method, args, { signal, verbose });
    if (lastClosed && method === 'close' && !result.pending && (result.closed || result.window_closed || result.ok)) {
      try {
        const { windows } = await terminal.listTerminals({ depth: 'panes' }, { signal });
        if (windows.every(w => w.tabs.every(t => !t.panes.length))) lastClosed();
      } catch { /* An incomplete scan cannot confirm that the last session closed. */ }
    }
    return result;
  } finally {
    history?.close();
    terminal.close();
  }
}
