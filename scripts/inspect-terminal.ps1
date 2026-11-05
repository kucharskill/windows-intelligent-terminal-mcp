$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class TerminalProcessInfo {
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref int size);
    [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int size, out int returned);
    public static string Image(int pid) {
        var p=OpenProcess(0x1000,false,pid); if(p==IntPtr.Zero) return null;
        try { var text=new StringBuilder(32768); int size=text.Capacity; return QueryFullProcessImageName(p,0,text,ref size)?text.ToString():null; }
        finally { CloseHandle(p); }
    }
    public static bool? Elevated(int pid) {
        var p=OpenProcess(0x1000,false,pid); if(p==IntPtr.Zero) return null;
        IntPtr token=IntPtr.Zero;
        try { int value,size; if(!OpenProcessToken(p,8,out token) || !GetTokenInformation(token,20,out value,4,out size)) return null; return value!=0; }
        finally { if(token!=IntPtr.Zero) CloseHandle(token); CloseHandle(p); }
    }
}
'@
$package = Get-AppxPackage Microsoft.IntelligentTerminal | Select-Object -First 1
$installation = $null
if ($package) {
    $installation = [ordered]@{
        version = $package.Version.ToString()
        path = $package.InstallLocation
        wtcli = Join-Path $package.InstallLocation 'wtcli.exe'
        settings = Join-Path $env:LOCALAPPDATA ('Packages\' + $package.PackageFamilyName + '\LocalState\settings.json')
    }
}
$processes = @(Get-Process WindowsTerminal -ErrorAction SilentlyContinue | ForEach-Object {
    $image = [TerminalProcessInfo]::Image($_.Id)
    if (($package -and $image -and $image.StartsWith($package.InstallLocation + '\', [StringComparison]::OrdinalIgnoreCase)) -or -not $image) {
        [ordered]@{ pid = $_.Id; path = $image; elevated = [TerminalProcessInfo]::Elevated($_.Id); identified = [bool]$image }
    }
})
[ordered]@{ installation = $installation; elevated = [TerminalProcessInfo]::Elevated($PID); processes = $processes } | ConvertTo-Json -Depth 6 -Compress
