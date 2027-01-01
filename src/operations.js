import { LayoutChanged } from './terminal.js';
import { canonical, tree } from './tree.js';
import { identifyDiff } from './diff.js';

const names = { readPane: 'read_pane', sendText: 'send_text', sendKeys: 'send_keys', splitPane: 'split_pane',
  listProfiles: 'list_profiles', activePane: 'active_pane', paneStatus: 'pane_status', createTab: 'create_tab',
  captureTab: 'capture_tab', startWindow: 'start_window', setWindowState: 'set_window_state' };
const commands = { read: 'read_pane', send: 'send_text', keys: 'send_keys', split: 'split_pane', profiles: 'list_profiles',
  active: 'active_pane', tab: 'create_tab', screenshot: 'capture_tab', start: 'start_window' };

export async function operate(terminal, history, method, args, { signal, verbose, cwd = process.cwd() } = {}) {
  if (method === 'history') {
    if (!history) throw new Error('History unavailable.');
    const filter = Object.hasOwn(commands, args.tool) ? commands[args.tool] : args.tool;
    const { entries, mode } = history.list({ ...args, tool: filter });
    return { mode, entries: entries.map(entry => Object.fromEntries(Object.entries(entry)
      .filter(([key, value]) => value != null && (key !== 'context_id' || verbose)))) };
  }
  const opts = { signal, observe: history?.observe };
  async function scan() {
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted();
      try {
        return tree(await terminal.listTerminals({ depth: 'panes', details: false }, opts));
      } catch (error) {
        if (!(error instanceof LayoutChanged) || attempt >= 3) throw error;
      }
    }
  }
  const timestamp = new Date().toISOString();
  const values = { ...args };
  let tool = args.state ?? names[method] ?? args.kind ?? method;
  let result, failure;
  async function execute() {
    if (method === 'listTerminals') return (await scan()).view(args.kind, args.target, verbose);
    if (method === 'info') {
      const uuid = canonical(args.target);
      const n = uuid ? null : (await scan()).find(args.target);
      const session_id = uuid ? args.target : n.session_id;
      Object.assign(values, { session_id, window_id: n?.window_id, tab_id: n?.tab_id });
      if (session_id) {
        const process = await terminal.paneStatus({ session_id, tree: args.tree }, opts);
        return { type: 'pane', id: n?.id ?? session_id, ...n?.fields,
          ...(n && { path: n.path }), ...(verbose && { session_id }),
          pid: process.pid ?? n?.fields.pid, process_state: process.state, ...(args.tree && { tree: process.tree }),
          ...(process.has_exit_code && { process_exit_code: process.exit_code }) };
      }
      if (n.parent) {
        return { type: 'tab', id: n.id, window: n.parent.id, ...n.fields,
          panes: n.children.map(p => p.id) };
      }
      const candidates = n.children.flatMap(t => t.children.map(p => ({
        window_id: p.window_id, tab_id: p.tab_id, session_id: p.session_id, pid: p.fields.pid,
      }))).filter(p => p.pid);
      const { pid, ...details } = await terminal.windowInfo({ window_id: n.window_id, candidates }, opts);
      return { type: 'window', id: n.id, ...n.fields, ...details, ...(verbose && { pid }), tabs: n.children.map(t => t.id) };
    }
    if (method === 'activePane') {
      const current = await terminal.activePane({}, opts);
      const n = (await scan()).find(current.session_id);
      values.session_id = n.session_id;
      return { id: n.id, path: n.path, ...n.fields, ...(verbose && { session_id: n.session_id }) };
    }
    const target = args.target ?? args.session_id;
    let node;
    const direct = canonical(args.session_id) && ['readPane', 'sendText', 'sendKeys', 'paneStatus'].includes(method);
    if (target && !direct) {
      node = (await scan()).find(target);
      if (['close', 'setWindowState', 'captureTab', 'createTab', 'focus'].includes(method)) {
        const check = (await scan()).find(target);
        if (check.window_id !== node.window_id || check.tab_id !== node.tab_id || check.hash !== node.hash || check.path !== node.path) {
          throw new Error('Layout changed. Refresh it list.');
        }
        node = check;
      }
      const { session_id, window_id, tab_id } = node;
      Object.assign(values, { session_id, window_id, tab_id });
      if (args.session_id && !session_id) throw new Error('Expected a pane.');
      if (['createTab', 'setWindowState'].includes(method) && node.parent) throw new Error('Expected a window.');
      if (method === 'captureTab' && session_id) throw new Error('Expected a tab or window.');
      if (method === 'close') {
        if (session_id) {
          tool = 'close_pane';
          return terminal.closePane(values, opts);
        }
        if (!node.parent) {
          tool = 'close_window';
          return terminal.closeWindow(values, opts);
        }
        if (node.children.length !== 1) throw new Error('No atomic tab close. Select individual panes explicitly.');
        tool = 'close_pane';
        values.session_id = node.children[0].session_id;
        return terminal.closePane(values, opts);
      }
      if (method === 'focus') {
        if (!node.parent) return terminal.setWindowState({ window_id, state: 'restore', foreground: true }, opts);
        const pane = session_id ? node : node.children.find(p => p.fields.is_active) ?? node.children[0];
        values.session_id = pane.session_id;
        return terminal.focusPane(values, opts);
      }
    }
    if (typeof method !== 'string' || (!Object.hasOwn(names, method) && method !== 'doctor')) throw new Error('Unknown command.');
    return terminal[method](values, opts);
  }

  try {
    result = await execute();
    const snapshot = output => history?.diff(values, output) ??
      { ...output, ...identifyDiff(null, output.content), base_saved: false };
    if (['startWindow', 'createTab', 'splitPane'].includes(method) && !result.pending && result.ok !== false) {
      // The command has already been submitted. Never turn a failed lookup into a retry.
      try {
        const updated = await scan();
        const created = method === 'startWindow'
          ? updated.windows.find(w => w.window_id === result.window_id)
          : updated.find(result.session_id);
        if (created?.id) return { ...result, id: created.id, path: created.path };
      } catch { /* The new session may still be starting. */ }
      return { ...result, pending: true, note: 'Refresh it list before taking further action.' };
    }
    if (values.reader && method === 'readPane') return snapshot(result);
    if (values.reader && result.output) return { ...result, output: snapshot(result.output) };
    return result;
  } catch (error) {
    failure = error.message;
    throw error;
  } finally {
    history?.record(tool, values, timestamp, result, failure, cwd);
  }
}
