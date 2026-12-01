#!/usr/bin/env bash
# Unit tests of the browser JavaScript that has no DOM dependency: the
# firmware flasher (web/static/flasher.js) against a simulated STM32 DFU
# bootloader (scripts/flasher/dfuse-sim.js), and the French catalog against
# the sources (scripts/i18n/). Needs node 18+, nothing else.
set -euo pipefail
cd "$(dirname "$0")/.."
node --check web/static/flasher.js
node --check web/static/app.js
node --check web/browser/host.js
node --check web/static/i18n.js
node --check web/static/i18n-fr.js
node --test scripts/flasher/*.test.js scripts/i18n/*.test.js
