# Windows Intelligent Terminal MCP

Control Microsoft Intelligent Terminal from an MCP client. Inspect open windows and panes, send commands and key presses, read terminal output, and capture screenshots with colors and selections.

The server connects to the Release package of Microsoft Intelligent Terminal, a Windows Terminal fork with a terminal control API. Standard Windows Terminal does not provide this API.

## Setup

Requires Windows, Node.js 24 or later, and an installed Microsoft Intelligent Terminal Release package. Windows x64 with Node.js 24.22.0 and Intelligent Terminal 0.3.3083.0 has been tested. Screenshots require Windows 10 version 1903 or later.

```powershell
npx -y --prefer-online windows-intelligent-terminal-mcp@latest --doctor
npx -y --prefer-online windows-intelligent-terminal-mcp@latest --list
```

Open Intelligent Terminal before using its tools. Installation and API discovery happen automatically. Keep npm optional dependencies enabled so the prebuilt native binaries are installed.

Configure your MCP client to launch the package through npx. Include the optional administrator connection if you need to control elevated terminals:

```json
{
  "mcpServers": {
    "intelligent-terminal": {
      "command": "npx",
      "args": ["-y", "--prefer-online", "windows-intelligent-terminal-mcp@latest"]
    },
    "intelligent-terminal-admin": {
      "command": "npx",
      "args": ["-y", "--prefer-online", "windows-intelligent-terminal-mcp@latest", "--admin"]
    }
  }
}
```

Use `intelligent-terminal` for ordinary terminals and `intelligent-terminal-admin` for administrator terminals. Both connections initialize and expose their tools without UAC. The administrator connection requests UAC approval on its first tool call and reuses the elevated process until the connection closes. Allow at least 130 seconds for tool calls that may wait for UAC approval. Each connection has its own terminal list and identifiers.

Adapt the enclosing configuration format to your MCP client. Use `npx.cmd` if its Windows launcher requires the full command name. The process communicates over stdio. Each new launch checks npm for the latest version. Running connections keep their loaded code until restarted.

