param(
    [ValidateSet('Install', 'Refresh', 'Status', 'Remove')]
    [string]$Mode = 'Refresh',
    [string]$PreviousScriptPath
)

$ErrorActionPreference = 'Stop'
$proxyClsid = '{BA251D6A-94D2-4523-AAA0-9477EE21766E}'
$owner = 'IntelligentTerminalProxyRepair'
$runPath = 'Software\Microsoft\Windows\CurrentVersion\Run'
$classesPath = 'Software\Classes\CLSID'
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$startupCommand = '"{0}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "{1}" -Mode Refresh' -f $powershell, $PSCommandPath
$user = [Microsoft.Win32.Registry]::CurrentUser

$run = $user.OpenSubKey($runPath, $true)
$classes = $user.OpenSubKey($classesPath, $true)
$proxy = $null
try {
    if ($classes) { $proxy = $classes.OpenSubKey($proxyClsid, $true) }
    $owned = $proxy -and $proxy.GetValue($owner) -eq 1
    $startup = if ($run) { $run.GetValue($owner) }

    if ($Mode -eq 'Status') {
        $dll = $null
        if ($proxy) {
            $server = $proxy.OpenSubKey('InprocServer32')
            if ($server) {
                try { $dll = $server.GetValue('') } finally { $server.Dispose() }
            }
        }
        [pscustomobject]@{
            ManagedProxy = [bool]$owned
            ProxyDll = $dll
            ProxyDllExists = [bool]($dll -and (Test-Path -LiteralPath $dll -PathType Leaf))
            LogonRefresh = $startup -eq $startupCommand
        }
        return
    }

    if ($proxy -and !$owned) { throw "The proxy CLSID already has a registration managed by another application: $proxyClsid" }
    $previousCommand = if ($PreviousScriptPath) {
        '"{0}" -NoProfile -NonInteractive -WindowStyle Hidden -File "{1}" -Mode Refresh' -f $powershell, $PreviousScriptPath
    }
    $previousUpdatedCommand = if ($PreviousScriptPath) {
        '"{0}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "{1}" -Mode Refresh' -f $powershell, $PreviousScriptPath
    }
    $migrating = $owned -and $PreviousScriptPath -and $startup -in @($previousCommand, $previousUpdatedCommand)
    if ($Mode -in 'Install', 'Remove' -and $startup -and $startup -ne $startupCommand -and !$migrating) {
        throw "The startup entry $owner belongs to another command."
    }

    if ($Mode -eq 'Remove') {
        if ($startup) { $run.DeleteValue($owner, $false) }
        if ($owned) {
            $proxy.DeleteSubKey('InprocServer32', $false)
            $proxy.Dispose()
            $proxy = $null
            $classes.DeleteSubKey($proxyClsid, $false)
        }
        Write-Output 'Proxy repair and logon refresh removed.'
        return
    }

    $package = Get-AppxPackage -Name Microsoft.IntelligentTerminal |
        Where-Object { $_.PackageFamilyName -eq 'Microsoft.IntelligentTerminal_8wekyb3d8bbwe' -and !$_.IsResourcePackage } |
        Sort-Object Version -Descending | Select-Object -First 1
    if (!$package) { throw 'The Microsoft Intelligent Terminal release package was not found.' }

    $manifest = Get-AppxPackageManifest -Package $package.PackageFullName
    $declaredProxy = $manifest.SelectSingleNode("//*[local-name()='ProxyStub' and @Id='$($proxyClsid.Trim('{}'))' and @Path='OpenConsoleProxy.dll']")
    if (!$declaredProxy) { throw 'The installed package no longer declares the expected proxy.' }

    $dllPath = Join-Path $env:ProgramData "Microsoft\Windows\AppRepository\Packages\$($package.PackageFullName)\PackagedCom\OpenConsoleProxy.dll"
    if (!(Test-Path -LiteralPath $dllPath -PathType Leaf)) { throw "The package proxy DLL was not found: $dllPath" }

    if (!$classes) { $classes = $user.CreateSubKey($classesPath) }
    if (!$proxy) {
        $proxy = $classes.CreateSubKey($proxyClsid)
        $proxy.SetValue($owner, 1, [Microsoft.Win32.RegistryValueKind]::DWord)
    }
    $server = $proxy.CreateSubKey('InprocServer32')
    try {
        $server.SetValue('ThreadingModel', 'Both', [Microsoft.Win32.RegistryValueKind]::String)
        $server.SetValue('', $dllPath, [Microsoft.Win32.RegistryValueKind]::String)
    } finally { $server.Dispose() }

    if ($Mode -eq 'Install') {
        if (!$run) { $run = $user.CreateSubKey($runPath) }
        $run.SetValue($owner, $startupCommand, [Microsoft.Win32.RegistryValueKind]::String)
    }
    Write-Output "Intelligent Terminal proxy ready for package $($package.Version)."
} finally {
    if ($proxy) { $proxy.Dispose() }
    if ($classes) { $classes.Dispose() }
    if ($run) { $run.Dispose() }
}
