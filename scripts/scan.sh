#!/usr/bin/env bash
# Pre-release scan: secrets, email addresses and (optionally) a private list of names that must not appear.
#   npm run scan                                  generic checks over the working tree
#   SCAN_NAMES_FILE=/path/names.txt npm run scan  also every name in that file (one per line, kept outside the repo)
# Exits 1 on any hit. Scans tracked and untracked files, skipping node_modules, dist and .git.
set -uo pipefail
cd "$(dirname "$0")/.."
files() { git ls-files -co --exclude-standard 2>/dev/null || find . -type f -not -path './node_modules/*' -not -path './dist/*' -not -path './.git/*'; }
hits=0
check() { # label, extended regex, [grep flags]
  local out
  out=$(files | grep -v -e '^node_modules/' -e '^dist/' -e 'package-lock.json$' -e '^scripts/scan.sh$' | xargs -d '\n' grep -nIE ${3:-} -- "$2" 2>/dev/null)
  if [ -n "$out" ]; then echo "== $1"; echo "$out" | head -20; hits=1; fi
}
check "private key"        '-----BEGIN [A-Z ]*PRIVATE KEY-----'
check "AWS access key"     '(AKIA|ASIA)[0-9A-Z]{16}'
check "GitHub token"       'gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}'
check "npm token"          'npm_[A-Za-z0-9]{30,}'
check "Anthropic/OpenAI key" '(^|[^A-Za-z0-9-])sk-(ant-)?[A-Za-z0-9_-]{20,}'
check "Slack token"        'xox[abprs]-[A-Za-z0-9-]{10,}'
check "Google API key"     'AIza[0-9A-Za-z_-]{35}'
check "Vercel/generic token assignment" '(token|secret|password|passwd|api[_-]?key)["'"'"' ]*[:=] *["'"'"'][^"'"'"' ]{12,}' -i
check "connection string"  '(postgres|postgresql|mysql|mongodb(\+srv)?)://[^ "]+:[^ "]+@'
check "email address"      '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'
if [ -n "${SCAN_NAMES_FILE:-}" ]; then
  while IFS= read -r name; do
    [ -z "$name" ] && continue
    check "private name: $name" "\\b${name}\\b" -i
  done < "$SCAN_NAMES_FILE"
fi
if [ $hits -eq 0 ]; then echo "scan: clean"; else echo "scan: hits above"; exit 1; fi
