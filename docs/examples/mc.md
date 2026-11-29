# Midnight Commander example

When the target pane is running Midnight Commander, use the `mc` keymap:

```json
{"session_id":"GUID","keys":["ArrowDown"],"keymap":"mc"}
{"session_id":"GUID","keys":["Tab"],"keymap":"mc"}
{"session_id":"GUID","keys":["F3"],"keymap":"mc"}
{"session_id":"GUID","keys":["F10"],"keymap":"mc"}
```

With the usual MC bindings, F3 previews the selected file. F10 closes the viewer, and another F10 exits MC. Read the pane after each screen change to check the result.

For file search, send `Ctrl+s`, the name with `send_text`, then `["Escape", "Escape"]`. Read the selection before opening a preview.

A single Escape may wait for another character as a sequence prefix. Send both Escape presses in the same call when cancelling a search or menu.

The Escape-plus-digit function key convention is described in the [MC FAQ](https://github.com/MidnightCommander/mc/blob/master/doc/FAQ). The `mc` keymap sends the sequence in one call. For the complete key naming rules, see the [keyboard reference](../keyboard.md).
