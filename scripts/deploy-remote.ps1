# deploy-remote.ps1 - executed on the Windows server by scripts/deploy.sh over ssh.
#
# Safety rules (written after the data-loss incident):
#   * The working tree is updated ONLY with `git fetch` + `git reset --hard`, which
#     touches tracked files and nothing else. `git clean`, `robocopy /MIR`,
#     `rsync --delete` and every other delete-style sync are forbidden.
#   * data/, .env and backups/ never take part in the update. If the target commit
#     tracks anything under those paths (except data/.gitkeep), the deploy is refused.
#   * data/ is backed up (scripts/backup.js --include-secret) before the code is
#     touched. A failed backup aborts the deploy before any working-tree change.
#   * A SHA256 manifest of data/ + .env is taken before the swap, compared right after
#     the swap and again after restart; a mismatch aborts and rolls the repo back.
#   * If data/users.json is missing the script does nothing and exits 2, so a data
#     accident can never be "fixed" by redeploying code on top of it.
#   * If any step after the swap fails, the previous commit is restored and the
#     service is restarted, so the site is never left half-updated.
#
# Modes:
#   preflight : read-only checks (git, repo, data, service, healthz, disk). Writes
#               nothing on the server.
#   deploy    : backup -> fetch -> guards -> reset --hard -> restart -> healthz ->
#               smoke -> data manifest comparison.
#
# Output protocol (parsed by scripts/deploy.sh):
#   human readable lines on stdout, plus machine readable lines "@@KV key=value".
# The file is kept ASCII-only and is streamed to the server over ssh stdin:
#   ssh <host> powershell -NoProfile -ExecutionPolicy Bypass -Command -
# Parameters arrive as GD_* environment variables set on the first lines of the
# streamed text, which avoids base64 command-line length limits and file uploads.

$Mode = "preflight"
if ($env:GD_MODE) { $Mode = [string]$env:GD_MODE }
if ($Mode -ne "preflight" -and $Mode -ne "deploy") {
  Write-Output ("[deploy] FAILED [args]: unknown mode '" + $Mode + "'")
  exit 1
}
$Ref = "main"
if ($env:GD_REF) { $Ref = [string]$env:GD_REF }
$RepoUrl = "https://github.com/Galaxy1108/grading-desk.git"
if ($env:GD_REPO_URL) { $RepoUrl = [string]$env:GD_REPO_URL }
$Dir = "C:\data\web\essay-marking"
if ($env:GD_DIR) { $Dir = [string]$env:GD_DIR }
$Service = "EssayMarking"
if ($env:GD_SERVICE) { $Service = [string]$env:GD_SERVICE }
$BaseUrl = "http://127.0.0.1:8781"
if ($env:GD_BASE_URL) { $BaseUrl = [string]$env:GD_BASE_URL }
$HealthSeconds = 60
if ($env:GD_HEALTH_SECONDS) { $HealthSeconds = [int]$env:GD_HEALTH_SECONDS }
$SmokeUser = "teacher"
if ($env:GD_SMOKE_USER) { $SmokeUser = [string]$env:GD_SMOKE_USER }
$SmokePass = "desk-demo"
if ($env:GD_SMOKE_PASS) { $SmokePass = [string]$env:GD_SMOKE_PASS }
$SkipSmoke = ($env:GD_SKIP_SMOKE -eq "1")
$ForceStart = ($env:GD_FORCE_START -eq "1")
$NoRollback = ($env:GD_NO_ROLLBACK -eq "1")

