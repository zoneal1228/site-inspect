# McKinley Facilities home sync server.
# Lives in E:\SiteInspect\server; inspections and photos are saved in E:\SiteInspect\data.
# Started at Windows sign-in by the "Site Inspect Server" scheduled task (see install.ps1).
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$data = Join-Path $root 'data'
$port = 8787
New-Item -ItemType Directory -Force $data | Out-Null

# The sync key the iPhone app must send. Made once, kept in config.json.
$cfg = Join-Path $here 'config.json'
if (-not (Test-Path $cfg)) {
    $chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'.ToCharArray()
    $bytes = New-Object byte[] 16
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $k = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
    $key = $k.Substring(0,4) + '-' + $k.Substring(4,4) + '-' + $k.Substring(8,4) + '-' + $k.Substring(12,4)
    @{ key = $key; port = $port } | ConvertTo-Json | Out-File -Encoding utf8 $cfg
}
$conf = Get-Content $cfg -Raw | ConvertFrom-Json

Add-Type -TypeDefinition (Get-Content (Join-Path $here 'SiteServer.cs') -Raw) -Language CSharp

while ($true) {
    try { [SiteServer]::Run($data, $conf.key, $here, [int]$conf.port) }
    catch { [SiteServer]::Log("Server stopped: $($_.Exception.Message). Restarting in 15 seconds."); Start-Sleep 15 }
}
