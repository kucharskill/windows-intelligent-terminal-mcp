# Intelligent Terminal CLI

Use `it` to find Microsoft Intelligent Terminal windows, read a pane, send input to a running program or save a screenshot. Requires Windows, Node.js 24 or later and the Microsoft Intelligent Terminal Release package. Standard Windows Terminal lacks the required API.

Run the diagnostic check in PowerShell.

```powershell
npx -y --prefer-online windows-intelligent-terminal-cli@latest doctor
```

With Intelligent Terminal open, look for `connected: true`. If no window is open, replace `doctor` with `start`.

The examples use the executable name `it`. To run them without installing the CLI, replace `it` with `npx -y --prefer-online windows-intelligent-terminal-cli@latest`.

## Find a target

```powershell
it windows
it tabs w:a81f32
it panes t:b72e43 --json
it active
it list --verbose
```

Replace the example IDs with current values. Results use YAML by default. Use `--json` for JSON or `--verbose` to include full pane UUIDs. Pane commands accept a short ID, a full path such as `w:a81f32/t:b72e43/p:c93a54`, or a session UUID.

For `read`, `info`, `send` and `keys`, a full UUID skips discovery. History may then lack window and tab metadata. Window and tab IDs describe their current contents. Use `it list` again after a split, move or close. IDs can grow when prefixes collide. Built-in agent panes are omitted.

## Inspect a window, tab or pane

```powershell
it info w:a81f32
it info t:b72e43
it info p:c93a54 --tree
```

Window details show the window state and whether it is in the foreground. Add `--verbose` for the host PID. Use `--tree` on a pane to see local child processes. An `incomplete` flag marks branches that could not be verified. Tab details list the parent window and pane IDs. Pane details describe the session process. Its state and exit code do not tell you whether a command inside the shell has finished.

## Read and send input

```powershell
it read p:c93a54 --lines 40
it send p:c93a54 "git status" --enter --wait 300
it send p:c93a54 --file commands.txt
it keys p:c93a54 Ctrl+c
it info p:c93a54
```

`send` accepts literal text, `--file` (UTF-8 or UTF-16 with a byte order mark) or `--stdin` (UTF-8). Windows PowerShell can replace non-ASCII characters in a pipeline with `?`. Prefer `--file` for scripts. Embedded newlines can execute commands even without `--enter`. With `--enter`, the CLI replaces one final newline in a file or pipe with Enter, or appends Enter if there is none. For a literal argument it always appends Enter. Use `--` before an argument beginning with a dash. The limit is 12,000 characters.

`--wait` reads the buffer after 0 to 5000 ms. The program can still be running. Add `--lines 40` to limit the result of `send --wait` or `keys --wait`. Exit code `3` with `sent: true` means the input was sent and the read failed. Read the pane separately. Do not resend the input. Exit code `4` means delivery is uncertain. Check the pane with `it read` before retrying. See [keyboard input](docs/keyboard.md) for key names and maps.

## Compare successive reads

```powershell
it read p:c93a54 --diff-mode-id=reader1
it keys p:c93a54 ArrowDown --wait 200 --diff-mode-id=reader1
it read p:c93a54 --diff-mode-id=reader1 --full
```

Use a unique reader name or chat UUID on each call that should share a baseline. Calls without it leave the baseline unchanged. The first read, a range change or `--full` returns a snapshot. `unchanged` means the previous text still applies. For `append` or `delta`, split the previous text at LF, remove `drop_head` and `drop_tail` lines, then append `added_lines` lines from `content`. Check that `base_id` matches the previous `snapshot_id` before applying a change. Use `--full` if the IDs differ, `base_saved` is false or the previous result is missing. Serialize reads for each reader. Baselines expire after two hours.

## Manage windows and panes

```powershell
it profiles
it tab w:a81f32 --title Logs
it split p:c93a54 --right --size 0.4
it focus t:b72e43
it restore w:a81f32
it screenshot t:b72e43 --output tab.png
it close p:c93a54
```

`minimize`, `maximize` and `restore` take a window ID. For screenshots, restore minimized windows first. Switching tabs can bring the window forward. Check `previous_tab_restored` if a temporary switch was needed. Without `--output` the PNG goes to the system temporary directory.

Closing a window closes all tabs and panes. Closing its last ordinary pane can close the window and remaining built-in agent panes. A tab with several ordinary panes requires explicit pane closures. When an action is pending, check the state before trying again.

## History and administrator mode

```powershell
it history --cwd '*projects*' --text '*git*'
it history 152 --output --chars 4000
it --admin list
```

Commands and captured text may contain secrets. History is local to `%LOCALAPPDATA%\windows-intelligent-terminal-cli\history`. The CLI starts with an empty history and leaves earlier data in its original folder. It stores the requested snapshot even when only changes are printed. The directory filter uses the caller's working directory. Glob filters match the entire string, ignoring case. Use `*` for any number of characters and `?` for one.

Elevated windows have separate IDs and history filtering. The first elevated command requests UAC. The helper accepts subsequent elevated commands in the same user session until two hours after the last command finishes or the CLI confirms closure of the last elevated pane. Only run this version in a trusted user session. Help and version checks do not request elevation.

Use `it --help` or `it send --help` to see options. If Windows opens the wrong default console, see the [optional Windows workaround](fixes/intelligent-terminal-default-console/README.md).
