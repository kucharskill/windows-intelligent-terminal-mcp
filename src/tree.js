import { createHash } from 'node:crypto';

export function canonical(value) {
  const match = /^(?:\{([\da-f-]+)\}|([\da-f-]+))$/i.exec(value ?? '');
  const id = (match?.[1] ?? match?.[2])?.toLowerCase();
  if (id && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id)) return id;
}

function digest(children) {
  if (!children.length) return null;
  return createHash('sha256').update(children.map(c => c.hash).sort().join(',')).digest('hex');
}

function assignIds(nodes, type) {
  const sorted = nodes.filter(n => n.hash).sort((a, b) => a.hash.localeCompare(b.hash));
  for (const [i, node] of sorted.entries()) {
    const neighbors = [sorted[i - 1], sorted[i + 1]];
    let length = 6;
    while (neighbors.some(other => other?.hash.startsWith(node.hash.slice(0, length)))) {
      if (++length > node.hash.length) throw new Error('Duplicate session or layout. Refresh it list.');
    }
    node.id = type + ':' + node.hash.slice(0, length);
  }
}

export function tree(snapshot) {
  const panes = [], tabs = [], windows = [];
  for (const { window_id, tabs: cards, ...fields } of snapshot.windows) {
    const w = { window_id, fields, children: [] };
    windows.push(w);
    for (const { tab_id, panes: sessions, ...info } of cards) {
      const t = { parent: w, window_id, tab_id, fields: info, children: [] };
      for (const { session_id, ...meta } of sessions) {
        const uuid = canonical(session_id);
        if (!uuid) throw new Error('Invalid session UUID.');
        const p = { parent: t, window_id, tab_id, session_id, fields: meta, hash: uuid.replaceAll('-', '') };
        panes.push(p);
        t.children.push(p);
      }
      t.hash = digest(t.children);
      if (t.hash) {
        tabs.push(t);
        w.children.push(t);
      }
    }
    w.hash = digest(w.children);
  }
  assignIds(panes, 'p');
  assignIds(tabs, 't');
  assignIds(windows, 'w');
  for (const n of [...windows, ...tabs, ...panes]) n.path = n.parent ? n.parent.path + '/' + n.id : n.id;
  function find(target) {
    const uuid = canonical(target);
    const node = uuid ? panes.find(p => canonical(p.session_id) === uuid)
      : [...windows, ...tabs, ...panes].find(n => n.id && (n.id === target || n.path === target));
    if (!target || !node) throw new Error('Target missing or changed. Refresh it list.');
    return node;
  }
  function view(kind, target, verbose) {
    const root = target ? find(target) : null;
    const inside = n => !root || n === root || n.parent === root || n.parent?.parent === root;
    const describe = n => ({ id: n.id ?? null, ...n.fields, ...(verbose && n.session_id ? { session_id: n.session_id } : {}) });
    const data = { mode: snapshot.mode, ...(snapshot.needs_uac && { needs_uac: true }) };
    if (kind === 'list') {
      function nested(n) {
        if (!n.children) return describe(n);
        return { ...describe(n), [n.parent ? 'panes' : 'tabs']: n.children.map(nested) };
      }
      return { ...data, items: (root ? [root] : windows).map(nested) };
    }
    if (kind === 'windows') {
      const summaries = windows.filter(inside).map(w => {
        const { title, ...fields } = w.fields;
        const tab = w.children.find(t => t.fields.is_active);
        const pane = tab?.children.find(p => p.fields.is_active)?.fields;
        const tabTitle = tab?.fields.title;
        return {
          id: w.id ?? null, ...fields,
          ...(verbose && title && { title }),
          ...(tabTitle && { active_tab_title: tabTitle }),
          ...(pane?.title && pane.title !== tabTitle && { active_pane_title: pane.title }),
          ...(pane?.cwd && { active_pane_cwd: pane.cwd }),
          tabs: w.children.length,
          panes: w.children.reduce((count, t) => count + t.children.length, 0),
        };
      });
      return { ...data, windows: summaries };
    }
    if (kind === 'tabs') {
      const groups = [];
      for (const w of windows) {
        const cards = w.children.filter(inside).map(t => ({
          id: t.id,
          ...(t.fields.title && { title: t.fields.title }),
          panes: t.children.length,
          ...(t.fields.is_active && { is_active: true }),
        }));
        if (cards.length) groups.push({ id: w.id, tabs: cards });
      }
      return { ...data, windows: groups };
    }
    return { ...data, panes: panes.filter(inside).map(n => ({ ...describe(n), path: n.path })) };
  }
  return { windows, tabs, panes, find, view };
}
