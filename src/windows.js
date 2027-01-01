// Access Windows system DLLs through prebuilt Koffi bindings.
import koffi from 'koffi';
import { execFile } from 'node:child_process';
import { join, win32 } from 'node:path';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';

const kernel = koffi.load('kernel32.dll');
const advapi = koffi.load('advapi32.dll');
const user = koffi.load('user32.dll');
const shell = koffi.load('shell32.dll');
const family = 'Microsoft.IntelligentTerminal_8wekyb3d8bbwe';
const pointerSize = koffi.sizeof('void *');
const invalidHandle = (1n << BigInt(pointerSize * 8)) - 1n;
const closeHandle = kernel.func('bool __stdcall CloseHandle(void *handle)');
const lastError = kernel.func('uint32_t __stdcall GetLastError()');
const openProcess = kernel.func('void * __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)');
const queryImage = kernel.func('bool __stdcall QueryFullProcessImageNameW(void *process, uint32_t flags, void *buffer, _Inout_ uint32_t *size)');
const openToken = advapi.func('bool __stdcall OpenProcessToken(void *process, uint32_t access, _Out_ void **token)');
const tokenInfo = advapi.func('bool __stdcall GetTokenInformation(void *token, int kind, _Out_ uint32_t *value, uint32_t size, _Out_ uint32_t *returned)');
const getPackages = kernel.func('long __stdcall GetPackagesByPackageFamily(str16 family, _Inout_ uint32_t *count, void *names, _Inout_ uint32_t *length, void *buffer)');
const packagePath = kernel.func('long __stdcall GetPackagePathByFullName(str16 name, _Inout_ uint32_t *length, void *buffer)');
const Entry = koffi.struct('TerminalMcpProcessEntry', { size: 'uint32_t', usage: 'uint32_t', pid: 'uint32_t', heap: 'uintptr_t', module: 'uint32_t',
  threads: 'uint32_t', parent: 'uint32_t', priority: 'int32_t', flags: 'uint32_t', name: koffi.array('char16_t', 260) });
const snapshot = kernel.func('void * __stdcall CreateToolhelp32Snapshot(uint32_t flags, uint32_t pid)');
const firstProcess = kernel.func('bool __stdcall Process32FirstW(void *snapshot, _Inout_ TerminalMcpProcessEntry *entry)');
const nextProcess = kernel.func('bool __stdcall Process32NextW(void *snapshot, _Inout_ TerminalMcpProcessEntry *entry)');
const fileAttributes = kernel.func('uint32_t __stdcall GetFileAttributesW(str16 path)');
const searchPath = kernel.func('uint32_t __stdcall SearchPathW(str16 path, str16 name, str16 extension, uint32_t size, void *buffer, void *part)');
const versionLibrary = koffi.load('version.dll');
const versionSize = versionLibrary.func('uint32_t __stdcall GetFileVersionInfoSizeW(str16 path, _Out_ uint32_t *handle)');
const versionInfo = versionLibrary.func('bool __stdcall GetFileVersionInfoW(str16 path, uint32_t handle, uint32_t size, void *buffer)');
const versionValue = versionLibrary.func('bool __stdcall VerQueryValueW(void *buffer, str16 key, _Out_ void **value, _Out_ uint32_t *size)');

function checked(code, operation) {
  if (code !== 0) throw new Error(`${operation}: błąd Windows ${code}.`);
}
function wide(buffer, count) { return koffi.decode(buffer, koffi.array('char16_t', count)); }

