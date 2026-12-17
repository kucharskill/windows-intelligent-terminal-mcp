import test from 'node:test';
import assert from 'node:assert/strict';
import { captureTab } from '../src/capture.js';

function fixture({ failFrame = false, failRestore = false, signal, layout, after } = {}) {
  let selected = 'original', closed = false;
  const actions = [];
  const tabs = ['original', 'target'].map(name => ({ name, title: name,
    selected: () => selected === name,
    select: () => {
      actions.push(name);
      if (failRestore && name === 'original') throw new Error('original closed');
      selected = name;
    } }));
  const readTabs = () => tabs.map(({ title, selected }, tab_id) => ({ title, tab_id, is_active: selected() }));
  return {
    actions, get closed() { return closed; }, get selected() { return selected; },
    run: () => captureTab({}, { native_id: '123', tab_id: 1, tabs: layout ?? readTabs(), readTabs: after ?? readTabs }, signal, {
      verify: () => {}, open: () => ({ tabs, close: () => { closed = true; } }),
      frame: async () => { actions.push('capture'); if (failFrame) throw new Error('frame failed'); return { data: 'png', mimeType: 'image/png', width: 1, height: 1 }; },
    }),
  };
}
test('capture selects the requested tab and restores the previous tab before returning', async () => {
  const f = fixture(); const image = await f.run();
  assert.deepEqual(f.actions, ['target', 'capture', 'original']);
  assert.equal(image.tab_id, 1); assert.equal(image.previous_tab_restored, true);
  assert.equal(f.selected, 'original'); assert(f.closed);
});
test('capture failure still restores the previous tab and releases UIA', async () => {
  const f = fixture({ failFrame: true }); await assert.rejects(f.run(), /frame failed/);
  assert.deepEqual(f.actions, ['target', 'capture', 'original']); assert(f.closed);
});
test('cancellation after selection still restores the previous tab', async () => {
  const controller = new AbortController(), f = fixture({ signal: controller.signal });
  const work = f.run(); controller.abort(); await assert.rejects(work, { name: 'AbortError' });
  assert.deepEqual(f.actions, ['target', 'original']); assert.equal(f.selected, 'original'); assert(f.closed);
});
test('restoration failure is reported, never hidden behind a successful image', async () => {
  const f = fixture({ failRestore: true }); await assert.rejects(f.run(), /przywrócić poprzedniej zakładki/); assert(f.closed);
});

test('unverified tab order refuses to select or return an image', async () => {
  const f = fixture({ layout: [{ title: 'target', tab_id: 0, is_active: true }, { title: 'original', tab_id: 1 }] });
  await assert.rejects(f.run(), /layout/);
  assert.deepEqual(f.actions, []);
  assert(f.closed);
});
test('a layout change during capture discards the frame and restores the previous selection', async () => {
  const f = fixture({ after: () => [] });
  await assert.rejects(f.run(), /changed during capture/);
  assert.equal(f.selected, 'original');
  assert(f.closed);
});