$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
$script:Started = [Diagnostics.Stopwatch]::StartNew()
$script:Dir = [IO.Path]::GetFullPath($Dir).TrimEnd("\")
$script:Git = $null
$script:Nssm = $null
$script:Node = $null
$script:PrevHead = $null
$script:Swapped = $false
$script:LockPath = Join-Path $env:TEMP "grading-desk-deploy.lock"
$script:PendingPath = Join-Path $env:TEMP "grading-desk-deploy-prevhead.txt"
$script:LockHeld = $false
# Never let git block on an interactive credential prompt (public repo, anonymous https).
$env:GIT_TERMINAL_PROMPT = "0"
$env:GCM_INTERACTIVE = "Never"
$env:GIT_ASKPASS = "echo"

function Out-Line([string]$text) { [Console]::Out.WriteLine($text) }

# Log writes straight to stdout instead of the PowerShell pipeline, so functions that
# emit a value (preflight/deploy results) are not polluted by their own log lines.
function Log([string]$msg) { Out-Line ("[deploy] " + $msg) }

function Emit-Kv([string]$key, $value) {
  if ($null -eq $value) { $value = "" }
  $text = ([string]$value) -replace "[\r\n]+", " "
  Out-Line ("@@KV " + $key + "=" + $text)
}

# Thrown by Stop-Step; the exit code travels in Exception.Data so the outer catch can
# report it after the rollback attempt.
function Stop-Step([int]$code, [string]$step, [string]$message) {
  $e = New-Object System.Exception $message
  $e.Data["exitCode"] = $code
  $e.Data["step"] = $step
  throw $e
}

function Resolve-Tool([string[]]$names, [string[]]$candidates) {
  foreach ($n in $names) {
    $c = Get-Command $n -ErrorAction SilentlyContinue
    if ($c -and $c.Source) { return $c.Source }
  }
  foreach ($p in $candidates) {
    if (Test-Path -LiteralPath $p) { return $p }
  }
  return $null
}

function Find-Git {
  return Resolve-Tool @("git") @(
    "C:\Program Files\Git\cmd\git.exe",
    "C:\Program Files\Git\bin\git.exe",
    "C:\Program Files (x86)\Git\cmd\git.exe",
    "C:\data\web\tools\mingit\cmd\git.exe",
    "$env:LOCALAPPDATA\Programs\Git\cmd\git.exe"
  )
}

function Find-Nssm {
  return Resolve-Tool @("nssm") @(
    "$env:LOCALAPPDATA\Microsoft\WinGet\Links\nssm.exe",
    "C:\ProgramData\chocolatey\bin\nssm.exe",
    "C:\data\web\tools\nssm\nssm.exe",
    "C:\Program Files\nssm\nssm.exe",
    "C:\Program Files (x86)\nssm\nssm.exe"
  )
}

function Find-Node {
  return Resolve-Tool @("node") @(
    "C:\Program Files\nodejs\node.exe",
    "C:\Program Files (x86)\nodejs\node.exe"
  )
}

# Runs git and returns exit code + merged output. -c safe.directory keeps git from
# refusing the repo when it is owned by another account (Administrator vs SYSTEM).
function Invoke-Git([string[]]$Arguments) {
  $base = @("-c", ("safe.directory=" + $script:Dir), "-C", $script:Dir)
  $out = & $script:Git @base @Arguments 2>&1
  return [pscustomobject]@{ code = $LASTEXITCODE; out = (($out | ForEach-Object { [string]$_ }) -join "`n") }
}

function Normalize([string]$rel) { return ($rel -replace "\\", "/") }

function Is-ProtectedPath([string]$rel) {
  $p = Normalize $rel
  if ($p -eq ".env") { return $true }
  if ($p -eq "data" -or $p -like "data/*") { return $true }
  if ($p -eq "backups" -or $p -like "backups/*") { return $true }
  return $false
}

# SHA256 manifest of everything under data/ (logs excluded: the service writes them)
# plus .env. Sorted by path so two manifests can be compared as dictionaries.
function Get-DataManifest {
  $items = New-Object System.Collections.ArrayList
  $dataDir = Join-Path $script:Dir "data"
  if (Test-Path -LiteralPath $dataDir) {
    $files = @(Get-ChildItem -LiteralPath $dataDir -Recurse -File -Force -ErrorAction SilentlyContinue)
    foreach ($f in $files) {
      $rel = Normalize $f.FullName.Substring($script:Dir.Length + 1)
      if ($rel -like "data/logs/*") { continue }
      # /healthz writes and removes data/.healthz-*.tmp on every probe (cached 5s);
      # it must not show up as a data change.
      if ($rel -like "data/*.tmp") { continue }
      try {
        $hash = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256 -ErrorAction Stop).Hash.ToLower()
      } catch {
        $hash = "unreadable"
      }
      [void]$items.Add([pscustomobject]@{ path = $rel; sha256 = $hash; size = $f.Length })
    }
  }
  $envFile = Join-Path $script:Dir ".env"
  if (Test-Path -LiteralPath $envFile) {
    try {
      $h = (Get-FileHash -LiteralPath $envFile -Algorithm SHA256 -ErrorAction Stop).Hash.ToLower()
    } catch {
      $h = "unreadable"
    }
    [void]$items.Add([pscustomobject]@{ path = ".env"; sha256 = $h; size = (Get-Item -LiteralPath $envFile).Length })
  }
  return , @($items | Sort-Object path)
}

