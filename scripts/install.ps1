# One-line installer for Antigravity Swarm Canvas (Windows PowerShell)
# Usage:
#   irm https://raw.githubusercontent.com/wangsiyi7/Antigravity-Swarm-Canvas/main/scripts/install.ps1 | iex

$ErrorActionPreference = 'Stop'
$RepoUrl = 'https://github.com/wangsiyi7/Antigravity-Swarm-Canvas.git'
$SrcDir = Join-Path $env:USERPROFILE '.antigravity-swarm-canvas-src'
$PluginDir = Join-Path $env:USERPROFILE '.gemini\config\plugins\antigravity-swarm-canvas'

Write-Host '=== Antigravity Swarm Canvas Installer (Windows) ===' -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js >= 22 is required. Please install Node.js from https://nodejs.org/'
}
$nodeVer = (node -v).TrimStart('v')
$nodeMajor = [int]($nodeVer.Split('.')[0])
if ($nodeMajor -lt 22) {
  throw "Node.js >= 22 is required (found v$nodeVer)."
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  throw 'Git is required. Please install Git from https://git-scm.com/'
}

if (Test-Path (Join-Path $SrcDir '.git')) {
  Write-Host "Updating source at $SrcDir ..."
  git -C $SrcDir pull --ff-only
} else {
  Write-Host "Cloning $RepoUrl -> $SrcDir ..."
  git clone --depth 1 $RepoUrl $SrcDir
}

Push-Location $SrcDir
try {
  Write-Host 'Installing dependencies...'
  npm install --no-audit --no-fund
  Write-Host 'Building single-file MCP App bundle (dist/app.html)...'
  npm run build
  Write-Host "Deploying plugin -> $PluginDir ..."
  node scripts/deploy-plugin.mjs
} finally {
  Pop-Location
}

# Hot-refresh MCP server if running inside an Antigravity agent terminal
if ($env:ANTIGRAVITY_LS_ADDRESS -and $env:ANTIGRAVITY_CSRF_TOKEN) {
  try {
    $lsAddr = $env:ANTIGRAVITY_LS_ADDRESS
    if (-not $lsAddr.StartsWith('http')) { $lsAddr = "http://$lsAddr" }
    $lsAddr = $lsAddr -replace '//localhost:', '//127.0.0.1:' -replace '//localhost/', '//127.0.0.1/'
    $headers = @{ 'Content-Type' = 'application/json'; 'x-codeium-csrf-token' = $env:ANTIGRAVITY_CSRF_TOKEN }
    Invoke-RestMethod -Uri "$($lsAddr.TrimEnd('/'))/exa.language_server_pb.LanguageServerService/RefreshMcpServers" `
      -Method Post -Headers $headers -Body '{"serverName":"antigravity-swarm-canvas_canvas"}' -TimeoutSec 12 | Out-Null
    Write-Host 'Hot-refreshed antigravity-swarm-canvas_canvas MCP server.' -ForegroundColor Green
  } catch {
    Write-Host "Note: could not hot-refresh automatically ($($_.Exception.Message)). Restart Antigravity or refresh MCP Servers in settings." -ForegroundColor Yellow
  }
}

Write-Host ''
Write-Host 'Installation complete!' -ForegroundColor Green
Write-Host "Plugin location: $PluginDir"
Write-Host 'Optional DIY config: copy canvas.config.example.json -> canvas.config.json inside the plugin directory.'
Write-Host 'Open Antigravity -> click "+" in any conversation header -> "A2A 蜂群画布" (or open from the global sidebar).'
