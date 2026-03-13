$ErrorActionPreference = 'Stop'

$RepoUrl = if ($env:DUMPGPT_REPO_URL) { $env:DUMPGPT_REPO_URL } else { 'https://github.com/narayan-prem/DumpGPT-desktop.git' }
$InstallDir = if ($env:DUMPGPT_HOME) { $env:DUMPGPT_HOME } else { Join-Path $env:LOCALAPPDATA 'dumpgpt-desktop' }
$RequiredNodeMajor = if ($env:DUMPGPT_REQUIRED_NODE_MAJOR) { [int]$env:DUMPGPT_REQUIRED_NODE_MAJOR } else { 18 }

function Write-Log {
  param([string]$Message)
  Write-Host "==> $Message"
}

function Fail {
  param([string]$Message)
  Write-Error $Message
  exit 1
}

function Test-Command {
  param([string]$Name)
  return $null -ne (Get-Command $Name -ErrorAction SilentlyContinue)
}

function Get-NodeMajorVersion {
  return [int](node -p "process.versions.node.split('.')[0]")
}

function Test-UsableNode {
  if (-not (Test-Command 'node')) {
    return $false
  }

  try {
    return (Get-NodeMajorVersion) -ge $RequiredNodeMajor
  } catch {
    return $false
  }
}

function Install-NodeWithWinget {
  if (-not (Test-Command 'winget')) {
    Fail 'Node.js is missing and winget is not available. Install Node.js 18+ manually, then rerun this script.'
  }

  Write-Log 'Installing Node.js LTS with winget'
  winget install --id OpenJS.NodeJS.LTS --exact --accept-package-agreements --accept-source-agreements
  $env:PATH = [System.Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path', 'User')
}

function Ensure-Node {
  if (Test-UsableNode) {
    Write-Log "Using Node.js $(node -v)"
    return
  }

  Install-NodeWithWinget

  if (-not (Test-UsableNode)) {
    Fail "Node.js $RequiredNodeMajor+ is required but could not be installed automatically."
  }

  Write-Log "Using Node.js $(node -v)"
}

function Install-GitWithWinget {
  if (-not (Test-Command 'winget')) {
    Fail 'git is required and winget is not available. Install git manually, then rerun this script.'
  }

  Write-Log 'Installing Git with winget'
  winget install --id Git.Git --exact --accept-package-agreements --accept-source-agreements
  $env:PATH = [System.Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path', 'User')
}

function Ensure-Git {
  if (Test-Command 'git') {
    return
  }

  Install-GitWithWinget

  if (-not (Test-Command 'git')) {
    Fail 'git is required but could not be installed automatically.'
  }
}

function Sync-Repo {
  Ensure-Git

  if (Test-Path (Join-Path $InstallDir '.git')) {
    Write-Log "Updating existing checkout in $InstallDir"
    git -C $InstallDir fetch --depth=1 origin main
    git -C $InstallDir checkout main
    git -C $InstallDir reset --hard origin/main
  } else {
    Write-Log "Cloning DumpGPT into $InstallDir"
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $InstallDir) | Out-Null
    git clone --depth=1 $RepoUrl $InstallDir
  }
}

function Install-And-Run {
  Write-Log 'Installing npm dependencies'
  npm install --prefix $InstallDir

  Write-Log 'Building DumpGPT'
  npm run build --prefix $InstallDir

  Write-Log 'Launching DumpGPT'
  npm start --prefix $InstallDir
}

Ensure-Node
Sync-Repo
Install-And-Run