export function findInstallation() {
  const count = [0], length = [0];
  const result = getPackages(family, count, null, length, null);
  if (result === 0 && count[0] === 0) return null;
  if (result !== 122) checked(result, 'GetPackagesByPackageFamily');
  const names = Buffer.alloc(count[0] * pointerSize), buffer = Buffer.alloc(length[0] * 2);
  checked(getPackages(family, count, names, length, buffer), 'GetPackagesByPackageFamily');
  const fullNames = koffi.decode(names, koffi.array('str16', count[0])).filter(name => name.split('_')[3] === '');
  const architecture = process.arch === 'ia32' ? 'x86' : process.arch;
  const preferred = fullNames.filter(name => name.split('_')[2] === architecture);
  const candidates = preferred.length ? preferred : fullNames;
  candidates.sort((a, b) => b.split('_')[1].localeCompare(a.split('_')[1], 'en', { numeric: true }));
  if (!candidates.length) return null;
  const fullName = candidates[0], size = [0];
  const query = packagePath(fullName, size, null);
  if (query !== 122) checked(query, 'GetPackagePathByFullName');
  const pathBuffer = Buffer.alloc(size[0] * 2);
  checked(packagePath(fullName, size, pathBuffer), 'GetPackagePathByFullName');
  const path = wide(pathBuffer, size[0]);
  const alias = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
    'Microsoft', 'WindowsApps', family, 'wtai.exe');
  return { version: fullName.split('_')[1], path, executable: join(path, 'WindowsTerminal.exe'),
    launcher: fileAttributes(alias) !== 0xffffffff ? alias : join(path, 'WindowsTerminal.exe'), wtcli: join(path, 'wtcli.exe'), source: 'package',
    settings: join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Packages', family, 'LocalState', 'settings.json') };
}

function pathExecutable(name) {
  const buffer = Buffer.alloc(65536);
  const length = searchPath(process.env.PATH || '', name, null, 32768, buffer, null);
  return length > 0 && length < 32768 ? wide(buffer, length) : null;
}

function executableInstallation(candidate) {
  if (!candidate) return null;
  const path = win32.dirname(candidate);
  const executable = join(path, 'WindowsTerminal.exe'), wtcli = join(path, 'wtcli.exe');
  if (!existsSync(executable) || !existsSync(wtcli)) return null;
  const size = versionSize(executable, [0]);
  if (!size) return null;
  const buffer = Buffer.alloc(size);
  if (!versionInfo(executable, 0, size, buffer)) return null;
  const value = [null], length = [0];
  if (!versionValue(buffer, '\\VarFileInfo\\Translation', value, length) || length[0] < 4) return null;
  const translation = koffi.decode(value[0], koffi.array('uint16_t', 2));
  const locale = Array.from(translation, part => part.toString(16).padStart(4, '0')).join('');
  const property = name => versionValue(buffer, `\\StringFileInfo\\${locale}\\${name}`, value, length)
    ? wide(value[0], Math.max(0, length[0] - 1)) : null;
  if (property('ProductName') !== 'Intelligent Terminal') return null;
  return { path, executable, wtcli, version: property('FileVersion'), settings: null };
}

export function createITExecutableResolver({
  packaged = findInstallation, describe = executableInstallation, search = pathExecutable,
  exists = existsSync, now = Date.now, path = () => process.env.PATH || '',
} = {}) {
  let cached;
  return function getITExecutable(processes = []) {
    const currentPath = path();
    if (cached && cached.path === currentPath && now() - cached.time < 5000 &&
        exists(cached.result.executable) && exists(cached.result.wtcli)) return cached.result;
    let result = packaged();
    if (!result) {
      for (const process of processes) {
        result = describe(process.path);
        if (result) { result.source = 'process'; break; }
      }
    }
    if (!result) {
      for (const name of ['wtai.exe', 'WindowsTerminal.exe', 'wtcli.exe']) {
        result = describe(search(name));
        if (result) { result.source = 'path'; break; }
      }
    }
    cached = result ? { result, path: currentPath, time: now() } : null;
    return result;
  };
}

export const getITExecutable = createITExecutableResolver();

export function processInfo(pid) {
  const handle = openProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
  if (!handle) return { path: null, elevated: null };
  let token;
  try {
    const length = [32768], image = Buffer.alloc(length[0] * 2);
    const path = queryImage(handle, 0, image, length) ? wide(image, length[0]) : null;
    const tokenOut = [null];
    let elevated = null;
    if (openToken(handle, 8, tokenOut)) {
      token = tokenOut[0];
      const value = [0], returned = [0];
      if (tokenInfo(token, 20, value, 4, returned)) elevated = value[0] !== 0;
    }
    return { path, elevated };
  } finally { if (token) closeHandle(token); closeHandle(handle); }
}

function visitProcesses(visit) {
  const handle = snapshot(2, 0); // TH32CS_SNAPPROCESS, includes names even if token access is denied.
  if (!handle || handle === invalidHandle) throw new Error(`Nie można odczytać procesów Windows: ${lastError()}.`);
  try {
    const entry = { size: koffi.sizeof(Entry) };
    if (firstProcess(handle, entry)) {
      do {
        visit(entry);
      } while (nextProcess(handle, entry));
      const error = lastError();
      if (error !== 18) throw new Error(`Niepełny odczyt procesów Windows: ${error}.`); // ERROR_NO_MORE_FILES
    } else if (lastError() !== 18) throw new Error(`Nie można odczytać procesów Windows: ${lastError()}.`);
  } finally { closeHandle(handle); }
}

