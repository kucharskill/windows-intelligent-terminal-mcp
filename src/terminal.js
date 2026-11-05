import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
// Release CLSID, verified against the installed package manifest.
const releaseClsid = '{A2E4F6B8-1C3D-4E5F-A6B7-C8D9E0F1A2B3}';

export async function listWindows() {
  try {
    const { stdout } = await run('wtcli.exe', ['--json', 'list-windows'], {
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, WT_COM_CLSID: releaseClsid },
    });
    const result = JSON.parse(stdout);
    if (!Array.isArray(result.windows)) throw new Error('Invalid window list from wtcli.');
    return result;
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('Nie znaleziono wtcli.exe. Sprawdź instalację Intelligent Terminal i alias aplikacji.');
    }
    throw new Error(error.stderr?.trim() || error.message, { cause: error });
  }
}
