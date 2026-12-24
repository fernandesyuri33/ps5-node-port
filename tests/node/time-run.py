#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""time-run.py <remote elf> [args...]: runs a stored ELF once through the
daemon and says when the first output and the end arrived, in seconds from
the request. Needs PS5_WORKER and PS5_HOST."""
import os, sys, time
sys.path.insert(0, os.path.join(os.environ['PS5_WORKER'], 'daemon'))
import ps5ctl
host = os.environ['PS5_HOST']
port = int(os.environ.get('PS5_PORT', '9078'))
seen = []
t0 = time.monotonic()
def on_output(b):
    seen.append((time.monotonic() - t0, b))
payload = ps5ctl.exec_file_payload(sys.argv[1], 60000, ps5ctl.args_block(sys.argv[2:]))
rt, body = ps5ctl.request_stream(host, port, ps5ctl.EXEC_FILE_STREAM, payload, on_output)
end = time.monotonic() - t0
first = seen[0][0] if seen else float('nan')
text = b''.join(b for _, b in seen).decode(errors='replace').strip().replace('\n', ' | ')
print('first output %.2f s, end %.2f s  %s' % (first, end, text[:120]))