export function fromWindowsPowerShell(pid = process.pid, visit = visitProcesses) {
  const processes = new Map();
  try {
    visit(({ pid, name, parent }) => processes.set(pid, { name: name.toLowerCase(), parent }));
  } catch { return false; }
  while (pid && processes.has(pid)) {
    const { name, parent } = processes.get(pid);
    if (name === 'powershell.exe') return true;
    if (name === 'pwsh.exe') return false;
    processes.delete(pid);
    pid = parent;
  }
  return false;
}

const processTimes = kernel.func('bool __stdcall GetProcessTimes(void *handle, void *created, void *exited, void *kernel, void *user)');
const systemTime = kernel.func('void __stdcall GetSystemTimePreciseAsFileTime(void *time)');

function creationTime(pid) {
  const handle = openProcess(0x1000, false, pid);
  if (!handle) return null;
  try {
    const times = Buffer.alloc(32);
    if (!processTimes(handle, times, times.subarray(8), times.subarray(16), times.subarray(24))) return null;
    return times.readBigUInt64LE();
  } finally { closeHandle(handle); }
}

export function processTree(pid, { entries, cutoff }, started = creationTime) {
  const children = new Map();
  for (const entry of entries) {
    if (!children.has(entry.parent)) children.set(entry.parent, []);
    children.get(entry.parent).push(entry);
  }
  const seen = new Set();
  function node(entry, parentStart) {
    if (!entry || !entry.pid || seen.has(entry.pid)) return;
    seen.add(entry.pid);
    const start = started(entry.pid);
    // Reject recycled PIDs and processes created after the snapshot began.
    if (start == null || start > cutoff || start < parentStart) return;
    const result = { name: entry.name };
    for (const child of children.get(entry.pid) ?? []) {
      const branch = node(child, start);
      if (branch) (result.children ??= []).push({ pid: child.pid, ...branch });
      else result.incomplete = true;
    }
    return result;
  }
  return node(entries.find(entry => entry.pid === pid), 0n) ?? { incomplete: true };
}

export function inspectSystem(signal, includeTree = false) {
  signal?.throwIfAborted();
  const candidates = [];
  let snapshot;
  if (includeTree) {
    const time = Buffer.alloc(8);
    systemTime(time);
    snapshot = { cutoff: time.readBigUInt64LE(), entries: [] };
  }
  visitProcesses(({ name, pid, parent }) => {
    snapshot?.entries.push({ name, pid, parent });
    if (name.toLowerCase() === 'windowsterminal.exe') candidates.push({ pid, ...processInfo(pid) });
  });
  const installation = getITExecutable(candidates);
  const processes = candidates.map(info => ({ ...info, identified: Boolean(installation && info.path &&
    win32.dirname(info.path).toLowerCase() === installation.path.toLowerCase()) }))
    .filter(info => info.identified || !info.path);
  signal?.throwIfAborted();
  return { installation, elevated: processInfo(process.pid).elevated, processes, snapshot };
}

