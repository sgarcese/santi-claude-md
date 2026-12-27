#!/bin/sh
# The one gate. CI and people run the same command.
cd "$(dirname "$0")/.." || exit 1
fail=0
python3 scripts/run_tests.py & py=$!
node --test tests/*.test.mjs & js=$!
wait $py || fail=1
wait $js || fail=1
[ $fail = 0 ] && echo "GATE PASS" || echo "GATE FAIL"
exit $fail
