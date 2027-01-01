#!/bin/bash
# Deploy Worker autoscript-license. Pakai wrangler.private.toml bila ada
# (berisi route panel admin, tidak di-commit), selain itu wrangler.toml.
set -euo pipefail
cd "$(dirname "$0")/.."

cfg="${WRANGLER_CONFIG:-}"
if [[ -z "$cfg" ]]; then
  if [[ -f wrangler.private.toml ]]; then
    cfg="wrangler.private.toml"
  else
    cfg="wrangler.toml"
  fi
fi

exec npx wrangler deploy -c "$cfg"