const Rect = koffi.struct('TerminalMcpRect', { left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t' });
const EnumWindowCallback = koffi.proto('bool __stdcall TerminalMcpEnumWindow(void *hwnd, intptr_t param)');
const enumWindows = user.func('bool __stdcall EnumWindows(TerminalMcpEnumWindow *callback, intptr_t param)');
const windowPid = user.func('uint32_t __stdcall GetWindowThreadProcessId(void *hwnd, _Out_ uint32_t *pid)');
const windowTextLength = user.func('int __stdcall GetWindowTextLengthW(void *hwnd)');
const windowText = user.func('int __stdcall GetWindowTextW(void *hwnd, void *text, int count)');
const windowRect = user.func('bool __stdcall GetWindowRect(void *hwnd, _Out_ TerminalMcpRect *rect)');
const isVisible = user.func('bool __stdcall IsWindowVisible(void *hwnd)');
const isMinimized = user.func('bool __stdcall IsIconic(void *hwnd)');
const isMaximized = user.func('bool __stdcall IsZoomed(void *hwnd)');
const isWindow = user.func('bool __stdcall IsWindow(void *hwnd)');
const getOwner = user.func('void * __stdcall GetWindow(void *hwnd, uint32_t command)');
const showWindow = user.func('bool __stdcall ShowWindowAsync(void *hwnd, int command)');
const foregroundWindow = user.func('void * __stdcall GetForegroundWindow()');
const setForeground = user.func('bool __stdcall SetForegroundWindow(void *hwnd)');
const postMessage = user.func('bool __stdcall PostMessageW(void *hwnd, uint32_t message, uintptr_t wparam, intptr_t lparam)');

function describeWindow(handle, pid) {
  const size = Math.min(windowTextLength(handle) + 1, 32768), buffer = Buffer.alloc(size * 2);
  const count = windowText(handle, buffer, size), bounds = {};
  const hasBounds = windowRect(handle, bounds);
  return { native_id: handle.toString(), pid, title: count ? wide(buffer, count) : '', minimized: isMinimized(handle), maximized: isMaximized(handle),
    foreground: foregroundWindow() === handle,
    ...(hasBounds ? { bounds: { x: bounds.left, y: bounds.top, width: bounds.right - bounds.left, height: bounds.bottom - bounds.top } } : {}) };
}

export function listNativeWindows(system) {
  const elevated = system.elevated;
  const eligible = new Set(system.processes.filter(p => p.identified && p.elevated === elevated).map(p => p.pid));
  const windows = [];
  let failure;
  if (!enumWindows(handle => {
    try {
      const pid = [0];
      windowPid(handle, pid);
      if (eligible.has(pid[0]) && isVisible(handle) && !getOwner(handle, 4)) windows.push(describeWindow(handle, pid[0]));
      return true;
    } catch (error) { failure = error; return false; }
  }, 0)) throw failure || new Error(`EnumWindows: błąd Windows ${lastError()}.`);
  return windows;
}

export async function consoleOwners(panes, signal) {
  const pids = [...new Set(panes.map(p => p.pid).filter(pid => Number.isInteger(pid) && pid > 0))];
  if (!pids.length) return {};
  signal?.throwIfAborted();
  const script = join(import.meta.dirname, 'console-owner.js');
  const stdout = await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [script, ...pids.map(String)], {
      windowsHide: true, timeout: 5000, env: { ...process.env, NODE_OPTIONS: '' },
    },
      (error, output) => {
        signal?.removeEventListener('abort', stop);
        if (error) reject(new Error('Cannot identify the terminal window. Refresh it list.'));
        else resolve(output);
      });
    const stop = () => child.kill();
    signal?.addEventListener('abort', stop, { once: true });
  });
  signal?.throwIfAborted();
  return JSON.parse(stdout);
}

export function isWindowPresent(native_id, pid) {
  const handle = BigInt(native_id);
  const current = [0];
  return Boolean(isWindow(handle) && windowPid(handle, current) && current[0] === pid);
}

