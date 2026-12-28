import gdb, json, os

commands = open(0, closefd=False)
last = {}

def emit(**e):
    os.write(1, ('\x1e' + json.dumps(e) + '\n').encode())

def relfile(symtab):
    try: full = symtab.fullname() or ''
    except Exception: full = ''
    if full.startswith('/w/'): return full[3:]
    name = symtab.filename or ''
    if name.startswith('/w/'): return name[3:]
    return os.path.basename(name)

WP_TYPES = {getattr(gdb, n) for n in ('BP_WATCHPOINT', 'BP_HARDWARE_WATCHPOINT', 'BP_READ_WATCHPOINT', 'BP_ACCESS_WATCHPOINT') if hasattr(gdb, n)}

def is_watchpoint(b):
    return getattr(b, 'type', None) in WP_TYPES

def pretty_children(v, scope, depth):
    # STL containers come from GDB's own libstdc++ pretty-printers. Expose their elements as children.
    vis = gdb.default_visualizer(v)
    if vis is None or not hasattr(vis, 'children'):
        return []
    raw = list(vis.children())
    cls = type(vis).__name__
    map_like = ('Map' in cls or 'Dict' in cls or 'Hash' in cls) and 'Set' not in cls
    kids = []
    if map_like:
        for i in range(0, len(raw) - 1, 2):
            kname, kval = raw[i]
            _, vval = raw[i + 1]
            try: label = str(kval)
            except Exception: label = str(kname)
            kids.append(var(label, vval, scope, depth))
    else:
        for i, (cname, cval) in enumerate(raw):
            kids.append(var(cname if cname else f'[{i}]', cval, scope, depth))
    return kids[:50]

def var(name, v, scope, depth=2):
    out = dict(name=name, type=str(v.type), scope=scope)
    try:
        t = v.type.strip_typedefs()
        if t.code in (gdb.TYPE_CODE_REF, getattr(gdb, 'TYPE_CODE_RVALUE_REF', gdb.TYPE_CODE_REF)):
            # References display and expand like the value they refer to.
            v = v.referenced_value()
            t = v.type.strip_typedefs()
            out['type'] = str(v.type)
        out['value'] = str(v)[:200]
        kids = []
        if 'std::' in str(v.type):
            if depth: kids = pretty_children(v, scope, depth - 1)
        elif depth and t.code == gdb.TYPE_CODE_ARRAY:
            lo, hi = t.range()
            kids = [var(str(i), v[i], scope, depth - 1) for i in range(lo, min(hi + 1, lo + 50))]
        elif depth and t.code in (gdb.TYPE_CODE_STRUCT, gdb.TYPE_CODE_UNION):
            kids = [var(f.name, v[f], scope, depth - 1) for f in t.fields()
                    if f.name and not f.name.startswith('_vptr')]
        elif depth and t.code == gdb.TYPE_CODE_PTR:
            target = t.target().strip_typedefs()
            if target.code not in (gdb.TYPE_CODE_VOID, gdb.TYPE_CODE_FUNC) and 'char' not in str(t.target()).lower():
                try:
                    kids = [var('*' + name, v.dereference(), scope, depth - 1)]
                except gdb.error:
                    kids = []
        if kids: out['children'] = kids
    except gdb.error as e:
        out['value'] = str(e)
    return out

def variables(frame):
    out, block, label = [], frame.block(), 'local'
    while block:
        if block.is_static or block.is_global: label = 'global'
        for s in block:
            if s.is_argument or s.is_variable:
                try: out.append(var(s.name, s.value(frame), label))
                except gdb.error: pass
        block = block.superblock
    return out[:100]

def frames():
    stack, f = [], gdb.newest_frame()
    while f:
        sal = f.find_sal()
        if sal.symtab: stack.append(dict(name=f.name(), file=relfile(sal.symtab), line=sal.line, vars=variables(f)))
        f = f.older()
    return stack

def state(reason, detail=None, stack=None):
    apply_watchpoints()
    if stack is None: stack = frames()
    watches = []
    for w in last.get('watches', []):
        try: watches.append(var(w, gdb.parse_and_eval(w), 'watch'))
        except gdb.error as e: watches.append(dict(name=w, value=str(e)))
    extra = dict(detail=detail) if detail else {}
    emit(event='stopped', reason=reason, stack=stack, watches=watches, **extra)

def truthy(v):
    t = v.type.strip_typedefs()
    if t.code == gdb.TYPE_CODE_BOOL: return bool(v)
    if t.code in (gdb.TYPE_CODE_INT, gdb.TYPE_CODE_ENUM, gdb.TYPE_CODE_CHAR, gdb.TYPE_CODE_PTR):
        return int(v) != 0
    if t.code == gdb.TYPE_CODE_FLT:
        return float(v) != 0
    raise gdb.error('condition must evaluate to a boolean or number')

class CondBreakpoint(gdb.Breakpoint):
    # GDB 17's Python breakpoint constructor has no condition argument; evaluate it when the line is hit.
    def __init__(self, spec, cond, temporary=False):
        super().__init__(spec, temporary=temporary)
        self.cond = cond
        self.meta = None
    def stop(self):
        try:
            return truthy(gdb.parse_and_eval(self.cond))
        except gdb.error as e:
            emit(event='message', text=f'Breakpoint condition "{self.cond}": {e}')
            return True

bp_meta = {}
pending_wp = None
wp_meta = {}
entry_done = [False]

def point_key(p):
    return f"{p['file']}:{p['line']}"

