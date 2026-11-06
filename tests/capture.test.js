import test from 'node:test';
import assert from 'node:assert/strict';
import { captureTab } from '../src/capture.js';

function fixture({ failFrame = false, failRestore = false, signal } = {}) {
  let selected = 'original', closed = false;
  const actions = [];
  const tabs = ['original', 'target'].map(capture_tab_id => ({ capture_tab_id, title: capture_tab_id,
    selected: () => selected === capture_tab_id,
    select: () => {
      actions.push(capture_tab_id);
      if (failRestore && capture_tab_id === 'original') throw new Error('original closed');
      selected = capture_tab_id;
    } }));
  return {
    actions, get closed() { return closed; }, get selected() { return selected; },
    run: () => captureTab({}, { native_id: '123', capture_tab_id: 'target' }, signal, {
      verify: () => {}, open: () => ({ tabs, close: () => { closed = true; } }),
      frame: async () => { actions.push('capture'); if (failFrame) throw new Error('frame failed'); return { data: 'png', mimeType: 'image/png', width: 1, height: 1 }; },
    }),
  };
}
test('capture selects the requested tab and restores the previous tab before returning', async () => {
  const f = fixture(); const image = await f.run();
  assert.deepEqual(f.actions, ['target', 'capture', 'original']);
  assert.equal(image.capture_tab_id, 'target'); assert.equal(image.previous_tab_restored, true);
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
