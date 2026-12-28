import bdb, json, os, signal, sys, traceback
ROOT = os.getcwd()

def rel(p):
    real, root = os.path.realpath(p), os.path.realpath(ROOT)
    if real != os.path.realpath(__file__) and real.startswith(root + os.sep) and real.endswith('.py'):
        return os.path.relpath(real, root).replace(os.sep, '/')
    return None

def mine(f):
    return rel(f.f_code.co_filename) is not None

def emit(**e):
    sys.stdout.flush()
    os.write(1, ('\x1e' + json.dumps(e) + '\n').encode())

def var(name, v, scope, depth=2):
    try: text = repr(v)[:200]
    except Exception as e: text = f'<{e}>'
    out = dict(name=name, type=type(v).__name__, value=text, scope=scope)
    if depth:
        if isinstance(v, dict): kids = list(v.items())[:50]
        elif isinstance(v, (list, tuple, set)): kids = list(enumerate(v))[:50]
        else: kids = list(getattr(v, '__dict__', {}).items())[:50]
        if kids: out['children'] = [var(str(k), x, scope, depth - 1) for k, x in kids]
    return out

def scope(d, label):
    return [var(k, v, label) for k, v in list(d.items()) if not k.startswith('__') and type(v).__name__ not in ('module', 'function', 'type')]

class Debugger(bdb.Bdb):
    started = False
    stop_entry = False
    watches = []
    leaving = None
    paused = False
    fired_temp = set()

    def __init__(self):
        # The monitoring backend keeps `continue` fast: lines without a breakpoint are disabled in C.
        try:
            super().__init__(backend='monitoring')
        except (TypeError, AttributeError):
            super().__init__()

    def configure(self, c):
        self.clear_all_breaks()
        pts = c.get('points')
        if not isinstance(pts, list):
            pts = [dict(file=f, line=n) for f, lines in (c.get('breakpoints') or {}).items() for n in (lines or [])]
        temp_keys = {(p['file'], p['line']) for p in pts if p.get('temporary')}
        self.fired_temp &= temp_keys
        for p in pts:
            key = (p['file'], p['line'])
            if p.get('temporary') and key in self.fired_temp: continue
            cond = (p.get('condition') or '').strip() or None
            msg = self.set_break(os.path.join(ROOT, p['file']), p['line'], temporary=bool(p.get('temporary')), cond=cond)
            if msg: emit(event='message', text=f"Breakpoint {p['file']}:{p['line']}: {msg}")
        self.watches = c.get('watches', [])
        self.stop_entry = bool(c.get('stopOnEntry'))

    def do_clear(self, arg):
        # bdb auto-deletes a temporary breakpoint after its first effective hit by calling do_clear.
        try: bp = self.get_bpbynumber(arg)
        except ValueError: return
        file, line = bp.file, bp.line
        bp.deleteMe()
        lines = self.breaks.get(file)
        if lines and line in lines and (file, line) not in bdb.Breakpoint.bplist:
            lines.remove(line)
            if not lines: del self.breaks[file]
        self.fired_temp.add((rel(file), line))

    def pause(self, frame, reason, tb=None):
        frames = [x for x, _ in traceback.walk_tb(tb)][::-1] if tb else []
        f = None if tb else frame
        while f: frames.append(f); f = f.f_back
        frames = [f for f in frames if mine(f)]
        while True:
            stack = []
            for f in frames:
                local = scope(f.f_locals, 'global' if f.f_code.co_name == '<module>' else 'local')
                if f.f_code.co_name != '<module>': local += scope(f.f_globals, 'global')
                stack.append(dict(name=f.f_code.co_name, file=rel(f.f_code.co_filename) or os.path.basename(f.f_code.co_filename), line=f.f_lineno, vars=local))
            watches = []
            for w in self.watches:
                try: watches.append(var(w, eval(w, frames[0].f_globals, frames[0].f_locals), 'watch'))
                except Exception as e: watches.append(dict(name=w, value=f'{type(e).__name__}: {e}'))
            emit(event='stopped', reason=reason, stack=stack, watches=watches)
            line = sys.__stdin__.readline()
            if not line: os._exit(1)
            c = json.loads(line)
            self.configure(c)
            if c['cmd'] != 'evaluate': return c['cmd']

    def interrupt(self, frame):
        self.paused = True
        frame.f_trace = self.trace_dispatch
        self.set_step()
        if self.monitoring_tracer:
            # Tracing is switched off while there are no breakpoints; bring it back to interrupt the program.
            if not self.monitoring_tracer._enabled:
                self.monitoring_tracer.start_trace(self.trace_dispatch)
            self.restart_events()
            self.monitoring_tracer.update_local_events()
        else:
            sys.settrace(self.trace_dispatch)

    def user_line(self, frame):
        if not mine(frame):
            if self.started: self.set_return(frame)
            return
        hit = self.break_here(frame)
        if hit:
            bp = None
            try: bp = self.get_bpbynumber(self.currentbp)
            except Exception: bp = None
            if bp is not None and getattr(bp, 'temporary', False):
                self.fired_temp.add((rel(bp.file), bp.line))
            if bp is not None and bp.cond:
                try: eval(bp.cond, frame.f_globals, frame.f_locals)
                except Exception as e:
                    emit(event='message', text=f'Breakpoint condition "{bp.cond}": {type(e).__name__}: {e}')
        entry = False
        if not self.started:
            self.started = True
            if not hit:
                if not self.stop_entry: return self.set_continue()
                entry = True
        self.leaving = None
        why = 'entry' if entry else 'paused' if self.paused else 'breakpoint' if hit else 'step'
        self.paused = False
        self.act(frame, self.pause(frame, why))

    def user_return(self, frame, value):
        if frame is self.leaving:
            self.leaving = None
            self.act(frame, self.pause(frame, 'step'))

    def act(self, frame, cmd):
        if cmd == 'step': self.set_step()
        elif cmd == 'next': self.set_next(frame)
        elif cmd == 'out':
            self.leaving = frame.f_back
            self.set_return(frame)
        else: self.set_continue()

entry = os.path.join(ROOT, sys.argv[1])
d = Debugger()
d.configure(json.loads(sys.__stdin__.readline()))
sys.path[0] = os.path.dirname(entry)
sys.stdin = open('stdin.txt')
signal.signal(signal.SIGINT, lambda s, f: d.interrupt(f))
code = 0
emit(event='ready')
try:
    d.run(compile(open(entry).read(), entry, 'exec'), {'__name__': '__main__', '__file__': entry})
except SystemExit as e:
    code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
except Exception as e:
    tb = e.__traceback__
    while tb and not mine(tb.tb_frame): tb = tb.tb_next
    traceback.print_exception(type(e), e, tb)
    code = 1
    if not isinstance(e, SyntaxError): d.pause(None, f'exception: {type(e).__name__}: {e}', e.__traceback__)
emit(event='exit', code=code)