> [!TIP]
> To reduce duplicate and orphaned MCP processes and avoid filling the AI model’s context with unused tool definitions in applications such as Codex and Claude Code, we recommend using [MCP Hub Launcher](https://github.com/kucharskill/MCPHubLauncher) on Windows x64.
>
> It combines lightweight, on-demand tool discovery with [MCPHub](https://github.com/samanhappy/mcphub) for centralized server management, shared connections, on-demand startup, and automatic shutdown of idle stdio servers.

To run from a source checkout, use `npm ci` followed by `node src/index.js`. The checkout's `.npmrc` disables dependency installation scripts.

## Terminal tools

| Tools | Purpose |
| --- | --- |
| `doctor` | Check installation, API connectivity and privileges |
| `start_window` | Open a new terminal window, including when no window is running |
| `list_terminals` | Inspect the window, tab and pane tree |
| `list_profiles`, `active_pane`, `pane_status` | Inspect profiles and pane state |
| `send_text`, `send_keys`, `read_pane` | Interact with a shell or terminal application |
| `create_tab`, `split_pane`, `focus_pane`, `close_pane` | Manage tabs and panes |
| `set_window_state`, `close_window` | Restore, maximize, minimize or close terminal windows |
| `capture_tab` | Select a tab for a PNG screenshot |
| `set_project_context`, `list_history` | Identify the project and retrieve interaction history |

Call `list_terminals` with `{}` to see the window, tab and pane tree. Use the IDs from that tree for subsequent calls.

| Arguments to `list_terminals` | Result |
| --- | --- |
| `{"depth":"windows"}` | Windows only |
| `{"depth":"tabs","window_id":2}` | Tabs in window 2 |
| `{"window_id":2,"tab_id":0}` | Panes in the first tab of window 2 |

Tab positions start at zero and can change. A tab filter requires a window ID. Use `session_id` for pane input and output. Window `pid` is diagnostic and may be shared or missing. Pane size is shown as columns x rows, for example `120x40`. Shell information appears when reported. The list omits empty fields, false flags and built-in assistant panes.

Call `start_window` with `{}` to open the default profile. Use the returned `window_id` with `list_terminals` to find the new session. If the launch is pending, check the window list before trying again.

Use `close_window` to close all tabs and panes in a window. Terminal respects your confirmation and Keep running settings. Only `closed: true` confirms closure. If you see `pending: true`, check the window for a prompt.

Use `close_pane` for one session. Closing the last terminal pane can also close the window and any remaining built-in assistant panes. Only `window_closed: true` confirms that the window disappeared.

Executable discovery checks the installed Release package, verified running process paths, and PATH entries such as `wtai.exe`. The result is cached for up to five seconds and rechecked if the executable disappears or PATH changes. The `doctor` response includes the executable path and discovery source. PATH and process candidates must have the Intelligent Terminal product name and a sibling `wtcli.exe`. API compatibility still depends on the supported Release protocol.

For example, these are arguments to `send_text`:

```json
{
  "session_id": "GUID-FROM-LIST-PANES",
  "text": "echo hello",
  "enter": true,
  "read_after_ms": 1000
}
```

`send_text` sends literal text. `enter: true` submits it. Optional `read_after_ms` waits 0 to 5000 milliseconds and captures up to 200 lines into `output`. Omitting it returns an acknowledgement. The delay does not detect command completion.

`read_pane` returns the last `max_lines` lines, with a default of 200 and a maximum of 2000. `line_count` counts returned lines, `buffer_line_count` counts the available buffer, and `truncated` indicates omitted earlier lines. If the CLI response exceeds 8 MiB, the server reads the requested tail instead and reports a null total when it cannot determine the buffer size. `last_prompt: true` reads the last completed command when OSC 133 shell integration is available and omits the total buffer count.

Use `send_keys` for key presses:

```json
{
  "session_id": "GUID-FROM-LIST-PANES",
  "keys": ["ArrowDown", "Shift+Tab", "Ctrl+c", "F3"]
}
```

Keys execute in array order. Names follow W3C KeyboardEvent.key, with API-specific `Ctrl+`, `Alt+` and `Shift+` combinations. See the [keyboard reference](docs/keyboard.md) for supported names and application keymaps.

## Administrator sessions

User and administrator connections have separate terminal lists and identifiers. Add `--admin` to the MCP launch arguments to control elevated terminals. Initialization, tool discovery and ping do not prompt for UAC. The first tool call requests elevation; subsequent calls reuse that administrator process until the connection closes. Allow at least 130 seconds for tool calls that may include the interactive UAC prompt. CLI operations `--admin --list` and `--admin --doctor` request elevation immediately.

The elevated connection closes with its client. A new connection may require UAC again. `doctor` and `list_terminals` report when a separate administrator connection is needed.

## Interaction history

History is created automatically and stored locally in `%LOCALAPPDATA%\windows-intelligent-terminal-mcp\history\interactions.sqlite`. It records commands sent through MCP and the output returned by terminal reads. History queries are excluded from logging. Screenshots are excluded from the database.

Call `set_project_context` with an absolute Windows `project_cwd` to label subsequent calls. This metadata identifies the project without changing the terminal's working directory. The returned `context_id` identifies this MCP connection.

`list_history` combines optional time, project, connection, session, window, tab, title, tool and status filters. It returns the newest 10 entries by default, with a `last` limit of 50. Times use ISO 8601 with an explicit offset. `start_at` is inclusive and `end_at` is exclusive.

```json
{"project_cwd":"C:\\projects\\example","tool":"send_text","last":10}
{"id":42,"include_output":true,"output_max_chars":10000}
```

Lists show a command preview and `has_output`. Looking up an `id` returns the full command. `include_output` adds the last 2000 characters of saved output. For a single entry, `output_max_chars` can increase that limit to 20,000. `output_truncated` reports whether earlier saved text was omitted. Successful input delivery does not establish a shell command's exit status.

Terminal text can contain credentials or other sensitive information. The database retains the text returned by reads. A missing database is created automatically. A corrupt database detected at startup is archived and replaced where possible. History storage failure is reported on stderr while terminal tools remain available.

## Window screenshots

Call `list_terminals` with `{"depth":"tabs"}` to get current tab positions. For example, if window 2 has a second tab, call `capture_tab` with `{"window_id":2,"tab_id":1}`. Refresh the list after moving or closing tabs.

`capture_tab` returns a PNG image directly. Omitting `tab_id` captures the current tab, including when other windows cover it. Selecting another tab temporarily switches tabs and restores the previous selection afterward. Switching may bring the terminal to the foreground. The result reports `foreground_changed` and `previous_tab_restored`.

Minimized windows must be restored explicitly with `set_window_state`. Screenshots cover the window's visible panes, excluding scrollback. Windows may display a capture border. Captures have a five-second frame timeout and limits of 24 megapixels and 8 MiB.

## Troubleshooting

- Run `npm run doctor` to inspect the installed package and API connection. The server supports the Release package. Preview, Dev and portable installations are currently unsupported.
- Use explicit session IDs from the current privilege level. Closed sessions return an error.
- Input is limited to 12,000 characters per call. CLI calls time out after 15 seconds. After an input timeout, inspect the pane before retrying because the input may already have arrived.
- Match key presses to the active program. Full-screen applications can require the `application` keymap.

If Windows opens a plain console when Intelligent Terminal is selected as its default terminal, see the standalone [Intelligent Terminal default console fix](https://github.com/kucharskill/windows-intelligent-terminal-mcp/tree/main/fixes/intelligent-terminal-default-console). It has its own PowerShell installer and removal instructions and works independently of this MCP server.

## License

[MIT](LICENSE).
