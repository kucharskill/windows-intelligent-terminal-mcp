import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeKeys, KEY_NAMES } from '../src/keys.js';

test('W3C navigation and function keys use xterm sequences', () => {
  assert.equal(encodeKeys(['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft']), '\x1b[A\x1b[B\x1b[C\x1b[D');
  assert.equal(encodeKeys(['Home', 'End', 'Insert', 'Delete', 'PageUp', 'PageDown']), '\x1b[H\x1b[F\x1b[2~\x1b[3~\x1b[5~\x1b[6~');
  assert.equal(encodeKeys(['F1', 'F2', 'F3', 'F4', 'F5', 'F10', 'F11', 'F12']), '\x1bOP\x1bOQ\x1bOR\x1bOS\x1b[15~\x1b[21~\x1b[23~\x1b[24~');
});

test('readable modifiers distinguish a chord from consecutive presses', () => {
  assert.equal(encodeKeys(['Ctrl+c', 'Ctrl+C', 'Alt+x', 'Shift+Tab']), '\x03\x03\x1bx\x1b[Z');
  assert.equal(encodeKeys(['Ctrl+ArrowLeft', 'Alt+ArrowRight', 'Ctrl+Shift+F3', 'Ctrl+Alt+Shift+Delete']), '\x1b[1;5D\x1b[1;3C\x1b[1;6R\x1b[3;8~');
  assert.equal(encodeKeys(['Escape', '0']), '\x1b0');
  assert.equal(encodeKeys(['Alt+0']), '\x1b0');
});

test('MC portable function keys and application cursor mode are explicit', () => {
  assert.equal(encodeKeys(['F1', 'F3', 'F10'], 'mc'), '\x1b1\x1b3\x1b0');
  assert.equal(encodeKeys(['ArrowDown', 'Home'], 'application'), '\x1bOB\x1bOH');
  assert.equal(encodeKeys(['ArrowDown', 'Home'], 'mc'), '\x1bOB\x1bOH');
  assert.equal(encodeKeys(['Ctrl+ArrowLeft'], 'mc'), '\x1b[1;5D');
});

test('old Ctrl syntax remains compatible and no supported key generates NUL', () => {
  assert.equal(encodeKeys(['C-c', 'BSpace', 'Space', 'Backspace']), '\x03\b \x7f');
  for (const key of KEY_NAMES) assert(!encodeKeys([key]).includes('\0'), key);
  assert.throws(() => encodeKeys(['Ctrl+Space']), /Nieobsługiwany klawisz/);
  assert.throws(() => encodeKeys(['Ctrl+Shift+T']), /Nieobsługiwany klawisz/);
  assert.throws(() => encodeKeys(['__proto__']), /Nieobsługiwany klawisz/);
  assert.throws(() => encodeKeys(['ArrowDown'], 'guess'), /mapa/);
});