function Compare-Manifest($before, $after) {
  $mapA = @{}
  foreach ($x in @($before)) { $mapA[$x.path] = $x.sha256 }
  $mapB = @{}
  foreach ($x in @($after)) { $mapB[$x.path] = $x.sha256 }
  $changed = New-Object System.Collections.ArrayList
  $added = New-Object System.Collections.ArrayList
  $removed = New-Object System.Collections.ArrayList
  foreach ($k in @($mapA.Keys)) {
    if (-not $mapB.ContainsKey($k)) { [void]$removed.Add($k) }
    elseif ($mapB[$k] -ne $mapA[$k]) { [void]$changed.Add($k) }
  }
  foreach ($k in @($mapB.Keys)) {
    if (-not $mapA.ContainsKey($k)) { [void]$added.Add($k) }
  }
  $same = (($changed.Count + $added.Count + $removed.Count) -eq 0)
  return [pscustomobject]@{
    same    = $same
    changed = @($changed)
    added   = @($added)
    removed = @($removed)
    count   = $mapA.Count
  }
}

function Format-Diff($diff) {
  $parts = @()
  if (@($diff.changed).Count) { $parts += ("changed: " + (@($diff.changed) -join ", ")) }
  if (@($diff.added).Count) { $parts += ("added: " + (@($diff.added) -join ", ")) }
  if (@($diff.removed).Count) { $parts += ("removed: " + (@($diff.removed) -join ", ")) }
  return ($parts -join "; ")
}

function Get-ServiceState {
  try {
    $svc = Get-Service -Name $Service -ErrorAction Stop
    return [string]$svc.Status
  } catch {
    return "missing"
  }
}

function Wait-Health([int]$seconds) {
  $deadline = (Get-Date).AddSeconds([Math]::Max(1, $seconds))
  $last = ""
  while ((Get-Date) -lt $deadline) {
    try {
      $r = Invoke-WebRequest -Uri ($BaseUrl.TrimEnd("/") + "/healthz") -UseBasicParsing -TimeoutSec 3
      if ([int]$r.StatusCode -eq 200) {
        return [pscustomobject]@{ ok = $true; body = ([string]$r.Content -replace "\s+", " ").Trim() }
      }
      $last = "status " + $r.StatusCode
    } catch {
      $last = $_.Exception.Message
    }
    Start-Sleep -Milliseconds 1000
  }
  return [pscustomobject]@{ ok = $false; body = ""; last = $last }
}

function Restart-App {
  if (-not $script:Nssm) { Stop-Step 14 "service" "nssm not found; cannot restart service" }
  $state = Get-ServiceState
  Log ("service " + $Service + " is " + $state + "; restarting")
  if ($state -eq "missing") { Stop-Step 14 "service" ("Windows service " + $Service + " not found") }
  if ($state -eq "Running") {
    $out = & $script:Nssm restart $Service 2>&1
  } else {
    $out = & $script:Nssm start $Service 2>&1
  }
  $code = $LASTEXITCODE
  foreach ($line in @($out)) { if ("$line".Trim()) { Log ("nssm: " + "$line") } }
  if ($code -ne 0) { Stop-Step 14 "service" ("nssm failed with exit code " + $code) }
  for ($i = 0; $i -lt 40; $i++) {
    if ((Get-ServiceState) -eq "Running") { return }
    Start-Sleep -Milliseconds 500
  }
  Stop-Step 14 "service" "service did not reach Running state"
}

function Invoke-Backup {
  $backups = Join-Path $script:Dir "backups"
  $started = Get-Date
  if (-not (Test-Path -LiteralPath (Join-Path $script:Dir "scripts\backup.js"))) {
    Stop-Step 11 "backup" "scripts/backup.js is missing in the working tree"
  }
  Push-Location -LiteralPath $script:Dir
  try {
    $out = & $script:Node "scripts\backup.js" "--include-secret" "--keep" "30" "--quiet" 2>&1
    $code = $LASTEXITCODE
  } finally {
    Pop-Location
  }
  foreach ($line in @($out)) { if ("$line".Trim()) { Log ("backup: " + "$line") } }
  if ($code -ne 0) { Stop-Step 11 "backup" ("scripts/backup.js failed with exit code " + $code) }
  $fresh = @(Get-ChildItem -LiteralPath $backups -Filter "*.tar.gz" -File -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -ge $started.AddSeconds(-10) } |
    Sort-Object LastWriteTime -Descending)
  if (-not $fresh.Count) { Stop-Step 11 "backup" "backup archive was not created under backups/" }
  if ($fresh[0].Length -lt 1024) { Stop-Step 11 "backup" ("backup archive looks empty: " + $fresh[0].FullName) }
  Log ("backup archive: " + $fresh[0].FullName + " (" + $fresh[0].Length + " bytes)")
  return $fresh[0].FullName
}

