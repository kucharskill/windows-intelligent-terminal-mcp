import { Command, InvalidArgumentError, Option } from 'commander';
import { createReadStream } from 'node:fs';
import { stdin } from 'node:process';
import { KEYMAPS, KEY_GUIDE, isSupportedKey } from './keys.js';
import pkg from '../package.json' with { type: 'json' };

const integer = (min, max) => value => {
  if (!/^\d+$/.test(value) || +value < min || +value > max) {
    throw new InvalidArgumentError(`Expected an integer from ${min} to ${max}.`);
  }
  return +value;
};

function session(value) {
  if (/^(?:w:[a-f0-9]{6,64}\/t:[a-f0-9]{6,64}\/)?p:[a-f0-9]{6,32}$/.test(value)) return value;
  if (!/^(?:[\da-f-]+|\{[\da-f-]+\})$/i.test(value) ||
      !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value.replace(/[{}]/g, ''))) {
    throw new InvalidArgumentError('Expected a p: ID, pane path or UUID from it list.');
  }
  return value;
}

async function inputText(text, options, input, signal) {
  if ([text, options.file, options.stdin].filter(v => v !== undefined).length !== 1) {
    throw new Error('Provide exactly one of text, --file or --stdin.');
  }
  if (options.stdin && input.isTTY) throw new Error('Pipe text into --stdin.');
  if (text === undefined) {
    const source = options.stdin ? input : createReadStream(options.file, { signal });
    let decoder;
    let prefix = Buffer.alloc(0);
    text = '';
    for await (const chunk of source) {
      if (!decoder) {
        prefix = Buffer.concat([prefix, chunk]);
        if (prefix.length < 2) continue;
        const bom = options.file && prefix.readUInt16BE();
        const encoding = bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8';
        decoder = new TextDecoder(encoding, { fatal: true });
        text += decoder.decode(prefix, { stream: true });
        prefix = null;
      } else text += decoder.decode(chunk, { stream: true });
      if (text.length > 12002) throw new Error('Text exceeds 12000 characters.');
    }
    text += decoder ? decoder.decode() : new TextDecoder('utf-8', { fatal: true }).decode(prefix);
    if (options.enter) text = text.replace(/(?:\r\n|[\r\n])$/, '');
  }
  if (text.includes('\0') || text.length > 12000) throw new Error('Expected up to 12000 characters without NUL.');
  if (!text && !options.enter) throw new Error('Nothing to send.');
  return text;
}

export function errorCode(error, aborted) {
  return error.code === 'IT_SEND_UNCERTAIN' ? 4 : aborted ? 130 : 1;
}

export function resultCode(method, result) {
  if (result.sent && result.output_error != null) return 3;
  return result.ok === false || (method === 'doctor' && !result.connected) ? 1 : 0;
}

export async function formatResult(data, json) {
  const serialized = JSON.stringify(data);
  if (json) return serialized + '\n';
  const { stringify } = await import('yaml');
  return stringify(JSON.parse(serialized), { lineWidth: 0 });
}

