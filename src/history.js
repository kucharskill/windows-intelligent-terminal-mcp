import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, renameSync, rmdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const defaultPath = fileURLToPath(new URL('../runtime/interactions.sqlite', import.meta.url));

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
    const insert = db.prepare(`INSERT INTO interactions
      (timestamp, connection_id, mode, tool, session_id, window_id, tab_id, native_id, command, enter_pressed, output, status, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    return { db, insert };
  } catch (error) {
    db.close();
    throw error;
  }
}

const isCorrupt = error => [11, 26].includes(error.errcode & 0xff); // SQLITE_CORRUPT, SQLITE_NOTADB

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

export function openHistory(mode, { path = defaultPath, warn = console.error } = {}) {
  const connectionId = randomUUID();
  let storage;
  try {
    mkdirSync(dirname(path), { recursive: true });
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
  return {
    close: () => storage.db.close(),
    record(tool, values, timestamp, result, failure) {
      const command = tool === 'send_text' ? values.text : tool === 'send_keys' ? JSON.stringify(values.keys)
        : (tool === 'create_tab' || tool === 'split_pane') ? values.command : undefined;
      const captured = tool === 'read_pane' ? result?.content : result?.output?.content;
      const status = failure || result?.ok === false ? 'error' : result?.output_error ? 'read_error' : 'ok';
      try {
        storage.insert.run(timestamp, connectionId, mode, tool, result?.session_id ?? values.session_id ?? null,
          values.window_id ?? null, values.tab_id ?? null, values.native_id ?? null, command ?? null,
          tool === 'send_text' ? Number(values.enter === true) : null, typeof captured === 'string' ? captured : null,
          status, failure ?? result?.output_error ?? null);
      } catch (error) {
        if (!warned) warn(`Historia SQLite: zapis niedostępny. ${error.message}`);
        warned = true;
      }
    },
  };
}