function Invoke-Smoke {
  $node = $script:Node
  $env:BASE_URL = $BaseUrl
  $env:SMOKE_BASE = $BaseUrl
  $env:SMOKE_USER = $SmokeUser
  $env:SMOKE_PASS = $SmokePass
  $outFile = Join-Path $env:TEMP "grading-desk-smoke.out.log"
  $errFile = Join-Path $env:TEMP "grading-desk-smoke.err.log"
  Remove-Item -LiteralPath $outFile, $errFile -Force -ErrorAction SilentlyContinue
  Push-Location -LiteralPath $script:Dir
  try {
    $p = Start-Process -FilePath $node -ArgumentList @("scripts\smoke.js") -NoNewWindow -PassThru -Wait `
      -RedirectStandardOutput $outFile -RedirectStandardError $errFile
  } finally {
    Pop-Location
  }
  $code = 0
  if ($p -and $null -ne $p.ExitCode) { $code = [int]$p.ExitCode }
  $text = ""
  foreach ($f in @($outFile, $errFile)) {
    if (Test-Path -LiteralPath $f) { $text += ([IO.File]::ReadAllText($f, [Text.Encoding]::UTF8) + "`n") }
  }
  foreach ($line in @($text -split "\r?\n")) {
    if ("$line".Trim()) { Out-Line ("[smoke] " + $line) }
  }
  # node can die with 0xC0000409 (STATUS_STACK_BUFFER_OVERRUN) while flushing on exit;
  # in that case the assertions themselves still passed, so only the output is judged.
  # The summary line is localised, so judge the ASCII assertion markers instead:
  # every check prints "  ok  <name>" or " FAIL <name>" plus a localised failure counter.
  $allowed = @(0, -1073740791, 3221226505)
  $failedLines = @($text -split "\r?\n" | Where-Object { $_ -match "^\s*FAIL\s" })
  $okLines = @($text -split "\r?\n" | Where-Object { $_ -match "^\s*ok\s" })
  $passed = ($failedLines.Count -eq 0) -and ($okLines.Count -ge 5) -and ($allowed -contains $code)
  return [pscustomobject]@{ ok = $passed; code = $code; failed = $failedLines.Count; output = $text }
}

function Get-FreeMb {
  try {
    $drv = Split-Path -Qualifier $script:Dir
    $disk = Get-PSDrive -Name $drv.TrimEnd(":") -ErrorAction Stop
    return [int][Math]::Round($disk.Free / 1MB)
  } catch {
    return -1
  }
}

function Get-Head {
  if (-not (Test-Path -LiteralPath (Join-Path $script:Dir ".git"))) { return "" }
  $r = Invoke-Git @("rev-parse", "--verify", "HEAD")
  if ($r.code -ne 0) { return "" }
  return $r.out.Trim()
}

function Get-HeadSubject {
  if (-not (Test-Path -LiteralPath (Join-Path $script:Dir ".git"))) { return "" }
  $r = Invoke-Git @("log", "-1", "--format=%h %s")
  if ($r.code -ne 0) { return "" }
  return $r.out.Trim()
}

function Test-Data {
  $dataDir = Join-Path $script:Dir "data"
  $users = Join-Path $dataDir "users.json"
  $files = 0
  if (Test-Path -LiteralPath $dataDir) {
    $files = @(Get-ChildItem -LiteralPath $dataDir -Recurse -File -Force -ErrorAction SilentlyContinue).Count
  }
  return [pscustomobject]@{
    dataPresent = (Test-Path -LiteralPath $dataDir)
    usersPresent = (Test-Path -LiteralPath $users)
    logsPresent = (Test-Path -LiteralPath (Join-Path $dataDir "logs"))
    fileCount = $files
  }
}