export async function closeNativeWindow(system, { native_id, pid }, signal) {
  signal?.throwIfAborted();
  const target = listNativeWindows(system).find(window => window.native_id === native_id && window.pid === pid);
  if (!target) throw new Error('Okno nie istnieje lub nie należy do Intelligent Terminal na tym poziomie uprawnień. Sprawdź it list.');
  const handle = BigInt(native_id);
  if (!postMessage(handle, 0x10, 0, 0)) throw new Error(`Nie można wysłać żądania zamknięcia okna: ${lastError()}.`);
  const end = Date.now() + 2000;
  while (Date.now() < end) {
    if (!isWindowPresent(native_id, pid)) {
      return { requested: true, closed: true };
    }
    if (signal?.aborted) throw new Error('Oczekiwanie anulowane. Żądanie zamknięcia zostało wysłane. Nie ponawiaj automatycznie.');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return { requested: true, closed: false, pending: true,
    note: 'The window is still present. Terminal may be waiting for confirmation or completing shutdown. Inspect it before retrying.' };
}

export async function changeWindowState(system, { native_id, pid, state, foreground = false }, signal) {
  signal?.throwIfAborted();
  const commands = { restore: 9, maximize: 3, minimize: 6 };
  if (!Object.hasOwn(commands, state)) throw new Error('Wybierz restore, maximize albo minimize.');
  const target = listNativeWindows(system).find(window => window.native_id === native_id && window.pid === pid);
  if (!target) throw new Error('Okno nie istnieje lub nie należy do Intelligent Terminal na tym poziomie uprawnień. Sprawdź it list.');
  const handle = BigInt(native_id);
  if (!showWindow(handle, commands[state])) throw new Error(`Nie można zmienić stanu okna: ${lastError()}.`);
  const end = Date.now() + 2000;
  while (Date.now() < end) {
    signal?.throwIfAborted();
    if (!isWindow(handle)) throw new Error('Okno zostało zamknięte podczas operacji.');
    if (state === 'minimize' ? isMinimized(handle) : state === 'maximize' ? isMaximized(handle) && !isMinimized(handle)
      : !isMinimized(handle) && (target.minimized || !isMaximized(handle))) {
      const foregroundAccepted = foreground && state !== 'minimize' ? setForeground(handle) : undefined;
      const { native_id: _, ...details } = describeWindow(handle, target.pid);
      return { ...details, ...(foregroundAccepted !== undefined ? { foreground_accepted: foregroundAccepted } : {}) };
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('Windows nie potwierdził zmiany stanu okna w ciągu 2 s. Sprawdź it list przed ponowieniem.');
}

const ExecuteInfo = koffi.struct('TerminalMcpExecuteInfo', { cbSize: 'uint32_t', fMask: 'uint32_t', hwnd: 'void *', lpVerb: 'str16', lpFile: 'str16',
  lpParameters: 'str16', lpDirectory: 'str16', nShow: 'int32_t', hInstApp: 'void *', lpIDList: 'void *', lpClass: 'str16', hkeyClass: 'void *',
  dwHotKey: 'uint32_t', hIcon: 'void *', hProcess: 'void *' });
const executeElevated = shell.func('bool __stdcall ShellExecuteExW(_Inout_ TerminalMcpExecuteInfo *info)');
const waitProcess = kernel.func('uint32_t __stdcall WaitForSingleObject(void *handle, uint32_t milliseconds)');
const exitCode = kernel.func('bool __stdcall GetExitCodeProcess(void *handle, _Out_ uint32_t *code)');
const processId = kernel.func('uint32_t __stdcall GetProcessId(void *handle)');

export async function launchTerminalWindow(executable) {
  const info = { cbSize: koffi.sizeof(ExecuteInfo), fMask: 0x40 | 0x100 | 0x400,
    lpVerb: 'open', lpFile: executable, lpParameters: '-w new', nShow: 1 };
  const succeeded = await promisify(executeElevated.async)(info);
  if (!succeeded) throw new Error('Windows nie uruchomił nowego okna Intelligent Terminal.');
  try { return { pid: info.hProcess ? processId(info.hProcess) : null }; }
  finally { if (info.hProcess) closeHandle(info.hProcess); }
}

const getSession = kernel.func('bool __stdcall ProcessIdToSessionId(uint32_t pid, _Out_ uint32_t *session)');
export function logonSession() {
  const id = [0];
  if (!getSession(process.pid, id)) throw new Error('Cannot determine Windows session.');
  return id[0];
}

export async function launchElevatedNode(script, token) {
  if (/["\0\r\n]/.test(script) || !/^[0-9a-f]{64}$/.test(token)) throw new Error('Invalid launcher parameters.');
  const info = { cbSize: koffi.sizeof(ExecuteInfo), fMask: 0x40 | 0x100 | 0x400 | 0x8000,
    lpVerb: 'runas', lpFile: process.execPath, lpParameters: `"${script}" ${token}`, nShow: 0 };
  const succeeded = await promisify(executeElevated.async)(info);
  if (!succeeded || !info.hProcess) throw new Error('UAC nie zostało zatwierdzone lub uruchomienie procesu administratora nie powiodło się.');
  let handle = info.hProcess;
  return {
    poll() {
      if (!handle) return null;
      const wait = waitProcess(handle, 0);
      if (wait === 258) return null; // WAIT_TIMEOUT: process is still running.
      const code = [0];
      if (wait !== 0 || !exitCode(handle, code)) throw new Error('Nie można odczytać stanu procesu administratora.');
      return code[0];
    },
    close() { if (handle) { closeHandle(handle); handle = null; } },
  };
}
