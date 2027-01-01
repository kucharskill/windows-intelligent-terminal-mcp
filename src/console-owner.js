// AttachConsole changes the console of the entire process. Keep the caller attached to its own console.
import koffi from 'koffi';

const kernel = koffi.load('kernel32.dll');
const attach = kernel.func('int __stdcall AttachConsole(uint32_t pid)');
const detach = kernel.func('int __stdcall FreeConsole()');
const consoleWindow = kernel.func('void * __stdcall GetConsoleWindow()');
const ancestor = koffi.load('user32.dll').func('void * __stdcall GetAncestor(void *hwnd, uint32_t flags)');

const owners = {};
detach();
for (const pid of process.argv.slice(2).map(Number)) {
  if (!Number.isInteger(pid) || pid <= 0 || pid >= 0xffffffff || !attach(pid)) continue;
  try {
    const handle = consoleWindow();
    const owner = handle && ancestor(handle, 3); // GA_ROOTOWNER
    if (owner && owner !== handle) owners[pid] = owner.toString();
  } finally {
    if (!detach()) break;
  }
}
process.stdout.write(JSON.stringify(owners));
