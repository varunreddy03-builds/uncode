# UNCODE project shell broker. Runs inside the isolated worker container only.
# Gives /bin/bash a private pseudo-terminal and multiplexes it over the container's
# stdin/stdout pipes with newline-delimited JSON control frames on stdin and
# JSON events on stderr (docker keeps container stderr on a separate pipe).
import sys, os, pty, select, json, fcntl, termios, struct, signal, time

def emit(obj):
    try:
        os.write(2, (json.dumps(obj) + "\n").encode())
    except OSError:
        pass

def clamp(v, lo, hi):
    try:
        v = int(v)
    except (TypeError, ValueError):
        return lo
    return max(lo, min(hi, v))

cols = clamp(sys.argv[1] if len(sys.argv) > 1 else 100, 20, 300)
rows = clamp(sys.argv[2] if len(sys.argv) > 2 else 30, 5, 120)

master, slave = pty.openpty()
tty_name = os.ttyname(slave)
winsize = struct.pack("HHHH", rows, cols, 0, 0)
fcntl.ioctl(master, termios.TIOCSWINSZ, winsize)

rc = "/tmp/.uncoderc"
with open(rc, "w") as f:
    f.write("PS1='\\w $ '\nunset HISTFILE\n")

pid = os.fork()
if pid == 0:
    try:
        os.setsid()
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
        os.dup2(slave, 0)
        os.dup2(slave, 1)
        os.dup2(slave, 2)
        os.close(master)
        os.close(slave)
        env = {
            "PATH": os.environ.get("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"),
            "HOME": "/tmp",
            "TERM": "xterm-256color",
            "LANG": "C.UTF-8",
            "SHELL": "/bin/bash",
        }
        os.execve("/bin/bash", ["bash", "--rcfile", rc, "-i"], env)
    except BaseException as e:
        sys.stderr.write("broker child failed: %s\n" % e)
    os._exit(127)
os.close(slave)

emit({"event": "started", "pid": pid, "shell": "/bin/bash", "tty": tty_name, "cols": cols, "rows": rows})

def write_all(fd, data):
    view = memoryview(data)
    while view:
        n = os.write(fd, view)
        view = view[n:]

def read_cwd():
    try:
        return os.readlink("/proc/%d/cwd" % pid)
    except OSError:
        return None

last_cwd = None
cwd = read_cwd()
if cwd is not None:
    last_cwd = cwd
    emit({"event": "cwd", "cwd": cwd})

inbuf = bytearray()
master_open = True
status = None

while True:
    rlist = [0, master] if master_open else [0]
    try:
        ready, _, _ = select.select(rlist, [], [], 0.15)
    except (OSError, ValueError):
        break
    if 0 in ready:
        try:
            chunk = os.read(0, 65536)
        except OSError:
            chunk = b""
        if not chunk:
            # Host closed our stdin: terminate the shell and finish.
            try:
                os.killpg(pid, signal.SIGHUP)
            except OSError:
                pass
            break
        inbuf.extend(chunk)
        while True:
            nl = inbuf.find(b"\n")
            if nl < 0:
                break
            line = bytes(inbuf[:nl])
            del inbuf[:nl + 1]
            if not line.strip():
                continue
            try:
                msg = json.loads(line.decode("utf-8", "replace"))
            except ValueError:
                continue
            if not isinstance(msg, dict):
                continue
            t = msg.get("t")
            if t == "in" and isinstance(msg.get("d"), str):
                try:
                    write_all(master, msg["d"].encode("utf-8"))
                except OSError:
                    pass
            elif t == "resize":
                cols = clamp(msg.get("cols"), 20, 300)
                rows = clamp(msg.get("rows"), 5, 120)
                try:
                    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
                    emit({"event": "resized", "cols": cols, "rows": rows})
                except OSError as e:
                    emit({"event": "error", "message": "resize failed: %s" % e})
            elif t == "signal" and msg.get("sig") in ("INT", "TERM", "KILL"):
                sig = getattr(signal, "SIG" + msg["sig"])
                try:
                    pgrp = os.tcgetpgrp(master)
                    if pgrp and pgrp > 0:
                        os.killpg(pgrp, sig)
                    else:
                        os.kill(pid, sig)
                    emit({"event": "signal", "sig": msg["sig"]})
                except OSError as e:
                    emit({"event": "error", "message": "signal failed: %s" % e})
    if master_open and master in ready:
        try:
            data = os.read(master, 65536)
        except OSError:
            data = b""
        if data:
            try:
                write_all(1, data)
            except OSError:
                break
        else:
            master_open = False
    if master_open:
        cwd = read_cwd()
        if cwd is not None and cwd != last_cwd:
            last_cwd = cwd
            emit({"event": "cwd", "cwd": cwd})
    else:
        break

try:
    _, status = os.waitpid(pid, 0)
except ChildProcessError:
    status = 0
code = os.waitstatus_to_exitcode(status) if status is not None else None
emit({"event": "exit", "code": code, "cols": cols, "rows": rows})
