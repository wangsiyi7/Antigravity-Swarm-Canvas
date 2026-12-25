#!/usr/bin/env bash
# One-line installer for Antigravity Swarm Canvas (macOS / Linux)
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/wangsiyi7/Antigravity-Swarm-Canvas/main/scripts/install.sh | bash

set -euo pipefail

REPO_URL="https://github.com/wangsiyi7/Antigravity-Swarm-Canvas.git"
SRC_DIR="${HOME}/.antigravity-swarm-canvas-src"
PLUGIN_DIR="${HOME}/.gemini/config/plugins/antigravity-swarm-canvas"

echo "=== Antigravity Swarm Canvas Installer (macOS/Linux) ==="

command -v node >/dev/null 2>&1 || { echo "Error: Node.js >= 22 is required."; exit 1; }
command -v git >/dev/null 2>&1 || { echo "Error: Git is required."; exit 1; }

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "${NODE_MAJOR}" -lt 22 ]; then
  echo "Error: Node.js >= 22 is required (found $(node -v))."
  exit 1
fi

if [ -d "${SRC_DIR}/.git" ]; then
  echo "Updating source at ${SRC_DIR} ..."
  git -C "${SRC_DIR}" pull --ff-only
else
  echo "Cloning ${REPO_URL} -> ${SRC_DIR} ..."
  git clone --depth 1 "${REPO_URL}" "${SRC_DIR}"
fi

cd "${SRC_DIR}"
echo "Installing dependencies..."
npm install --no-audit --no-fund
echo "Building single-file MCP App bundle (dist/app.html)..."
npm run build
echo "Deploying plugin -> ${PLUGIN_DIR} ..."
node scripts/deploy-plugin.mjs

if [ -n "${ANTIGRAVITY_LS_ADDRESS:-}" ] && [ -n "${ANTIGRAVITY_CSRF_TOKEN:-}" ]; then
  LS_URL="${ANTIGRAVITY_LS_ADDRESS}"
  case "${LS_URL}" in
    http://*|https://*) ;;
    *) LS_URL="http://${LS_URL}" ;;
  esac
  LS_URL="${LS_URL//localhost:/127.0.0.1:}"
  curl -sf -H "Content-Type: application/json" \
    -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
    -d '{"serverName":"antigravity-swarm-canvas_canvas"}' \
    "${LS_URL%/}/exa.language_server_pb.LanguageServerService/RefreshMcpServers" >/dev/null \
    && echo "Hot-refreshed antigravity-swarm-canvas_canvas MCP server." \
    || echo "Note: restart Antigravity or refresh MCP Servers in settings."
fi

echo ""
echo "Installation complete!"
echo "Plugin location: ${PLUGIN_DIR}"
echo "Optional DIY config: copy canvas.config.example.json -> canvas.config.json inside the plugin directory."
