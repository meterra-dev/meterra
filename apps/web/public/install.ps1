# Installs Meterra on Windows. No Node.js needed.
#
#   irm https://www.meterra.site/install.ps1 | iex
#   $env:METERRA_VAULT='0xYourVault'; irm https://www.meterra.site/install.ps1 | iex   (also sets up this agent)
#
# The program goes to %LOCALAPPDATA%\Meterra and is checked against the release's published SHA-256
# before it is used. Source: https://github.com/meterra-dev/meterra

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

  $releases = if ($env:METERRA_RELEASES) { $env:METERRA_RELEASES } else { 'https://github.com/meterra-dev/meterra/releases/latest/download' }
  $asset = 'meterra-windows-x64.exe'
  $dir = if ($env:METERRA_INSTALL_DIR) { $env:METERRA_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Meterra' }
  $exe = Join-Path $dir 'meterra.exe'
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("meterra-" + [Guid]::NewGuid().ToString('N') + '.exe')

  Write-Host 'Downloading Meterra for Windows...'
  Invoke-WebRequest -UseBasicParsing -Uri "$releases/$asset" -OutFile $tmp
  $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$releases/SHA256SUMS").Content
  if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
  $line = ($sums -split "`n") | Where-Object { $_.Trim().EndsWith(" $asset") } | Select-Object -First 1
  if (-not $line) { Remove-Item $tmp -Force; throw "Meterra install: the release lists no checksum for $asset." }
  $expected = ($line.Trim() -split '\s+')[0].ToLower()
  $actual = (Get-FileHash -Algorithm SHA256 -Path $tmp).Hash.ToLower()
  if ($expected -ne $actual) { Remove-Item $tmp -Force; throw 'Meterra install: the download does not match its published checksum. Nothing was installed.' }

  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  if (Test-Path $exe) {
    # A running copy cannot be replaced, but it can be moved aside; meterra removes it on its next start.
    try { Remove-Item $exe -Force } catch { Move-Item $exe ($exe -replace '\.exe$', '.old.exe') -Force }
  }
  Move-Item $tmp $exe -Force

  # Make `meterra` work in new terminals. Agent apps are given the full path, so they do not need this.
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not (($userPath -split ';') -contains $dir)) {
    $newPath = if ([string]::IsNullOrEmpty($userPath)) { $dir } else { "$userPath;$dir" }
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
  }
  if (-not (($env:Path -split ';') -contains $dir)) { $env:Path = "$env:Path;$dir" }

  $version = & $exe --version
  Write-Host "Installed $exe ($version)"

  if ($env:METERRA_VAULT) {
    & $exe setup $env:METERRA_VAULT
  } else {
    Write-Host ''
    Write-Host 'Next: meterra setup 0xYourVault'
    Write-Host 'Your vault address and this command are on your dashboard: https://www.meterra.site/app'
  }
}
