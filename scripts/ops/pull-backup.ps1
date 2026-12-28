# Copies the newest encrypted backups (the database and the bot settings) from the server to this computer.
# The file stays encrypted; keep the key in a password manager, not next to the copies.
# Setup and restore steps: docs/operations/backups.md.
param(
  [string]$Server = "bodycast",
  [string]$RemoteDirectory = "/var/backups/bodycast/daily",
  [string]$Directory = (Join-Path $env:USERPROFILE "Documents\bodycast-private\backups"),
  [int]$KeepDays = 7,
  [int]$KeepWeeks = 4,
  # Adds the daily task instead of copying. A run missed while the computer was off starts once it is on again.
  [switch]$Register
)

$ErrorActionPreference = "Stop"
if ($Register) {
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`""
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 15)
  Register-ScheduledTask -TaskName "BodyCast backup copy" -Trigger (New-ScheduledTaskTrigger -Daily -At "12:00") -Action $action -Settings $settings -Force | Out-Null
  Write-Output "The daily task is set."
  return
}
New-Item -ItemType Directory -Force -Path $Directory | Out-Null

foreach ($pattern in "bodycast-*.pgdump.enc", "gymbeam-*.tar.gz.enc") {
  $newest = (ssh -o BatchMode=yes $Server "ls -1 $RemoteDirectory/$pattern | sort | tail -1")
  if ($LASTEXITCODE -ne 0 -or -not $newest) { throw "There is no $pattern backup on the server." }
  $name = $newest.Trim().Split("/")[-1]
  $target = Join-Path $Directory $name

  if (-not (Test-Path $target)) {
    $partial = "$target.part"
    scp -q -o BatchMode=yes "${Server}:$($newest.Trim())" $partial
    if ($LASTEXITCODE -ne 0) { throw "The copy did not finish." }
    $expected = (ssh -o BatchMode=yes $Server "sha256sum '$($newest.Trim())'").Split(" ")[0]
    $actual = (Get-FileHash -Algorithm SHA256 $partial).Hash
    if ($expected -ne $actual) { Remove-Item $partial; throw "The copy differs from the file on the server." }
    Move-Item $partial $target
  }

  # Keep the newest copies, and one copy for each of the last weeks.
  $copies = Get-ChildItem $Directory -Filter $pattern | Sort-Object Name -Descending
  $weekly = $copies | Group-Object { $day = [datetime]::ParseExact(($_.Name -replace '^\D+(\d{8}).*$', '$1'), "yyyyMMdd", $null); $day.AddDays(-(([int]$day.DayOfWeek + 6) % 7)).ToString("yyyyMMdd") } |
    Sort-Object Name -Descending | Select-Object -First $KeepWeeks | ForEach-Object { $_.Group[0].Name }
  $copies | Select-Object -Skip $KeepDays | Where-Object { $weekly -notcontains $_.Name } | Remove-Item

  Write-Output "Copy on this computer: $target"
}
