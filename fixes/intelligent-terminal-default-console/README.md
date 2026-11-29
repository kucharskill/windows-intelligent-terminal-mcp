# Intelligent Terminal default console fix

Restore console handoff when Windows opens a plain console instead of Microsoft Intelligent Terminal, even though Intelligent Terminal is selected as the default terminal application.

This standalone PowerShell workaround applies to the Microsoft Intelligent Terminal Release package. It uses the proxy DLL supplied with the installed package. It has been tested with versions 0.3.3083.0 and 0.3.3213.0. It requires neither Node.js nor an MCP client.

## Install

Run this command in PowerShell as your normal Windows user:

```powershell
irm https://raw.githubusercontent.com/kucharskill/windows-intelligent-terminal-mcp/main/fixes/intelligent-terminal-default-console/install.ps1 | iex
```

The command downloads and executes the installer from this repository. You can inspect [install.ps1](install.ps1) and [repair-default-terminal.ps1](repair-default-terminal.ps1) first.

The installer saves the fix in `%LOCALAPPDATA%\WindowsIntelligentTerminalFix`, registers the installed package's proxy DLL for the current user, and adds a sign-in refresh entry. Repeating the command updates the local script. Existing installations of the earlier repository script are migrated to the standalone location.

Close Intelligent Terminal completely and open a new console to test it. Select Intelligent Terminal as the default terminal application in Windows settings if needed. Installation does not change that selection.

## Status and refresh

Check the registration:

```powershell
& "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\WindowsIntelligentTerminalFix\repair-default-terminal.ps1" -Mode Status
```

The sign-in entry refreshes the DLL path after package updates. If Intelligent Terminal updates during the current login session, run the same command with `-Mode Refresh` and restart the terminal.

## Remove

Once the upstream problem is fixed, remove the proxy registration and sign-in entry:

```powershell
& "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\WindowsIntelligentTerminalFix\repair-default-terminal.ps1" -Mode Remove
```

The downloaded script remains in `%LOCALAPPDATA%\WindowsIntelligentTerminalFix` and can be deleted afterward. Restart Intelligent Terminal before testing without the fix.

## Scope

The workaround registers `OpenConsoleProxy.dll` under the current user's proxy CLSID `{BA251D6A-94D2-4523-AAA0-9477EE21766E}`. It validates the installed package manifest and DLL path before writing the registration. It refuses to replace a registration or startup command owned by another application.

It affects COM proxy resolution for the current user. Keep it only while needed. It does not patch installed binaries or select a default terminal.

The fix is maintained separately from the MCP runtime so it can be retired when Intelligent Terminal resolves the handoff issue. The historical `scripts/repair-default-terminal.ps1` entry point forwards to this implementation.
