import { DatabaseSync } from 'node:sqlite';
import { existsSync, linkSync, mkdirSync, renameSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname, join, win32 } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

export const historyPath = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
  'windows-intelligent-terminal-mcp', 'history', 'interactions.sqlite');
const legacyPath = fileURLToPath(new URL('../runtime/interactions.sqlite', import.meta.url));

export function migrateHistory(source, destination) {
  if (existsSync(destination) || !existsSync(source)) return;
  mkdirSync(dirname(destination), { recursive: true });
  const staging = destination + '.migration-' + randomUUID();
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('VACUUM INTO ?').run(staging);
    try { linkSync(staging, destination); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  } finally {
    db.close();
    if (existsSync(staging)) unlinkSync(staging);
  }
}

function open(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout = 100');
    const check = db.prepare('PRAGMA quick_check(1)').get();
    if (check.quick_check !== 'ok') throw Object.assign(new Error('SQLite quick_check failed'), { errcode: 11 });
    db.exec(`CREATE TABLE IF NOT EXISTS interactions (
      id INTEGER PRIMARY KEY,
      timestamp TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      tool TEXT NOT NULL,
      session_id TEXT,
      window_id INTEGER,
      tab_id INTEGER,
      native_id TEXT,
      command TEXT,
      enter_pressed INTEGER,
      output TEXT,
      status TEXT NOT NULL,
      error TEXT
    );
    CREATE INDEX IF NOT EXISTS interactions_connection ON interactions(connection_id, id);
    CREATE INDEX IF NOT EXISTS interactions_pane ON interactions(session_id, id);`);
    const columns = () => new Set(db.prepare('PRAGMA table_info(interactions)').all().map(column => column.name));
    const existing = columns();
    for (const column of ['project_cwd', 'tab_title', 'window_title']) {
      if (existing.has(column)) continue;
      try { db.exec(`ALTER TABLE interactions ADD COLUMN ${column} TEXT`); }
      catch (error) { if (!columns().has(column)) throw error; } // A concurrent startup may have added it.
    }
    db.exec(`CREATE INDEX IF NOT EXISTS interactions_time ON interactions(mode, timestamp, id);
      CREATE INDEX IF NOT EXISTS interactions_project ON interactions(mode, project_cwd, timestamp, id);`);
    const insert = db.prepare(`INSERT INTO interactions
      (timestamp, connection_id, mode, tool, session_id, window_id, tab_id, native_id, command, enter_pressed, output, status, error, project_cwd, tab_title, window_title)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    return { db, insert };
  } catch (error) {
    db.close();
    throw error;
  }
}

const isCorrupt = error => [11, 26].includes(error.errcode & 0xff); // SQLITE_CORRUPT, SQLITE_NOTADB
const normalizeProject = path => win32.resolve(path).toLowerCase();
const paneKey = id => typeof id === 'string' ? id.replace(/[{}]/g, '').toLowerCase() : undefined;
const tabKey = ({ window_id, tab_id }) => `${window_id}:${tab_id}`;

function recover(path) {
  const lock = path + '.recovery';
  mkdirSync(lock);
  try {
    // Another process may already have replaced the damaged database.
    try { return open(path); }
    catch (error) { if (!isCorrupt(error)) throw error; }
    const archive = path + '.corrupt-' + randomUUID();
    for (const suffix of ['-journal', '-wal', '-shm', '']) {
      try { renameSync(path + suffix, archive + suffix); }
      catch (error) { if (suffix === '' || error.code !== 'ENOENT') throw error; }
    }
    return open(path);
  } finally { rmdirSync(lock); }
}

export function openHistory(mode, { path = historyPath, warn = console.error } = {}) {
  const connectionId = randomUUID();
  let storage;
  try {
    mkdirSync(dirname(path), { recursive: true });
    if (path === historyPath) {
      try { migrateHistory(legacyPath, path); }
      catch (error) {
        warn(`History migration failed; using the original database. ${error.message}`);
        path = legacyPath;
      }
    }
    try { storage = open(path); }
    catch (error) {
      if (!isCorrupt(error)) throw error;
      storage = recover(path);
      warn('Historia SQLite: otwarto bazę po wykryciu uszkodzenia.');
    }
  } catch (error) {
    try {
      const fallback = join(dirname(path), `interactions-${connectionId}.sqlite`);
      storage = open(fallback);
      warn(`Historia SQLite: używam osobnej bazy ${fallback}. ${error.message}`);
    } catch (fallbackError) {
      warn(`Historia SQLite niedostępna: ${fallbackError.message}`);
      return null;
    }
  }

  let warned = false;
  // Cache titles and pane relationships from terminal replies.
  const windows = new Map(), tabs = new Map(), panes = new Map(), nativeWindows = new Map();
  return {
    close: () => storage.db.close(),
    contextId: connectionId,
    observe(operation, result) {
      if (operation === 'list-windows' && Array.isArray(result?.windows)) {
        windows.clear();
        for (const window of result.windows) if (window) windows.set(window.window_id, window.title);
      }
      if (operation === 'list-tabs' && Array.isArray(result?.tabs)) {
        for (const tab of result.tabs) if (tab) tabs.set(tabKey(tab), tab.title);
      }
      if (operation === 'list-panes' || operation === 'active-pane') {
        for (const pane of Array.isArray(result?.panes) ? result.panes : [result]) {
          if (typeof pane?.session_id === 'string') panes.set(paneKey(pane.session_id), { window_id: pane.window_id, tab_id: pane.tab_id });
        }
      }
      if (operation === 'list_native_windows') {
        nativeWindows.clear();
        for (const window of result.windows ?? []) nativeWindows.set(window.native_id, window.title);
      }
    },
    list({ start_at, end_at, context_id, project_cwd, session_id, window_id, tab_id, window_title, tab_title,
      tool, status, id, last = 10, include_output = false, output_max_chars }) {
      if (output_max_chars !== undefined && (id === undefined || !include_output)) {
        throw new Error('output_max_chars wymaga id i include_output: true.');
      }
      const start = start_at && new Date(start_at).toISOString();
      const end = end_at && new Date(end_at).toISOString();
      if (start && end && start >= end) throw new Error('start_at musi być wcześniejsze niż end_at.');
      const clauses = ['mode = ?'];
      const parameters = [mode];
      for (const [clause, value] of [
        ['timestamp >= ?', start], ['timestamp < ?', end], ['connection_id = ?', context_id],
        ['project_cwd = ?', project_cwd && normalizeProject(project_cwd)],
        ["lower(trim(session_id, '{}')) = ?", paneKey(session_id)], ['window_id = ?', window_id], ['tab_id = ?', tab_id],
        ['instr(lower(window_title), lower(?)) > 0', window_title], ['instr(lower(tab_title), lower(?)) > 0', tab_title],
        ['tool = ?', tool], ['status = ?', status], ['id = ?', id],
      ]) {
        if (value === undefined) continue;
        clauses.push(clause);
        parameters.push(value);
      }
      const command = id === undefined ? 'substr(command, 1, 1000) AS command, length(command) > 1000 AS command_truncated' : 'command';
      const output = include_output ? ', substr(output, -?) AS output, length(output) > ? AS output_truncated' : '';
      if (include_output) {
        const limit = output_max_chars ?? 2000;
        parameters.unshift(limit, limit);
      }
      const entries = storage.db.prepare(`SELECT id, timestamp, connection_id AS context_id, project_cwd,
        tool, session_id, window_id, window_title, tab_id, tab_title, native_id, ${command}, enter_pressed, status,
        substr(error, 1, 500) AS error, output IS NOT NULL AS has_output${output}
        FROM interactions WHERE ${clauses.join(' AND ')} ORDER BY timestamp DESC, id DESC LIMIT ?`)
        .all(...parameters, last);
      return { context_id: connectionId, mode, entries };
    },
    record(tool, values, timestamp, result, failure, callProject) {
      const command = tool === 'send_text' ? values.text : tool === 'send_keys' ? JSON.stringify(values.keys)
        : (tool === 'create_tab' || tool === 'split_pane') ? values.command : undefined;
      const captured = tool === 'read_pane' ? result?.content : result?.output?.content;
      const status = failure || result?.ok === false ? 'error' : result?.output_error ? 'read_error' : 'ok';
      const sessionId = result?.session_id ?? values.session_id;
      const pane = panes.get(paneKey(sessionId)) ?? panes.get(paneKey(values.session_id));
      const windowId = result?.window_id ?? values.window_id ?? pane?.window_id;
      const tabId = result?.tab_id ?? values.tab_id ?? pane?.tab_id;
      const nativeId = values.native_id;
      const tabTitle = tool === 'create_tab' ? values.title : tool === 'capture_tab' ? result?.title
        : tabs.get(tabKey({ window_id: windowId, tab_id: tabId }));
      const windowTitle = nativeId ? nativeWindows.get(nativeId) : windows.get(windowId);
      if (sessionId && windowId !== undefined && tabId !== undefined && status === 'ok') {
        panes.set(paneKey(sessionId), { window_id: windowId, tab_id: tabId });
      }
      try {
        storage.insert.run(timestamp, connectionId, mode, tool, sessionId ?? null,
          windowId ?? null, tabId ?? null, nativeId ?? null, command ?? null,
          tool === 'send_text' ? Number(values.enter === true) : null, typeof captured === 'string' ? captured : null,
          status, failure ?? result?.output_error ?? null, callProject ? normalizeProject(callProject) : null,
          tabTitle ?? null, windowTitle ?? null);
      } catch (error) {
        if (!warned) warn(`Historia SQLite: zapis niedostępny. ${error.message}`);
        warned = true;
      } finally {
        // Tab indices can change after creation, movement or closing a pane.
        if (tool === 'close_pane') {
          tabs.clear();
          panes.clear();
        } else if (tool === 'create_tab' && status === 'ok' && tabTitle && windowId !== undefined && tabId !== undefined) {
          tabs.set(tabKey({ window_id: windowId, tab_id: tabId }), tabTitle);
        }
      }
    },
  };
}