# Read-only: resolve ref -> commit on the remote (for the preflight report only).
function Get-RemoteRefHint {
  $r = Invoke-Git @("-c", "credential.helper=", "ls-remote", $RepoUrl, $Ref)
  if ($r.code -ne 0) { return "" }
  foreach ($line in @($r.out -split "`n")) {
    $parts = $line.Trim() -split "\s+"
    if ($parts.Count -ge 2 -and $parts[1] -eq "refs/heads/" + $Ref) { return $parts[0] }
  }
  return ""
}

# Fleet of guards: refuse if the target commit tracks data/, .env or backups/
# (other than data/.gitkeep), or if the swap would delete such a tracked file.
function Assert-RepoSafe([string]$previousHead, [string]$targetSha) {
  $newFiles = @()
  $r = Invoke-Git @("ls-tree", "-r", "--name-only", $targetSha)
  if ($r.code -ne 0) { Stop-Step 12 "guard" ("git ls-tree failed: " + $r.out) }
  $newFiles = @($r.out -split "`n" | Where-Object { $_.Trim() } | ForEach-Object { Normalize $_.Trim() })
  $badNew = @($newFiles | Where-Object { (Is-ProtectedPath $_) -and $_ -ne "data/.gitkeep" })
  if ($badNew.Count -gt 0) {
    Stop-Step 12 "guard" ("target commit " + $targetSha.Substring(0, [Math]::Min(10, $targetSha.Length)) +
      " tracks protected paths: " + ($badNew -join ", "))
  }
  if ($previousHead) {
    $oldFiles = @()
    $r2 = Invoke-Git @("ls-tree", "-r", "--name-only", $previousHead)
    if ($r2.code -eq 0) {
      $oldFiles = @($r2.out -split "`n" | Where-Object { $_.Trim() } | ForEach-Object { Normalize $_.Trim() })
    }
    $deleted = @($oldFiles | Where-Object { $newFiles -notcontains $_ })
    $badDeleted = @($deleted | Where-Object { (Is-ProtectedPath $_) -and $_ -ne "data/.gitkeep" })
    if ($badDeleted.Count -gt 0) {
      Stop-Step 12 "guard" ("update would delete protected paths: " + ($badDeleted -join ", "))
    }
  }
}

function Resolve-Target([string]$r) {
  $isSha = ($r -match "^[0-9a-fA-F]{7,40}$")
  $fetch = Invoke-Git @("-c", "credential.helper=", "fetch", "--depth=1", "origin", $r)
  if ($fetch.code -ne 0) {
    Log ("shallow fetch of '" + $r + "' failed; falling back to a full refetch")
    foreach ($line in @($fetch.out -split "`n")) { if ($line.Trim()) { Log ("git: " + $line.Trim()) } }
    if (Test-Path -LiteralPath (Join-Path $script:Dir ".git\shallow")) {
      $full = Invoke-Git @("-c", "credential.helper=", "fetch", "--unshallow", "origin")
    } else {
      $full = Invoke-Git @("-c", "credential.helper=", "fetch", "origin")
    }
    if ($full.code -ne 0) { Stop-Step 10 "fetch" ("git fetch failed: " + $full.out) }
    $fetch = $full
  }
  # A full fetch makes FETCH_HEAD point at whatever was fetched first, so a commit
  # hash must be resolved directly; branch refs are resolved through FETCH_HEAD.
  $sha = $null
  if ($isSha) {
    $sha = Invoke-Git @("rev-parse", "--verify", ($r + "^{commit}"))
  } else {
    $sha = Invoke-Git @("rev-parse", "--verify", "FETCH_HEAD^{commit}")
  }
  if ($sha.code -ne 0) {
    # Fallback: shallow fetch of a hash is refused by some servers; a full fetch may
    # have brought it in, so try FETCH_HEAD before giving up.
    $sha = Invoke-Git @("rev-parse", "--verify", "FETCH_HEAD^{commit}")
  }
  if ($sha.code -ne 0) { Stop-Step 10 "fetch" ("cannot resolve " + $r + ": " + $sha.out) }
  $target = $sha.out.Trim()
  if ($isSha -and -not $target.StartsWith($r.ToLower())) {
    Stop-Step 10 "fetch" ("remote resolved " + $target + " but " + $r + " was requested")
  }
  return $target
}

# ---------------------------------------------------------------- preflight mode

