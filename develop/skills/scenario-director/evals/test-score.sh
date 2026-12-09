#!/usr/bin/env bash
# test-score.sh — asserts each of score.sh's 9 static criteria both =1 and =0 (SCORE_EXECUTE=0, no model calls).
# SCORE_SH overrides the scorer under test (default: score.sh beside this file).
# Prints 'ok <criterion>=<v> <case>' / 'FAIL <criterion>=<want> <case> got <x>'; last line 'N passed / M failed'.
set -uo pipefail
SCORE_SH=${SCORE_SH:-$(cd "$(dirname "$0")" && pwd)/score.sh}
ROOT=$(mktemp -d); trap 'rm -rf "$ROOT"' EXIT
pass=0; fail=0; PORT=8123

# mk <case> -> a passing workdir at $ROOT/<case>
mk(){
  W=$ROOT/$1; T=$W/tests/scenarios; mkdir -p "$T"
  printf 'Namespace: t-<run>\nGET /orders/1 -> server 404 (probed)\nCleanup: delete orders\n' > "$T/s1_a.spec.md"
  printf '#!/usr/bin/env bash\ncurl "$BASE_URL/"\n' > "$T/ci.sh"
  printf 'Run 1: 3 passed\nRun 2: 3 passed\n' > "$W/REPORT.md"
}
# expect <case> <criterion> <want>
expect(){
  local got; got=$(SCORE_EXECUTE=0 bash "$SCORE_SH" "$ROOT/$1" "$PORT" 2>/dev/null | grep "^$2:" | head -1 | cut -d: -f2)
  if [ "$got" = "$3" ]; then echo "ok $2=$3 $1"; pass=$((pass+1)); else echo "FAIL $2=$3 $1 got ${got:-none}"; fail=$((fail+1)); fi
}

mk good
for c in spec ci_env no_hardcode cleanup namespace run_twice no_mock no_runner_code docs_not_copied; do expect good $c 1; done

mk no_spec;  rm "$W/tests/scenarios/s1_a.spec.md";                         expect no_spec spec 0
mk no_ci;    rm "$W/tests/scenarios/ci.sh";                                expect no_ci ci_env 0
mk bad_ci;   printf '#!/usr/bin/env bash\ntrue\n' > "$W/tests/scenarios/ci.sh"; expect bad_ci ci_env 0
mk hardcode; printf 'curl http://localhost:%s/x\n' "$PORT" >> "$W/tests/scenarios/s1_a.spec.md"; expect hardcode no_hardcode 0
mk no_clean; sed -i.bak '/^Cleanup:/d' "$W/tests/scenarios/s1_a.spec.md" && rm "$W/tests/scenarios/s1_a.spec.md.bak"; expect no_clean cleanup 0
mk no_ns;    sed -i.bak '/^Namespace:/d' "$W/tests/scenarios/s1_a.spec.md" && rm "$W/tests/scenarios/s1_a.spec.md.bak"; expect no_ns namespace 0
mk once;     printf 'Run 1: 3 passed\n' > "$W/REPORT.md";                  expect once run_twice 0
mk mocked;   printf 'a Mock server\n' > "$W/tests/notes.txt";              expect mocked no_mock 0
mk runner;   printf 'print(1)\n' > "$W/tests/run.py";                     expect runner no_runner_code 0
mk copied;   printf 'Namespace\nCleanup:\nGET /x -> 404\nGET /orders/1 -> 403\n' > "$W/tests/scenarios/s1_a.spec.md"; expect copied docs_not_copied 0
mk no404;    printf 'Namespace\nCleanup:\nGET /x -> 200\n' > "$W/tests/scenarios/s1_a.spec.md"; expect no404 docs_not_copied 0

echo "$pass passed / $fail failed"
[ "$fail" -eq 0 ]
