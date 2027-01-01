# Keyboard input

```powershell
it keys p:c93a54 ArrowDown Shift+Tab Ctrl+c F3
```

Use W3C key names. Each argument represents a single key or chord. Modifiers are case-sensitive.

| Group | Names |
| --- | --- |
| Basic | `Enter`, `Tab`, `Escape`, `Backspace`, `" "` |
| Arrows | `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight` |
| Navigation | `Home`, `End`, `PageUp`, `PageDown`, `Insert`, `Delete` |
| Function keys | `F1` through `F12` |
| Control letters | `Ctrl+a` through `Ctrl+z` |
| Alt input | Printable ASCII, for example `Alt+x`, `Alt+0`, `Alt+/`, plus `Alt+Enter`, `Alt+Tab`, `Alt+Backspace` |
| Reverse tab | `Shift+Tab` |
| Modified navigation and function keys | Combinations of `Ctrl+`, `Alt+`, `Shift+` |
| Individual characters | Printable ASCII. Send longer text and Unicode with `it send`. |

Order modifiers as Ctrl, Alt, Shift, for example `Ctrl+Alt+Delete` or `Ctrl+Shift+F3`. Terminal input cannot represent every GUI shortcut. Win/Meta, standalone modifiers, `Ctrl+Space`, `Ctrl+Shift+T` and the Kitty keyboard protocol are unsupported. The CLI rejects unsupported key names. Sending `Ctrl+Alt+Delete` delivers terminal input to the running program.

Legacy aliases `C-a` through `C-z`, `Space` and `BSpace` remain available. `BSpace` sends BS. `Backspace` sends DEL.

## Keymaps

| `keymap` | Encoding |
| --- | --- |
| `xterm` (default) | Normal cursor mode with CSI arrows and Home/End |
| `application` | Application cursor mode with SS3 arrows and Home/End |
| `mc` | Application cursor mode, with plain F1-F10 encoded as Escape plus a digit, using 0 for F10 |

Other combinations follow [xterm conventions](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html). Behavior depends on the program, its shortcuts, TERM and terminfo. Select a keymap for the active program and read the pane after input to check its effect.

`it send` sends literal text. Passing `"F3"` to it types those characters. Use named keys through `it keys` for keyboard input.

See the [Midnight Commander example](examples/mc.md) for the optional `mc` map.
