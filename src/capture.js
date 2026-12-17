import koffi from 'koffi';
import { ScreenCapture, ImageFormat, isSupported } from '@screen-capture/node';
import { setTimeout as delay } from 'node:timers/promises';
import { listNativeWindows } from './windows.js';

// UIA selects a specific tab without injecting keys. The terminal may activate its window on selection.
// Vtable slots follow Microsoft's UIAutomationClient.h; all acquired COM references are scoped.
const ole = koffi.load('ole32.dll'), automation = koffi.load('oleaut32.dll');
const initialize = ole.func('long __stdcall CoInitializeEx(void *, uint32_t)');
const uninitialize = ole.func('void __stdcall CoUninitialize()');
const parseGuid = ole.func('long __stdcall CLSIDFromString(str16, void *)');
const create = ole.func('long __stdcall CoCreateInstance(void *, void *, uint32_t, void *, _Out_ void **)');
const freeString = automation.func('void __stdcall SysFreeString(void *)');
const signatures = new Map();
const user = koffi.load('user32.dll');
const foregroundWindow = user.func('void * __stdcall GetForegroundWindow()');
function check(hr) { if (hr < 0) throw new Error(`Tab selection failed: HRESULT 0x${(hr >>> 0).toString(16)}.`); }
function guid(value) { const buffer = Buffer.alloc(16); check(parseGuid(value, buffer)); return buffer; }
function call(object, slot, signature = '', ...args) {
  if (!signatures.has(signature)) signatures.set(signature, koffi.proto(`long __stdcall (void *${signature ? ', ' + signature : ''})`));
  const prototype = signatures.get(signature), table = koffi.decode(object, 'void *');
  return koffi.call(koffi.decode(table, slot * koffi.sizeof('void *'), 'void *'), prototype, object, ...args);
}

function openTabs(native_id) {
  const hr = initialize(null, 0);
  if (hr !== -2147417850) check(hr); // RPC_E_CHANGED_MODE: COM already initialized by the host.
  const owned = [];
  const release = () => { for (const object of owned.reverse()) call(object, 2); if (hr >= 0) uninitialize(); };
  function ref(object, slot, signature = '', ...args) {
    const result = [null]; check(call(object, slot, signature ? signature + ', _Out_ void **' : '_Out_ void **', ...args, result));
    if (!result[0]) throw new Error('Nie znaleziono elementu zakładki.');
    owned.push(result[0]); return result[0];
  }
  function number(object, slot) { const result = [0]; check(call(object, slot, '_Out_ int *', result)); return result[0]; }
  function string(object, slot) {
    const result = [null]; check(call(object, slot, '_Out_ void **', result));
    try { return result[0] ? koffi.decode.string16(result[0]) : ''; } finally { if (result[0]) freeString(result[0]); }
  }
  function descendants(object, condition) {
    const array = ref(object, 6, 'int, void *', 4, condition), length = number(array, 3);
    if (length > 4096) throw new Error('Zbyt złożony układ terminala.');
    return Array.from({ length }, (_, i) => ref(array, 4, 'int', i));
  }
  try {
    const result = [null];
    check(create(guid('{FF48DBA4-60EF-4201-AA87-54103EEF594E}'), null, 1, guid('{30CBE57D-D9D0-452A-AB13-7AC5AC4825EE}'), result));
    owned.push(result[0]);
    const root = ref(result[0], 6, 'void *', BigInt(native_id)), condition = ref(result[0], 21);
    const strips = descendants(root, condition).filter(element => number(element, 21) === 50018 && ['Microsoft.UI.Xaml.Controls.TabView', 'TabStrip'].includes(string(element, 30)));
    if (strips.length !== 1) throw new Error('Nie można jednoznacznie znaleźć paska zakładek. Opuść tryb focus/fullscreen lub użyj obsługiwanego układu zakładek.');
    const tabs = descendants(strips[0], condition).filter(element => number(element, 21) === 50019).map(element => {
      const pattern = ref(element, 16, 'int', 10010); // UIA_SelectionItemPatternId
      return { title: string(element, 23), selected: () => number(pattern, 6) !== 0,
        select: () => check(call(pattern, 3)) };
    });
    return { tabs, close: release };
  } catch (error) { release(); throw error; }
}

