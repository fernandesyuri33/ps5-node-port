#!/usr/bin/env bash
# run.sh [-t seconds] <arguments for node ...>
#
# Runs the Node binary stored on the console once, with these arguments,
# and checks that the console answers before and after. Example:
#
#   run.sh /data/ps5-node/js/tour.js
#   run.sh -t 120 -p 'process.versions.openssl'
#
# The binary and the scripts have to be on the console already:
#
#   ps5ctl.py upload out/Release/node /data/ps5-node/node
#   ps5ctl.py upload tests/node/tour.js /data/ps5-node/js/tour.js
#
# Needs a ps5-worker checkout and its daemon (0.8.0 or later) running on
# the console:
#   PS5_WORKER   path to the ps5-worker checkout
#   PS5_HOST     address of the console
#   NODE_REMOTE  where the Node binary is on the console
#                (default /data/ps5-node/node)
set -u
: "${PS5_WORKER:?}" "${PS5_HOST:?}"
NODE_REMOTE="${NODE_REMOTE:-/data/ps5-node/node}"
T=60
if [ "${1:-}" = "-t" ]; then T="$2"; shift 2; fi
CTL="$PS5_WORKER/daemon/ps5ctl.py"

timeout 20 python3 "$CTL" status > /dev/null || { echo "console does not answer"; exit 1; }
timeout $(( T + 90 )) python3 "$CTL" run "$NODE_REMOTE" --timeout "$T" -- "$@"
echo "rc $?"
timeout 20 python3 "$CTL" status > /dev/null && echo "console answers after the run"