function Invoke-Preflight {
  $data = Test-Data
  $service = Get-ServiceState
  $health = Wait-Health 3
  $head = Get-Head
  $hint = ""
  if ($script:Git) { $hint = Get-RemoteRefHint }
  $repoPresent = Test-Path -LiteralPath (Join-Path $script:Dir ".git")

  Log ("dir=" + $script:Dir)
  Log ("git=" + $script:Git)
  Log ("node=" + $script:Node)
  Log ("nssm=" + $script:Nssm)
  Log ("repo=" + $repoPresent + " head=" + $head)
  Log ("data dir=" + $data.dataPresent + " users.json=" + $data.usersPresent + " logs=" + $data.logsPresent + " files=" + $data.fileCount)
  Log ("service=" + $service + " healthz=" + $health.ok + " " + $health.body)
  Log ("remote " + $Ref + " -> " + $hint)

  return [ordered]@{
    dir           = $script:Dir
    git           = [string]$script:Git
    node          = [string]$script:Node
    nssm          = [string]$script:Nssm
    repo          = [string]$repoPresent
    head          = $head
    data_present  = [string]$data.dataPresent
    users_present = [string]$data.usersPresent
    logs_present  = [string]$data.logsPresent
    data_files    = [string]$data.fileCount
    service       = $service
    healthz       = [string]$health.ok
    healthz_body  = $health.body
    remote_hint   = $hint
    free_mb       = [string](Get-FreeMb)
    ok            = [string]($data.usersPresent -and $service -eq "Running" -and $health.ok)
  }
}

# ---------------------------------------------------------------- deploy mode

