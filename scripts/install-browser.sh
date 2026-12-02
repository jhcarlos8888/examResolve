#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
if (( NODE_MAJOR < 20 )); then
  echo "Node.js 20+ es requerido. Actual: $(node -v 2>/dev/null || echo 'no instalado')" >&2
  exit 1
fi

echo "Verificando Playwright MCP 0.0.83 (devDependency fijada)..."
if [[ ! -x node_modules/.bin/playwright-mcp ]]; then
  npm install --no-audit --no-fund
fi
node_modules/.bin/playwright-mcp --help >/dev/null

echo "OK. Playwright MCP 0.0.83 instalado localmente con integridad en package-lock.json."
