#!/usr/bin/env bash
# Workers 前门的测试：不需要 wrangler，不需要装依赖
set -euo pipefail
cd "$(dirname "$0")/.."
NO_PROXY="127.0.0.1,localhost${NO_PROXY:+,$NO_PROXY}" no_proxy="127.0.0.1,localhost" \
  node --experimental-strip-types --disable-warning=ExperimentalWarning test/edge.test.mjs
