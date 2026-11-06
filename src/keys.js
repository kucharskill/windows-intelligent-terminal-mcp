// W3C KeyboardEvent.key names + readable Ctrl+/Alt+/Shift+ combinations.
// Encode key presses as xterm input sequences.
const ESC = '\x1b';
const basic = { Enter: '\r', Tab: '\t', Escape: ESC, Backspace: '\x7f', ' ': ' ',
  'Shift+Tab': `${ESC}[Z`, Space: ' ', BSpace: '\b' };
const cursor = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D', Home: 'H', End: 'F' };
const functions = { F1: 'P', F2: 'Q', F3: 'R', F4: 'S' };
const tilde = { Insert: 2, Delete: 3, PageUp: 5, PageDown: 6, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 };
const sequences = { ...basic };
for (let code = 33; code <= 126; code++) {
  const character = String.fromCharCode(code);
  sequences[character] = character;
  sequences[`Alt+${character}`] = ESC + character;
}
for (const [key, final] of Object.entries(cursor)) sequences[key] = `${ESC}[${final}`;
for (const [key, final] of Object.entries(functions)) sequences[key] = `${ESC}O${final}`;
for (const [key, number] of Object.entries(tilde)) sequences[key] = `${ESC}[${number}~`;
for (let i = 0; i < 26; i++) {
  const letter = String.fromCharCode(97 + i);
  sequences[`Ctrl+${letter}`] = String.fromCharCode(i + 1);
  sequences[`Ctrl+${letter.toUpperCase()}`] = String.fromCharCode(i + 1);
  sequences[`C-${letter}`] = String.fromCharCode(i + 1); // Existing API compatibility.
}
for (const [key, value] of Object.entries(basic)) {
  if (key !== 'Shift+Tab') sequences[`Alt+${key}`] = ESC + value;
}
// xterm modifier parameter = 1 + Shift(1) + Alt(2) + Ctrl(4).
for (const [prefix, parameter] of Object.entries({ 'Shift+': 2, 'Alt+': 3, 'Ctrl+': 5,
  'Alt+Shift+': 4, 'Ctrl+Shift+': 6, 'Ctrl+Alt+': 7, 'Ctrl+Alt+Shift+': 8 })) {
  for (const [key, final] of Object.entries({ ...cursor, ...functions })) sequences[prefix + key] = `${ESC}[1;${parameter}${final}`;
  for (const [key, number] of Object.entries(tilde)) sequences[prefix + key] = `${ESC}[${number};${parameter}~`;
}

export const KEY_NAMES = Object.keys(sequences);
export const KEYMAPS = ['xterm', 'application', 'mc'];
export const KEY_GUIDE = 'Use W3C key names: ArrowUp/ArrowDown/ArrowLeft/ArrowRight, Home, End, PageUp, PageDown, Insert, Delete, Backspace, Enter, Tab, Escape, F1-F12. Combinations use Ctrl+, Alt+, Shift+ in that order, e.g. Ctrl+c, Ctrl+ArrowLeft, Shift+Tab, Ctrl+Shift+F3. Array items are consecutive presses, not a held chord. Plain single ASCII characters and " " are allowed; use send_text for longer text. Legacy C-a..C-z, BSpace and Space still work. Default keymap=xterm uses normal cursor mode. Use application only when the target program expects SS3 cursor keys. Other keymaps are optional application-specific compatibility modes, not general defaults. Determine the running program and read its current screen before choosing actions. Key bindings depend on that program, its configuration and TERM. Meta/Win and GUI shortcuts are unsupported.';

export function encodeKeys(keys, keymap = 'xterm') {
  if (!KEYMAPS.includes(keymap)) throw new Error('Nieobsługiwana mapa klawiszy.');
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > 100) throw new Error('Podaj od 1 do 100 klawiszy.');
  return keys.map(key => {
    if (typeof key !== 'string' || !Object.hasOwn(sequences, key)) throw new Error(`Nieobsługiwany klawisz: ${String(key)}. Użyj nazw W3C, np. ArrowDown, Shift+Tab, Ctrl+c, F3.`);
    if (keymap === 'mc' && /^F(?:[1-9]|10)$/.test(key)) return ESC + String(Number(key.slice(1)) % 10);
    if (keymap !== 'xterm' && Object.hasOwn(cursor, key)) return `${ESC}O${cursor[key]}`;
    return sequences[key];
  }).join('');
}
