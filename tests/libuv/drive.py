#!/usr/bin/env python3
"""Run libuv tests on the console, one ELF job per test.

Usage: drive.py LIST_FILE OUT_JSONL
Needs in the environment: PS5_HOST (passed on to ps5ctl, never printed),
PS5_WORKER_REPO (a checkout of ps5-worker, for its ps5ctl.py) and
UV_TESTS_ELF (the test program built for the console).
Stops when the console stops answering.
"""
import json, os, re, subprocess, sys, time

REPO = os.environ["PS5_WORKER_REPO"]
CTL = [sys.executable, os.path.join(REPO, "daemon/ps5ctl.py")]
HERE = os.path.dirname(os.path.abspath(__file__))
ELF = os.environ["UV_TESTS_ELF"]
NAME = os.path.join(HERE, "name.txt")
HOST = os.environ["PS5_HOST"]
MAC = re.compile(r"\b[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}\b")
ADDR = re.compile(r"\b\d{1,3}(\.\d{1,3}){3}\b")


def mask(text):
    text = text.replace(HOST, "<console>")
    return MAC.sub("<mac>", text)


def ctl(args, limit):
    try:
        p = subprocess.run(CTL + args, capture_output=True, text=True, timeout=limit, cwd=REPO)
        return p.returncode, mask(p.stdout + p.stderr)
    except subprocess.TimeoutExpired:
        return None, "driver: no answer in %d s" % limit


def status():
    rc, out = ctl(["status"], 20)
    try:
        return json.loads(out)
    except Exception:
        return None


def main():
    tests = [l.strip() for l in open(sys.argv[1]) if l.strip()]
    out = open(sys.argv[2], "a")
    st = status()
    if st is None:
        print("console does not answer; nothing run")
        return 1
    print("start: temp %s C, mem_free %s" % (st.get("cpu_temp_c"), st.get("mem_free")), flush=True)
    bad_transport = 0
    for i, t in enumerate(tests, 1):
        with open(NAME, "w") as f:
            f.write(t + "\n")
        rc, o = ctl(["upload", NAME, "/data/ps5-worker/uvtest.name"], 20)
        if rc != 0:
            print("upload failed at %s: %s" % (t, o.strip()[-200:]), flush=True)
            bad_transport += 1
        else:
            t0 = time.time()
            rc, o = ctl(["exec", ELF, "--timeout", "60"], 100)
            dt = time.time() - t0
            lines = o.strip().splitlines()
            last = lines[-1] if lines else ""
            m = re.search(r"^result (-?\d+)$", o, re.M)
            rec = {"test": t, "rc": rc, "result": int(m.group(1)) if m else None,
                   "last": last, "secs": round(dt, 1), "tail": "\n".join(lines[-12:])[-1500:]}
            if t == "platform_output":
                rec["tail"] = "(not kept: lists network addresses)"
            out.write(json.dumps(rec) + "\n")
            out.flush()
            bad_transport = 0 if last.startswith("[") else bad_transport + 1
        if bad_transport >= 2:
            print("two jobs in a row without an answer from the daemon; stopping at %s" % t, flush=True)
            return 1
        if i % 20 == 0 or bad_transport:
            st = status()
            if st is None:
                print("console stopped answering after %s (%d of %d); stopping" % (t, i, len(tests)), flush=True)
                return 1
            print("%d of %d: temp %s C, mem_free %s, jobs_active %s" % (
                i, len(tests), st.get("cpu_temp_c"), st.get("mem_free"), st.get("jobs_active")), flush=True)
        time.sleep(0.3)
    st = status()
    print("done: %s" % ("console answers, temp %s C, mem_free %s, jobs_active %s" % (
        st.get("cpu_temp_c"), st.get("mem_free"), st.get("jobs_active")) if st else "console does NOT answer"), flush=True)
    return 0


sys.exit(main())