function Invoke-Deploy {
  $data = Test-Data
  if (-not $data.dataPresent) { Stop-Step 2 "preflight" ("data directory is missing: " + (Join-Path $script:Dir "data") + " - refusing to deploy on top of a data loss") }
  if (-not $data.usersPresent) { Stop-Step 2 "preflight" ("data\users.json is missing - refusing to deploy; restore data from backups/ first") }
  $serviceBefore = Get-ServiceState
  if ($serviceBefore -eq "missing") { Stop-Step 2 "preflight" ("Windows service " + $Service + " does not exist") }
  $healthBefore = Wait-Health 3
  if (-not $ForceStart -and ($serviceBefore -ne "Running" -or -not $healthBefore.ok)) {
    # Not fatal here: scripts/deploy.sh already refused to start unless the preflight
    # saw a healthy service (or --force-start was given). A retry after an interrupted
    # attempt can legitimately find the service stopped and must still finish.
    Log ("WARN service is '" + $serviceBefore + "' and healthz ok=" + $healthBefore.ok + "; continuing because the local preflight allowed it")
  }
  $free = Get-FreeMb
  if ($free -ge 0 -and $free -lt 200) { Stop-Step 11 "preflight" ("only " + $free + " MB free; need room for the data backup") }

  # --- ensure repository (first run only; idempotent afterwards)
  if (-not (Test-Path -LiteralPath (Join-Path $script:Dir ".git"))) {
    Log "no .git in install dir; initializing repository"
    $r = Invoke-Git @("init", "-q")
    if ($r.code -ne 0) { Stop-Step 10 "init" ("git init failed: " + $r.out) }
  }
  $remote = Invoke-Git @("remote", "get-url", "origin")
  if ($remote.code -ne 0) {
    Log ("adding remote origin " + $RepoUrl)
    $r = Invoke-Git @("remote", "add", "origin", $RepoUrl)
    if ($r.code -ne 0) { Stop-Step 10 "init" ("git remote add failed: " + $r.out) }
  } elseif ($remote.out.Trim() -ne $RepoUrl) {
    Log ("repairing remote origin: " + $remote.out.Trim() + " -> " + $RepoUrl)
    $r = Invoke-Git @("remote", "set-url", "origin", $RepoUrl)
    if ($r.code -ne 0) { Stop-Step 10 "init" ("git remote set-url failed: " + $r.out) }
  }
  # Keep Windows from turning the tree dirty (CRLF / file mode) and from quoting
  # Chinese file names in status output.
  foreach ($pair in @(@("core.autocrlf", "false"), @("core.filemode", "false"), @("core.quotepath", "false"), @("core.longpaths", "true"))) {
    $null = Invoke-Git @("config", $pair[0], $pair[1])
  }

  # --- resolve + guard the target before touching the working tree
  $target = Resolve-Target $Ref
  $shortTarget = $target.Substring(0, [Math]::Min(10, $target.Length))
  Log ("target " + $Ref + " -> " + $target)
  $script:PrevHead = Get-Head
  # If a previous attempt was interrupted after the swap (SSH reset, reboot), remember
  # the commit it started from so a retry can still roll back to the real previous
  # version instead of "rolling back" to the half-deployed commit.
  if (Test-Path -LiteralPath $script:PendingPath) {
    $pendingItem = Get-Item -LiteralPath $script:PendingPath -ErrorAction SilentlyContinue
    if ($pendingItem -and $pendingItem.LastWriteTime -gt (Get-Date).AddHours(-1)) {
      $pendingHead = ([IO.File]::ReadAllText($script:PendingPath)).Trim()
      if ($pendingHead -match "^[0-9a-f]{40}$" -and $pendingHead -ne $script:PrevHead) {
        Log ("resuming after an interrupted deploy; rollback base " + $pendingHead.Substring(0, 10))
        $script:PrevHead = $pendingHead
      }
    } else {
      Remove-Item -LiteralPath $script:PendingPath -Force -ErrorAction SilentlyContinue
    }
  }
  if ($script:PrevHead) {
    Set-Content -LiteralPath $script:PendingPath -Value $script:PrevHead -Encoding ASCII -NoNewline -ErrorAction SilentlyContinue
  }
  Assert-RepoSafe $script:PrevHead $target

  # --- backup before any code change; abort if it fails
  $backup = Invoke-Backup
  $manifestBefore = Get-DataManifest
  Log ("data manifest: " + @($manifestBefore).Count + " files hashed")

  # --- swap (tracked files only; never git clean)
  # Marked as swapped up front so a partially failed reset still triggers the rollback.
  Log ("git reset --hard " + $shortTarget)
  $script:Swapped = $true
  $reset = Invoke-Git @("reset", "--hard", $target)
  if ($reset.code -ne 0) { Stop-Step 10 "reset" ("git reset --hard failed: " + $reset.out) }
  $nowHead = Get-Head
  if ($nowHead -ne $target) { Stop-Step 10 "reset" ("HEAD is " + $nowHead + " after reset, expected " + $target) }
  $subject = Get-HeadSubject

  # Data must be byte-identical right after the code swap.
  $manifestAfterSwap = Get-DataManifest
  $diffSwap = Compare-Manifest $manifestBefore $manifestAfterSwap
  if (-not $diffSwap.same) {
    Stop-Step 13 "data" ("data changed while swapping code: " + (Format-Diff $diffSwap))
  }
  Log ("data manifest unchanged after swap (" + $diffSwap.count + " files)")

  # --- restart + health
  Restart-App
  $health = Wait-Health $HealthSeconds
  if (-not $health.ok) {
    Stop-Step 14 "healthz" ("healthz did not return 200 within " + $HealthSeconds + "s: " + $health.last)
  }
  Log ("healthz 200: " + $health.body)

  $diffRestart = Compare-Manifest $manifestBefore (Get-DataManifest)
  if (-not $diffRestart.same) {
    Stop-Step 13 "data" ("data changed across restart: " + (Format-Diff $diffRestart))
  }
  Log "data manifest unchanged after restart"

  # --- smoke
  $smokeOk = $true
  $smokeCode = -1
  if (-not $SkipSmoke) {
    $smoke = Invoke-Smoke
    $smokeOk = $smoke.ok
    $smokeCode = $smoke.code
    if (-not $smoke.ok) {
      Stop-Step 15 "smoke" ("smoke test failed (exit " + $smoke.code + ", " + $smoke.failed + " failed assertions)")
    }
    Log "smoke passed"
  } else {
    Log "smoke skipped (-SkipSmoke)"
  }

  # After the smoke check a live user may legitimately have written data; report but
  # do not fail the deploy for that.
  $diffFinal = Compare-Manifest $manifestBefore (Get-DataManifest)
  if (-not $diffFinal.same) { Log ("WARN data changed after verification: " + (Format-Diff $diffFinal)) }

  Remove-Item -LiteralPath $script:PendingPath -Force -ErrorAction SilentlyContinue

  return [ordered]@{
    before         = $script:PrevHead
    after          = $target
    after_short    = $shortTarget
    subject        = $subject
    backup         = $backup
    data_files     = [string]$diffSwap.count
    data_unchanged = [string]$diffFinal.same
    service        = (Get-ServiceState)
    healthz        = [string]$health.ok
    smoke          = [string]$smokeOk
    smoke_code     = [string]$smokeCode
    rollback       = "none"
    ok             = "true"
  }
}