function verifiedWindow(system, { native_id, pid }) {
  const window = listNativeWindows(system).find(item => item.native_id === native_id && item.pid === pid);
  if (!window) throw new Error('Brak wskazanego okna Intelligent Terminal na tym poziomie uprawnień.');
  if (window.minimized) throw new Error('Okno jest zminimalizowane. Przywróć je jawnie przez set_window_state przed zrzutem.');
  return window;
}
export function hasEmptyTabStrip(native_id) {
  const session = openTabs(native_id);
  try { return session.tabs.length === 0; }
  finally { session.close(); }
}

function resolveTab(tabs, controls, tab_id) {
  const active = tabs.filter(t => t.is_active);
  const target = tab_id ?? active[0]?.tab_id;
  if (active.length !== 1 || tabs.length !== controls.length || !controls[target] ||
      tabs.some((tab, i) => tab.tab_id !== i || tab.title !== controls[i].title || tab.is_active !== controls[i].selected())) {
    throw new Error('Cannot verify the tab layout. Refresh list_terminals and check the selected tab.');
  }
  return { target: controls[target], index: target, previous: controls[active[0].tab_id] };
}

async function captureFrame(native_id, signal) {
  if (!isSupported()) throw new Error('Window screenshots are unavailable on this system.');
  const capture = new ScreenCapture({ windowHandle: Number(native_id), cursorCapture: false, colorFormat: 'bgra8' });
  const timer = AbortSignal.timeout(5000), bounded = signal ? AbortSignal.any([signal, timer]) : timer;
  const aborted = () => { throw bounded.reason; };
  let rejectAbort;
  const stopped = new Promise((_, reject) => { rejectAbort = () => reject(bounded.reason); bounded.addEventListener('abort', rejectAbort, { once: true }); });
  try {
    if (bounded.aborted) aborted();
    await Promise.race([capture.start(), stopped]);
    const frame = await Promise.race([capture.nextFrame(), stopped]);
    if (!frame || frame.width < 1 || frame.height < 1) throw new Error('Okno nie dostarczyło obrazu.');
    if (frame.width * frame.height > 24000000) throw new Error('Obraz przekracza limit 24 megapikseli.');
    const png = frame.encode(ImageFormat.Png);
    if (png.length > 8 * 1024 * 1024) throw new Error('Obraz PNG przekracza limit 8 MiB.');
    return { width: frame.width, height: frame.height, data: png.toString('base64'), mimeType: 'image/png' };
  } finally { bounded.removeEventListener('abort', rejectAbort); await capture.stop(); }
}

export async function captureTab(system, window, signal, { open = openTabs, frame = captureFrame, verify = verifiedWindow } = {}) {
  const { native_id, tabs, tab_id, readTabs } = window;
  signal?.throwIfAborted();
  verify(system, window);
  const session = open(native_id);
  const foregroundBefore = foregroundWindow();
  let switched = false, failure, result, previous;
  try {
    const resolved = resolveTab(tabs, session.tabs, tab_id);
    const { target, index } = resolved;
    previous = resolved.previous;
    if (target !== previous) { switched = true; target.select(); }
    for (let i = 0; !target.selected(); i++) {
      if (i >= 20) throw new Error('Windows nie potwierdził wyboru zakładki.');
      await delay(25, undefined, { signal });
    }
    // Wait for rendering after UIA confirms tab selection.
    await delay(200, undefined, { signal });
    const image = await frame(native_id, signal);
    if (!target.selected()) throw new Error('Aktywna zakładka zmieniła się podczas zrzutu. Obraz odrzucony.');
    const current = await readTabs();
    if (current.length !== tabs.length || !current[index]?.is_active ||
        current.some((tab, i) => tab.tab_id !== i || tab.title !== tabs[i].title) || !target.selected()) {
      throw new Error('Tab layout changed during capture. Refresh list_terminals.');
    }
    result = { tab_id: index, title: target.title, ...image };
  } catch (error) { failure = error; }
  finally {
    try {
      if (switched) {
        previous.select();
        for (let i = 0; !previous.selected(); i++) {
          if (i >= 20) throw new Error('Windows nie potwierdził przywrócenia poprzedniej zakładki.');
          await delay(25);
        }
      }
    } catch (error) { failure = new Error(`${failure ? failure.message + ' ' : ''}Nie udało się przywrócić poprzedniej zakładki: ${error.message}`); }
    finally { session.close(); }
  }
  if (failure) throw failure;
  return { ...result, previous_tab_restored: true, foreground_changed: foregroundWindow() !== foregroundBefore };
}