def normalize_points(c):
    if isinstance(c.get('points'), list):
        return [p for p in c['points'] if isinstance(p, dict) and p.get('file') and isinstance(p.get('line'), int)]
    return [dict(file=f, line=n) for f, lines in (c.get('breakpoints') or {}).items() for n in (lines or [])]

def configure(c):
    global pending_wp
    last.update(c)
    bp_meta.clear()
    for b in gdb.breakpoints() or []:
        if is_watchpoint(b): continue
        try: b.delete()
        except gdb.error: pass
    points = normalize_points(c)
    temp_keys = {point_key(p) for p in points if p.get('temporary')}
    fired_temp.intersection_update(temp_keys)
    for p in points:
        spec = f"{p['file']}:{p['line']}"
        cond = (p.get('condition') or '').strip()
        temp = bool(p.get('temporary'))
        if temp and point_key(p) in fired_temp: continue
        try:
            b = CondBreakpoint(spec, cond, temporary=temp) if cond else gdb.Breakpoint(spec, temporary=temp)
            bp_meta[b.number] = p
        except gdb.error as e:
            emit(event='message', text=f"Breakpoint {spec}: {e}")
    # Stop on entry: a one-shot breakpoint on main, armed until the program first reaches it.
    if c.get('stopOnEntry') and not entry_done[0]:
        try:
            b = gdb.Breakpoint('main', temporary=True)
            bp_meta[b.number] = {'file': '', 'line': 0, 'entry': True, 'temporary': True}
        except gdb.error as e:
            emit(event='message', text=f"Stop on entry: {e}")
    wanted = []
    for w in c.get('watchpoints') or []:
        expr, kind = w.get('expr'), w.get('type', 'write')
        if isinstance(expr, str) and expr.strip(): wanted.append((expr.strip(), kind if kind in ('write', 'read', 'access') else 'write'))
    if wanted != applied_wp[0]:
        pending_wp = wanted

def apply_watchpoints():
    global pending_wp
    if pending_wp is None: return
    for b in gdb.breakpoints() or []:
        if is_watchpoint(b):
            try: b.delete()
            except gdb.error: pass
    wp_meta.clear()
    classes = {'write': gdb.WP_WRITE, 'read': gdb.WP_READ, 'access': gdb.WP_ACCESS}
    for expr, kind in pending_wp:
        try:
            b = gdb.Breakpoint(expr, gdb.BP_WATCHPOINT, wp_class=classes[kind])
            wp_meta[b.number] = dict(expr=expr, type=kind)
        except gdb.error as e:
            emit(event='message', text=f'Watchpoint "{expr}": {e}')
    applied_wp[0] = list(pending_wp)
    pending_wp = None

reason = ['step']
detail = [None]
last_signal = [None]
fired_temp = set()
applied_wp = [[]]

def watch_name(bp):
    meta = wp_meta.get(bp.number)
    if meta: return meta['expr']
    try: return bp.expression or f'watchpoint {bp.number}'
    except Exception: return f'watchpoint {bp.number}'

def on_stop(e):
    detail[0] = None
    if isinstance(e, gdb.BreakpointEvent):
        hit = [b for b in (e.breakpoints or []) if b is not None]
        watch = [b for b in hit if is_watchpoint(b)]
        if watch:
            reason[0] = 'watchpoint'
            detail[0] = watch_name(watch[0])
            return
        if any(bp_meta.get(b.number, {}).get('entry') for b in hit):
            entry_done[0] = True
            reason[0] = 'entry'
            return
        reason[0] = 'breakpoint'
        for b in hit:
            meta = bp_meta.get(b.number)
            if meta and meta.get('temporary'):
                fired_temp.add(point_key(meta))
    elif isinstance(e, gdb.SignalEvent):
        reason[0] = f'signal {e.stop_signal}'
        last_signal[0] = e.stop_signal
    elif getattr(e, 'stop_signal', None):
        sig = e.stop_signal
        reason[0] = f'signal {sig}'
        last_signal[0] = sig
    else:
        reason[0] = 'step'
gdb.events.stop.connect(on_stop)

def go(command):
    reason[0] = 'step'
    try: gdb.execute(command, to_string=True)
    except gdb.error as e: emit(event='message', text=str(e))

gdb.execute('set pagination off')
gdb.execute('set confirm off')
# Route GDB's own CLI chatter to a log file so stdout only carries program output and driver events.
gdb.execute('set logging file _gdb.log')
gdb.execute('set logging redirect on')
gdb.execute('set logging enabled on')
configure(json.loads(commands.readline()))
emit(event='ready')
go('run < stdin.txt')
skip_stops = 0
while gdb.selected_inferior().pid:
    stack = frames()
    # Watchpoints keep firing while the C runtime tears the process down; there is no source frame to show, so resume.
    if not stack and reason[0] == 'watchpoint' and skip_stops < 5:
        skip_stops += 1
        reason[0] = 'step'
        detail[0] = None
        go('continue')
        continue
    skip_stops = 0
    state(reason[0], detail[0], stack)
    line = commands.readline()
    if not line: break
    c = json.loads(line)
    configure(c)
    if c['cmd'] not in ('evaluate', 'thread'):
        go({'continue': 'continue', 'step': 'step', 'next': 'next', 'out': 'finish'}[c['cmd']])
try:
    v = gdb.parse_and_eval('$_exitcode')
    if v.type.strip_typedefs().code == gdb.TYPE_CODE_VOID: raise gdb.error('no exit code')
    code = int(v)
except gdb.error:
    code = 1
    if last_signal[0]:
        try:
            import signal as _signal
            code = 128 + int(_signal.Signals[last_signal[0]].value)
        except Exception:
            pass
emit(event='exit', code=code)
