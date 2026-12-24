#!/usr/bin/env bash
# run.sh <args file> [timeout seconds]
#
# Sends <args file> to the console as the launcher's argument file, checks
# that the console answers, runs the Node ELF once, and checks again.
# Scripts the argument file names have to be on the console already
# (`ps5ctl.py upload <local> <remote>`).
#
# Needs a ps5-worker checkout and its daemon running on the console:
#   PS5_WORKER  path to the ps5-worker checkout
#   PS5_HOST    address of the console
#   NODE_ELF    the Node binary built for the console
set -u
: "${PS5_WORKER:?}" "${PS5_HOST:?}" "${NODE_ELF:?}"
ARGS="$1"; T="${2:-60}"

timeout 20 python3 "$PS5_WORKER/daemon/ps5ctl.py" status > /dev/null || { echo "console does not answer"; exit 1; }
timeout 30 python3 "$PS5_WORKER/daemon/ps5ctl.py" upload "$ARGS" /data/ps5-node/args > /dev/null || exit 1
timeout $(( T + 90 )) python3 "$PS5_WORKER/daemon/ps5ctl.py" exec "$NODE_ELF" --timeout "$T"
echo "rc $?"
timeout 20 python3 "$PS5_WORKER/daemon/ps5ctl.py" status > /dev/null && echo "console answers after the run"
