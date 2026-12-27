#!/bin/sh
# The one gate. CI and people run the same command. The suites don't share state, so they run together.
cd "$(dirname "$0")/.." || exit 1
fail=0; pids=""
for t in tests.test_guard tests.test_symphony.Validate tests.test_symphony.Check tests.test_symphony.Combined \
         tests.test_symphony.Ci tests.test_symphony.Status tests.test_symphony.Args; do
  PYTHONPATH=tests python3 -m unittest "$t" & pids="$pids $!"
done
node --test tests/*.test.mjs & pids="$pids $!"
for p in $pids; do wait "$p" || fail=1; done
[ $fail = 0 ] && echo "GATE PASS" || echo "GATE FAIL"
exit $fail