export function buildCli(invoke, { input = stdin, signal, write = text => process.stdout.write(text) } = {}) {
  const app = new Command('it').description('Operate Microsoft Intelligent Terminal on Windows.')
    .option('--admin', 'Operate elevated windows')
    .option('--verbose', 'Include session UUIDs and host PID in window info')
    .version(pkg.version).option('--json', 'Print compact JSON instead of YAML').allowExcessArguments(false);
  const partial = 'Exit 3 means input was sent but the read failed. Do not send again.\nExit 4 means delivery is uncertain. Check the pane with it read before retrying.';
  app.addHelpText('after', '\n' + partial);
  async function call(method, args = {}, warning) {
    if ((args.session_id ?? args.target) === '') throw new Error('Empty target.');
    if (args.reader && method !== 'readPane' && args.read_after_ms == null) throw new Error('--diff-mode-id requires --wait when sending input.');
    const result = await invoke(method, args, app.opts());
    if (warning && result.ok !== false) result.warning = warning;
    write(await formatResult(result, app.opts().json));
  }
  const views = {
    list: 'Show the window, tab and pane tree',
    windows: 'Show active titles, pane directory and counts per window. Add --verbose for window names.',
    tabs: 'Group tabs by window and show the pane count for each tab',
    panes: 'List terminal panes',
  };
  for (const [name, description] of Object.entries(views)) {
    const depth = name === 'list' ? 'panes' : name;
    app.command(name).description(description)
      .argument('[target]', 'Optional w:, t: or p: ID or path')
      .action(target => call('listTerminals', { depth, kind: name, target }));
  }
  for (const [name, method, description] of [
    ['doctor', 'doctor', 'Check the installation and connection'],
    ['profiles', 'listProfiles', 'List profiles'],
    ['active', 'activePane', 'Show the active pane'],
    ['start', 'startWindow', 'Start a window with the default profile'],
  ]) app.command(name).description(description).action(() => call(method));

  function pane(name, description) {
    return app.command(name).description(description).argument('<session>', 'p: ID, path or UUID from it list', session);
  }
  app.command('info').description('Inspect a window, tab or pane. Does not report command completion.')
    .argument('<target>', 'w: window, t: tab, p: pane, path or pane UUID')
    .option('--tree', 'Show local child processes of a pane, including nested processes')
    .addHelpText('after', '\nWindow: state and foreground flag. Add --verbose for host PID.\nTab: parent window and member panes.\nPane: the session process, not the last command run inside it.')
    .action((target, options) => call('info', options.tree ? { target: session(target), tree: true } : { target }));
  const diff = command => command.option('--diff-mode-id <name>', 'Compare with this chat or reader’s previous snapshot')
    .option('--full', 'Force a fresh snapshot of the requested range');
  function diffArgs(opts) {
    if (opts.diffModeId === undefined) return {};
    if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(opts.diffModeId)) throw new Error('Invalid diff mode ID.');
    return { reader: opts.diffModeId, full: opts.full };
  }
  diff(pane('read', 'Read the end of the pane buffer'))
    .option('--lines <count>', 'Maximum lines to return', integer(1, 2000), 200)
    .option('--last-prompt', 'Read from the last shell prompt')
    .action((session_id, opts) => call('readPane', { session_id, max_lines: opts.lines, last_prompt: !!opts.lastPrompt, ...diffArgs(opts) }));

  function waitArgs(opts) {
    if (opts.lines !== undefined && opts.wait === undefined) throw new Error('--lines requires --wait when sending input.');
    return { read_after_ms: opts.wait, ...(opts.lines !== undefined && { max_lines: opts.lines }), ...diffArgs(opts) };
  }
  const withWait = command => diff(command).addHelpText('after', '\n' + partial)
    .option('--lines <count>', 'Lines to read with --wait (default 200)', integer(1, 2000))
    .option('--wait <ms>',
    'Read the buffer after 0 to 5000 ms, without waiting for completion', integer(0, 5000));
  withWait(pane('send', 'Send literal text. Embedded newlines may submit commands.'))
    .argument('[text]', 'Literal text, use -- before text starting with a dash')
    .option('--file <path>', 'Send UTF-8 or BOM-marked UTF-16 file contents')
    .option('--stdin', 'Read UTF-8 text from standard input')
    .option('--enter', 'Append Enter, replacing one final newline from file or stdin')
    .action(async (session_id, value, opts) => {
      const text = await inputText(value, opts, input, signal);
      let warning;
      if (opts.stdin && text.includes('?') && !/[^\x00-\x7f]/.test(text)) {
        const { fromWindowsPowerShell } = await import('./windows.js');
        if (fromWindowsPowerShell()) warning = 'Windows PowerShell may have replaced non-ASCII characters with ?. Check the pane before retrying. Prefer --file.';
      }
      return call('sendText', { session_id, text, enter: !!opts.enter, ...waitArgs(opts) }, warning);
    });
  withWait(pane('keys', 'Send consecutive key presses'))
    .argument('<keys...>', KEY_GUIDE)
    .addOption(new Option('--keymap <name>', 'Terminal key mapping').choices(KEYMAPS).default('xterm'))
    .action((session_id, keys, opts) => {
      if (keys.length > 100 || !keys.every(isSupportedKey)) throw new Error('Expected 1 to 100 supported keys. See it keys --help.');
      return call('sendKeys', { session_id, keys, keymap: opts.keymap, ...waitArgs(opts) });
    });
  const targeted = (name, description) => app.command(name).description(description).argument('<target>', 'ID or path from it list');
  for (const state of ['minimize', 'restore', 'maximize']) {
    targeted(state, state + ' a window').option('--foreground', 'Request focus')
      .action((target, opts) => call('setWindowState', { target, state, foreground: opts.foreground }));
  }
  targeted('focus', 'Focus a window, tab or pane').action(target => call('focus', { target }));
  targeted('close', 'Close a window, tab or pane').action(target => call('close', { target }));
  targeted('screenshot', 'Capture a window or tab as PNG').option('--output <file>', 'New PNG file, defaults to a temporary path')
    .action((target, opts) => call('captureTab', { target, output: opts.output }));
  const profile = cmd => cmd.option('--profile <id>', 'Terminal profile').option('--command <text>', 'Initial command line');
  profile(targeted('tab', 'Create a tab in a window')).option('--title <title>').option('--cwd <directory>').option('--activate')
    .action((target, { activate, ...opts }) => call('createTab', { target, ...opts, background: !activate }));
  const split = profile(pane('split', 'Split a pane')).option('--size <ratio>', 'Fraction from 0.1 to 0.9', Number, 0.5);
  const directions = ['left', 'right', 'up', 'down', 'auto'];
  for (const dir of directions) split.option('--' + dir);
  split.action((session_id, opts) => {
    const selected = directions.filter(d => opts[d]);
    if (selected.length > 1 || !(opts.size >= 0.1 && opts.size <= 0.9)) throw new Error('Invalid direction or size.');
    return call('splitPane', { session_id, direction: selected[0] ?? 'right', size: opts.size, profile: opts.profile, command: opts.command });
  });

  app.command('history').description('Search local history. Glob filters use * and ?.')
    .argument('[id]', 'Entry number', integer(1, Number.MAX_SAFE_INTEGER))
    .option('--last <count>', 'Newest entries', integer(1, 50), 10)
    .option('--cwd <glob>', 'Calling directory').option('--text <glob>', 'Command text')
    .option('--title <glob>', 'Window or tab title').option('--command <name>', 'CLI command')
    .option('--from <date>', 'Inclusive ISO date').option('--to <date>', 'Exclusive ISO date')
    .option('--pane <id>', 'Pane UUID or p: prefix', session)
    .option('--window <number>', 'Recorded window number', integer(1, Number.MAX_SAFE_INTEGER))
    .option('--tab <number>', 'Recorded tab index', integer(0, 4294967294))
    .addOption(new Option('--status <status>').choices(['ok', 'error', 'read_error']))
    .option('--output', 'Include output tails').option('--chars <count>', 'Output limit for one entry', integer(1, 20000))
    .action((id, opts) => call('history', { id, last: opts.last, start_at: opts.from, end_at: opts.to,
      cwd: opts.cwd, title: opts.title, text: opts.text, tool: opts.command, status: opts.status,
      pane: opts.pane, window_id: opts.window, tab_id: opts.tab, include_output: opts.output, output_max_chars: opts.chars }));
  return app;
}