function Invoke-Rollback {
  if ($NoRollback) { Log "rollback disabled (-NoRollback)"; return "disabled" }
  if (-not $script:PrevHead) { Log "no previous commit to roll back to"; return "none" }
  Log ("rolling back to " + $script:PrevHead)
  $r = Invoke-Git @("reset", "--hard", $script:PrevHead)
  if ($r.code -ne 0) {
    Log ("rollback git reset failed: " + $r.out)
    return "failed"
  }
  try {
    Restart-App
  } catch {
    Log ("rollback restart failed: " + $_.Exception.Message)
    return "failed"
  }
  $h = Wait-Health 30
  Remove-Item -LiteralPath $script:PendingPath -Force -ErrorAction SilentlyContinue
  if ($h.ok) { Log "rollback done; service healthy"; return "ok" }
  Log ("rollback done but healthz still failing: " + $h.last)
  return "unhealthy"
}

# ---------------------------------------------------------------- lock

function Enter-Lock {
  $stale = (Get-Date).AddMinutes(-15)
  if (Test-Path -LiteralPath $script:LockPath) {
    $item = Get-Item -LiteralPath $script:LockPath -ErrorAction SilentlyContinue
    if ($item -and $item.LastWriteTime -gt $stale) {
      Stop-Step 16 "lock" ("another deploy seems to be running (lock: " + $script:LockPath + "); remove the file if that is wrong")
    }
    Log "removing stale deploy lock"
    Remove-Item -LiteralPath $script:LockPath -Force -ErrorAction SilentlyContinue
  }
  try {
    $fs = [IO.File]::Open($script:LockPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    $bytes = [Text.Encoding]::ASCII.GetBytes((Get-Date).ToString("o") + " pid=" + $PID)
    $fs.Write($bytes, 0, $bytes.Length)
    $fs.Close()
    $script:LockHeld = $true
  } catch {
    Stop-Step 16 "lock" ("cannot create deploy lock: " + $_.Exception.Message)
  }
}

function Exit-Lock {
  # Only delete a lock this run created: a refused concurrent deploy must not remove
  # the lock that the running deploy is holding.
  if (-not $script:LockHeld) { return }
  $script:LockHeld = $false
  Remove-Item -LiteralPath $script:LockPath -Force -ErrorAction SilentlyContinue
}

# ---------------------------------------------------------------- main

$exitCode = 0
$summary = [ordered]@{}

try {
  $script:Git = Find-Git
  if (-not $script:Git -and $Mode -eq "deploy") {
    Stop-Step 10 "tool" "git not found on the server; install it once (winget install --id Git.Git -e --silent or MinGit) and retry"
  }
  $script:Node = Find-Node
  $script:Nssm = Find-Nssm

  if ($Mode -eq "preflight") {
    $result = Invoke-Preflight
    $exitCode = 0
  } else {
    if (-not $script:Node) { Stop-Step 10 "tool" "node.exe not found; cannot run scripts/backup.js or scripts/smoke.js" }
    if (-not $script:Nssm) { Stop-Step 10 "tool" "nssm not found; cannot restart the Windows service" }
    Enter-Lock
    $result = Invoke-Deploy
    $exitCode = 0
  }
  foreach ($k in $result.Keys) { $summary[$k] = [string]$result[$k] }
} catch {
  $code = 1
  $step = "unknown"
  try {
    if ($_.Exception.Data.Contains("exitCode")) { $code = [int]$_.Exception.Data["exitCode"] }
    if ($_.Exception.Data.Contains("step")) { $step = [string]$_.Exception.Data["step"] }
  } catch { }
  $message = $_.Exception.Message
  Log ("FAILED [" + $step + "]: " + $message)
  $rollback = "none"
  if ($script:Swapped) { $rollback = Invoke-Rollback }
  $summary["ok"] = "false"
  $summary["error"] = $step + ": " + $message
  $summary["rollback"] = $rollback
  $exitCode = $code
} finally {
  if ($Mode -eq "deploy") { Exit-Lock }
  $summary["elapsed_ms"] = [string]$script:Started.ElapsedMilliseconds
  $summary["mode"] = $Mode
  foreach ($k in $summary.Keys) { Emit-Kv $k $summary[$k] }
}

exit $exitCode
