import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { encodeKeys } from './keys.js';
import { inspectSystem, processTree, consoleOwners, listNativeWindows, isWindowPresent, changeWindowState, closeNativeWindow, launchTerminalWindow } from './windows.js';
import { hasEmptyTabStrip, captureTab } from './capture.js';
export { inspectSystem } from './windows.js';

export class LayoutChanged extends Error {}

const run = promisify(execFile);
const releaseClsid = '{A2E4F6B8-1C3D-4E5F-A6B7-C8D9E0F1A2B3}';
const fullBufferLineLimit = 2147483647; // Maximum signed 32-bit line limit accepted by wtcli.

const isTerminalPane = pane => pane.is_agent_pane !== true;
const compact = fields => Object.fromEntries(Object.entries(fields)
  .filter(([, value]) => value != null && value !== '' && value !== false));

function paneSummary({ session_id, pid, title, cwd, is_active, size, shell, shell_version }) {
  return compact({ session_id, pid: Number.isInteger(pid) && pid > 0 ? pid : undefined, title, cwd, is_active, shell, shell_version,
    size: size?.columns > 0 && size.rows > 0 ? `${size.columns}x${size.rows}` : undefined });
}

export function createTerminal(initialSystem, { inspect: inspectOS = inspectSystem, execute = run, launch = launchTerminalWindow,
  owners = consoleOwners, nativeWindows = listNativeWindows, closeHost = closeNativeWindow,
  present = isWindowPresent, emptyStrip = hasEmptyTabStrip } = {}) {
  const mode = initialSystem.elevated ? 'admin' : 'user';
  const shutdown = new AbortController();
  const timeoutMs = 15000;
  async function inspect(signal, includeTree = false) {
    return inspectOS(signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal, includeTree);
  }
  function availability(system) {
    if (!system.installation) throw new Error('Nie zainstalowano Microsoft Intelligent Terminal.');
    return {
      active: system.processes.some(p => p.identified && p.elevated === (mode === 'admin')),
      unknown: system.processes.some(p => !p.identified || p.elevated === null),
    };
  }
  async function cli(args, { signal, mutation = false, system, observe } = {}) {
    system ??= await inspect(signal);
    const state = availability(system);
    if (!state.active) {
      const detail = state.unknown ? 'Nie można ustalić dostępności części procesów.' : 'Brak działającego terminala na tym poziomie uprawnień.';
      throw new Error(`${detail} Tryb: ${mode}. Uruchom Intelligent Terminal w tym trybie.`);
    }
    if (signal?.aborted || shutdown.signal.aborted) throw new Error('Operacja anulowana.');
    try {
      const { stdout } = await execute(system.installation.wtcli, ['--json', ...args], {
        encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024,
        signal: signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal,
        env: { ...process.env, WT_COM_CLSID: releaseClsid },
      });
      const result = JSON.parse(stdout.replace(/^\uFEFF/, ''));
      observe?.(args[0], result);
      return result;
    } catch (error) {
      const uncertain = mutation ? ' Nie ponawiaj automatycznie operacji: mogła już zostać wykonana.' : '';
      if (mutation && args[0] === 'send-keys' && (error.name === 'AbortError' || error.killed ||
          error.code === 'ETIMEDOUT' || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || error instanceof SyntaxError)) {
        const reason = error.name === 'AbortError' ? 'Operacja anulowana.' :
          error.killed || error.code === 'ETIMEDOUT' ? 'Przekroczono limit czasu.' : 'Brak poprawnego potwierdzenia.';
        throw Object.assign(new Error(reason + uncertain + ' Sprawdź panel przez it read.', { cause: error }),
          { code: 'IT_SEND_UNCERTAIN' });
      }
      if (error.name === 'AbortError') throw new Error(`Operacja anulowana.${uncertain}`);
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error(`Odpowiedź CLI przekroczyła limit 8 MiB.${uncertain}`, { cause: error });
      if (error.killed || error.code === 'ETIMEDOUT') throw new Error(`Przekroczono limit ${timeoutMs / 1000} s.${uncertain}`);
      throw new Error(`wtcli: ${error.stderr?.trim() || error.message}.${uncertain}`, { cause: error });
    }
  }
  async function listWindows(options) {
    const system = options?.system ?? await inspect(options?.signal);
    const state = availability(system);
    const needs_uac = mode === 'user' && system.processes.some(p => p.identified && p.elevated === true);
    const connection = needs_uac ? { mode, needs_uac } : { mode };
    if (!state.active && !state.unknown) return { ...connection, windows: [] };
    const result = await cli(['list-windows'], options);
    if (!Array.isArray(result.windows)) throw new Error('Niepoprawna lista okien z wtcli.');
    return { ...connection, ...result };
  }
  async function listTabs({ window_id }, options) {
    return cli(['list-tabs', '-w', String(window_id)], options);
  }
  async function listPanes({ window_id, tab_id } = {}, options) {
    if (tab_id !== undefined && window_id === undefined) throw new Error('tab_id wymaga window_id.');
    const tabs = tab_id === undefined ? (await listTabs({ window_id }, options)).tabs : [{ window_id, tab_id }];
    const panes = [];
    for (const tab of tabs) panes.push(...(await cli(['list-panes', '-w', String(tab.window_id), '-t', String(tab.tab_id)], options)).panes);
    return { mode, panes };
  }
  async function doctor(_, options) {
    const system = options?.system ?? await inspect(options?.signal);
    const report = { mode, pid: process.pid, node: process.version, installation: system.installation,
      processes: system.processes, connected: false, cli_available: false, needs_uac: false,
      notes: [] };
    if (!system.installation) { report.notes.push('Zainstaluj Microsoft Intelligent Terminal.'); return report; }
    try { await access(system.installation.wtcli); report.cli_available = true; }
    catch { report.notes.push('Brak wtcli.exe w pakiecie.'); return report; }
    report.needs_uac = mode === 'user' && system.processes.some(p => p.identified && p.elevated === true);
    if (report.needs_uac) report.notes.push('Wykryto terminal administratora. Aby go obsłużyć, użyj it --admin i zatwierdź UAC.');
    if (!availability(system).active) { report.notes.push('Brak potwierdzonej instancji w tym trybie. Diagnostyka jej nie uruchamia.'); return report; }
    try {
      const info = await cli(['info'], options);
      report.connected = info.connected === true;
      report.protocol_version = info.protocol_version;
      report.methods = info.methods;
    } catch (error) { report.notes.push(error.message); }
    return report;
  }
  const flags = (values, mapping) => Object.entries(mapping).flatMap(([key, flag]) => values[key] === undefined ? [] : [flag, String(values[key])]);
  const mutate = (args, options) => cli(args, { ...options, mutation: true });
  async function startWindow(_, options) {
    const { installation } = options.system;
    if (!installation?.executable) throw new Error('Nie znaleziono pliku wykonywalnego Microsoft Intelligent Terminal.');
    const before = availability(options.system).active ? await listWindows(options) : { windows: [] };
    const existing = new Set(before.windows.map(window => window.window_id));
    options.signal?.throwIfAborted();
    const launched = await launch(installation.launcher || installation.executable);
    const deadline = Date.now() + 10000;
    let lastError;
    while (Date.now() < deadline) {
      if (options.signal?.aborted || shutdown.signal.aborted) {
        throw new Error('Oczekiwanie anulowane. Okno mogło już zostać uruchomione. Nie ponawiaj automatycznie.');
      }
      const system = await inspect(options.signal);
      try {
        const { windows } = await listWindows({ ...options, system });
        const created = windows.filter(window => !existing.has(window.window_id));
        if (created.length) {
          return { mode, started: true, pid: launched.pid, windows: created,
            ...(created.length === 1 ? { window_id: created[0].window_id } :
              { note: 'Several new windows appeared. List terminals to identify the intended window.' }) };
        }
      } catch (error) { lastError = error.message; }
      await delay(200);
    }
    return { mode, started: true, pid: launched.pid, pending: true, windows: [],
      note: 'The launch was submitted, but no new API window was confirmed. Check it list or doctor before retrying.',
      ...(lastError ? { error: lastError } : {}) };
  }
  async function readPane({ session_id, max_lines = 200, last_prompt = false }, options) {
    const capture = (limit, ...flags) => cli(['capture-pane', '-t', session_id, '-l', String(limit), ...flags], options);
    if (last_prompt) return capture(max_lines, '--last-prompt');

    let buffer;
    try {
      buffer = await capture(fullBufferLineLimit);
    } catch (error) {
      if (error.cause?.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error;
      const tail = await capture(max_lines);
      return { ...tail, buffer_line_count: tail.truncated ? null : tail.line_count };
    }

    const buffer_line_count = buffer.truncated ? null : buffer.line_count;
    if (buffer.line_count <= max_lines) return { ...buffer, buffer_line_count };
    // Match wtcli, which omits empty lines before the first nonempty line of the returned tail.
    const content = buffer.content.split('\n').slice(-max_lines).join('\n').replace(/^\n+/, '');
    return { ...buffer, content, line_count: max_lines, truncated: true, buffer_line_count };
  }
  async function readAfter(sent, { session_id, read_after_ms, max_lines }, options) {
    if (read_after_ms === undefined || sent.ok === false) return sent;
    try {
      if (read_after_ms > 0) {
        const signal = options.signal ? AbortSignal.any([options.signal, shutdown.signal]) : shutdown.signal;
        await delay(read_after_ms, undefined, { signal });
      }
      return { ...sent, output: await readPane({ session_id, max_lines }, options) };
    } catch (error) {
      return { ...sent, sent: true, output_error: error.message };
    }
  }
  // Probe all relevant consoles in one short-lived process. Never reuse a mapping across calls.
  async function resolveWindows(panes, { system, signal }) {
    const handles = await owners(panes, signal);
    const windows = nativeWindows(system);
    const matches = new Map();
    for (const pane of panes) {
      const handle = handles[pane.pid];
      if (!handle) continue;
      const match = windows.find(w => w.native_id === handle);
      const id = pane.window_id;
      if (!match || (matches.has(id) && matches.get(id)?.window !== match)) matches.set(id, null);
      else matches.set(id, { window: match, pane });
    }
    return matches;
  }

  async function resolveWindow(window_id, options, candidates) {
    const panes = candidates ?? (await listPanes({ window_id }, options)).panes;
    const match = (await resolveWindows(panes, options)).get(window_id);
    if (!match) throw new Error('Cannot identify this window from its live panes. Refresh it list.');
    // The pane could have moved to another window while we queried its console.
    const { pane, window } = match;
    const current = await listPanes({ window_id, tab_id: pane.tab_id }, options);
    if (!current.panes.some(p => p.session_id === pane.session_id && p.pid === pane.pid && p.window_id === window_id)) {
      throw new Error('The pane moved or exited. Refresh it list.');
    }
    return window;
  }

  // With an explicit tab but no window filter, wtcli returns that tab from every window.
  async function firstTabPanes(options) {
    return (await cli(['list-panes', '-t', '0'], options)).panes;
  }

  async function addWindowDetails(result, panes, options) {
    if (!result.windows.length) return result;
    let matches;
    try { matches = await resolveWindows(panes ?? await firstTabPanes(options), options); }
    catch { options.signal.throwIfAborted(); }
    for (const window of result.windows) {
      const match = matches?.get(window.window_id)?.window;
      if (match) Object.assign(window, compact({
        pid: match.pid, minimized: match.minimized, maximized: match.maximized, foreground: match.foreground,
      }));
    }
    return result;
  }

  async function listTerminals({ depth = 'panes', window_id, tab_id, details = true }, options) {
    const { windows, ...connection } = await listWindows(options);
    const result = { ...connection, windows: [] };
    const sources = [];
    // Window zero selects all windows. One tab index can be queried across them.
    const batch = windows.length > 1 && window_id === undefined && depth !== 'windows';
    const allTabs = batch ? (await listTabs({ window_id: 0 }, options)).tabs : null;
    async function readGroups(tabs, host) {
      const groups = new Map();
      const indices = new Set(tabs.map(t => t.tab_id).filter(id => tab_id === undefined || id === tab_id));
      const pending = indices.values();
      let failure;
      // Drain in-flight reads before a layout retry starts another scan.
      async function worker() {
        for (const index of pending) {
          if (failure) return;
          try {
            const result = host === undefined
              ? await cli(['list-panes', '-t', String(index)], options)
              : await listPanes({ window_id: host, tab_id: index }, options);
            groups.set(index, result.panes);
          } catch (error) { failure ??= error; }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, indices.size) }, worker));
      if (failure) throw failure;
      return groups;
    }
    const shared = batch && depth === 'panes' ? await readGroups(allTabs) : null;
    for (const window of windows) {
      if (window_id !== undefined && window.window_id !== window_id) continue;
      const item = compact({ window_id: window.window_id, title: window.title, is_focused: window.is_focused });
      if (depth !== 'windows') {
        item.tabs = [];
        const tabs = batch ? allTabs.filter(t => t.window_id === window.window_id) : (await listTabs(window, options)).tabs;
        if (window.tab_count != null && window.tab_count !== tabs.length) throw new LayoutChanged('Window layout changed. Refresh it list.');
        const groups = depth === 'panes' ? shared ?? await readGroups(tabs, window.window_id) : null;
        for (const tab of tabs) {
          if (tab_id !== undefined && tab.tab_id !== tab_id) continue;
          const entry = compact({ tab_id: tab.tab_id, title: tab.title, is_active: tab.is_active });
          if (depth === 'panes') {
            const group = groups.get(tab.tab_id);
            const panes = batch ? group.filter(p => p.window_id === window.window_id) : group;
            if (tab.pane_count != null && panes.length < tab.pane_count) throw new LayoutChanged('Incomplete pane list. Refresh it list.');
            sources.push(...panes);
            entry.panes = panes.filter(isTerminalPane).map(paneSummary);
          }
          item.tabs.push(entry);
        }
        if (tab_id !== undefined && !item.tabs.length) continue;
      }
      result.windows.push(item);
    }
    return details ? addWindowDetails(result, depth === 'panes' ? sources : null, options) : result;
  }

  async function lastPaneWindow(session_id, options) {
    const key = id => id.replace(/[{}]/g, '').toLowerCase();
    const isTarget = p => key(p.session_id) === key(session_id);
    // Eliminate windows with another terminal in tab zero in one call.
    const first = (await firstTabPanes(options)).filter(isTerminalPane);
    const direct = first.find(isTarget);
    const candidates = direct ? [direct] : (await listWindows(options)).windows;
    for (const { window_id } of candidates) {
      if (first.some(p => p.window_id === window_id && !isTarget(p))) continue;
      const { panes } = await listPanes({ window_id }, options);
      const terminals = panes.filter(isTerminalPane);
      if (terminals.length !== 1 || !isTarget(terminals[0])) continue;
      return { ...await resolveWindow(window_id, options, terminals), window_id };
    }
  }

  async function onlyAgentsRemain(window, options) {
    const { tabs } = await listTabs(window, options);
    if (!tabs.length || tabs.length !== window.tab_count) return false;
    for (const tab of tabs) {
      const { panes } = await listPanes({ window_id: window.window_id, tab_id: tab.tab_id }, options);
      if (!panes.length || panes.length < tab.pane_count || panes.some(isTerminalPane)) return false;
    }
    return true;
  }

  async function closePane({ session_id }, options) {
    let last;
    try { last = await lastPaneWindow(session_id, options); }
    catch { options.signal.throwIfAborted(); } // The pane can still be closed by its session ID.
    const result = await mutate(['kill-pane', '-t', session_id], options);
    if (!last || !result.ok) return result;
    const { native_id, pid, window_id } = last;
    const response = { ...result, window_id };
    const pending = { ...response, window_closed: false, pending: true,
      note: 'Pane closure requested. Window closure is unconfirmed. Do not retry automatically.' };
    try {
      // Allow Terminal to close its own window first. Missing API data alone never authorizes closure.
      for (let i = 0; i < 6; i++) {
        await delay(80, undefined, { signal: options.signal });
        if (!present(native_id, pid)) return { ...response, window_closed: true };
      }
      const { windows } = await listWindows(options);
      const window = windows.find(w => w.window_id === window_id);
      const canClose = !window || window.tab_count === 0
        ? emptyStrip(native_id)
        : await onlyAgentsRemain(window, options);
      if (!present(native_id, pid)) return { ...response, window_closed: true };
      if (!canClose) return pending;
      const closed = await closeHost(options.system, last, options.signal);
      return closed.closed ? { ...response, window_closed: true } : pending;
    } catch { return pending; }
  }

  const api = {
    mode, close: () => shutdown.abort(), doctor, startWindow, listTerminals,
    windowInfo: async ({ window_id, candidates }, options) => {
      const window = await resolveWindow(window_id, options, candidates);
      return { pid: window.pid, state: window.minimized ? 'minimized' : window.maximized ? 'maximized' : 'normal',
        foreground: !!window.foreground };
    },
    closeWindow: async ({ window_id }, options) => {
      const target = await resolveWindow(window_id, options);
      return { mode, window_id, ...await closeHost(options.system, target, options.signal) };
    },
    captureTab: async ({ window_id, tab_id }, options) => {
      const target = await resolveWindow(window_id, options);
      const readTabs = async () => (await listTabs({ window_id }, options)).tabs;
      return { mode, window_id, ...await captureTab(options.system,
        { ...target, tabs: await readTabs(), tab_id, readTabs }, options.signal) };
    },
    setWindowState: async ({ window_id, state, foreground }, options) => {
      const target = await resolveWindow(window_id, options);
      return { mode, window_id, ...await changeWindowState(options.system, { ...target, state, foreground }, options.signal) };
    },
    listProfiles: async (_, options) => ({ mode, ...await cli(['list-profiles'], options) }),
    activePane: async (_, options) => {
      const pane = await cli(['active-pane'], options);
      if (!isTerminalPane(pane) || !pane.session_id) throw new Error('No active terminal pane. Check it list.');
      return { mode, window_id: pane.window_id, tab_id: pane.tab_id, ...paneSummary(pane) };
    },
    readPane,
    paneStatus: async ({ session_id, tree }, options) => {
      const status = await cli(['pane-status', '-t', session_id], options);
      if (tree) status.tree = status.state === 'running' ? processTree(status.pid, options.system.snapshot) : { incomplete: true };
      return status;
    },
    sendText: async (values, options) => {
      const { session_id, text, enter = false } = values;
      const sent = text || enter
        ? await mutate(['send-keys', '-t', session_id, '--raw', '--', text + (enter ? '\r' : '')], options)
        : { ok: true, session_id };
      return readAfter(sent, values, options);
    },
    sendKeys: async (values, options) => {
      const { session_id, keys, keymap = 'xterm' } = values;
      const sent = await mutate(['send-keys', '-t', session_id, '--raw', '--', encodeKeys(keys, keymap)], options);
      return readAfter(sent, values, options);
    },
    createTab: async (values, options) => mutate(['new-tab', ...flags(values, { window_id: '-w', profile: '-p', command: '-c', title: '-n', cwd: '-d' }), ...(values.background ? ['--background'] : [])], options),
    splitPane: async (values, options) => mutate(['split-pane', '-t', values.session_id, ...flags(values, { direction: '-d', size: '-s', command: '-c', profile: '-p' })], options),
    closePane,
    focusPane: async ({ session_id }, options) => mutate(['focus-pane', '-t', session_id], options),
  };
  const mutating = new Set(['startWindow', 'closeWindow', 'sendText', 'sendKeys', 'createTab', 'splitPane', 'closePane', 'focusPane', 'setWindowState', 'captureTab']);
  let mutations = Promise.resolve();
  // One fresh OS snapshot per tool call, shared by its CLI sub-operations.
  for (const [name, method] of Object.entries(api)) {
    if (typeof method === 'function' && name !== 'close') {
      api[name] = (values = {}, options = {}) => {
        const signal = options.signal ? AbortSignal.any([options.signal, shutdown.signal]) : shutdown.signal;
        const invoke = async () => method(values, { ...options, signal, system: await inspect(signal, name === 'paneStatus' && values.tree) });
        if (!mutating.has(name)) return invoke();
        const operation = mutations.then(invoke);
        mutations = operation.catch(() => {});
        return operation;
      };
    }
  }
  return api;
}
