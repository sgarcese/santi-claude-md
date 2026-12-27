#!/bin/sh
# The one gate. CI and people run the same command.
set -e
cd "$(dirname "$0")/.."
python3 -m unittest discover -s tests -p 'test_*.py'
if ls tests/*.test.mjs >/dev/null 2>&1; then node --test tests/*.test.mjs; fi
