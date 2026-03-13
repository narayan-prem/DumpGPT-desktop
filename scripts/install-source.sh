#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${DUMPGPT_REPO_URL:-https://github.com/narayan-prem/DumpGPT-desktop.git}"
INSTALL_DIR="${DUMPGPT_HOME:-$HOME/.local/share/dumpgpt-desktop}"
REQUIRED_NODE_MAJOR="${DUMPGPT_REQUIRED_NODE_MAJOR:-18}"

log() {
  printf '==> %s\n' "$*"
}

fail() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

have_cmd() {
  command -v "$1" >/dev/null 2>&1
}

node_major_version() {
  node -p "process.versions.node.split('.')[0]"
}

node_is_usable() {
  if ! have_cmd node; then
    return 1
  fi

  local major
  major="$(node_major_version)" || return 1
  [ "$major" -ge "$REQUIRED_NODE_MAJOR" ]
}

install_node_with_brew() {
  log "Installing Node.js with Homebrew"
  brew install node
}

install_node_with_nvm() {
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"

  if [ ! -s "$NVM_DIR/nvm.sh" ]; then
    log "Installing nvm"
    curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
  fi

  # shellcheck source=/dev/null
  . "$NVM_DIR/nvm.sh"

  log "Installing latest LTS Node.js with nvm"
  nvm install --lts
  nvm alias default 'lts/*' >/dev/null
  nvm use --lts >/dev/null
}

ensure_node() {
  if node_is_usable; then
    log "Using Node.js $(node -v)"
    return
  fi

  if have_cmd brew; then
    install_node_with_brew
  else
    install_node_with_nvm
  fi

  node_is_usable || fail "Node.js >= ${REQUIRED_NODE_MAJOR} is required but could not be installed automatically."
  log "Using Node.js $(node -v)"
}

sync_repo() {
  have_cmd git || fail "git is required to install DumpGPT from source."

  if [ -d "$INSTALL_DIR/.git" ]; then
    log "Updating existing checkout in $INSTALL_DIR"
    git -C "$INSTALL_DIR" fetch --depth=1 origin main
    git -C "$INSTALL_DIR" checkout main
    git -C "$INSTALL_DIR" reset --hard origin/main
  else
    log "Cloning DumpGPT into $INSTALL_DIR"
    mkdir -p "$(dirname "$INSTALL_DIR")"
    git clone --depth=1 "$REPO_URL" "$INSTALL_DIR"
  fi
}

install_and_run() {
  log "Installing npm dependencies"
  npm install --prefix "$INSTALL_DIR"

  log "Building DumpGPT"
  npm run build --prefix "$INSTALL_DIR"

  log "Launching DumpGPT"
  npm start --prefix "$INSTALL_DIR"
}

main() {
  ensure_node
  sync_repo
  install_and_run
}

main "$@"
