import com.sun.jdi.*;
import com.sun.jdi.event.*;
import com.sun.jdi.request.*;
import java.io.*;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.*;

/** Commands on stdin: cmd TAB points TAB watch\u001fwatch TAB threadId. Points: file:line[?c=<urlencoded condition>&t=1] separated by ';'. */
public class JavaDbg {
    static VirtualMachine vm;
    static EventRequestManager requests;
    static final BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
    static final BlockingQueue<String[]> cmds = new LinkedBlockingQueue<>();
    static String[] watchList = {};
    static final Map<BreakpointRequest, Point> bpPoints = new IdentityHashMap<>();
    static final Set<String> firedTemp = new HashSet<>();
    static Point[] points = new Point[0];
    static ThreadReference selectedThread;
    static String mainClass = "";
    static boolean stopOnEntry = false, entryDone = false;
    static BreakpointRequest entryBp = null;

    static class Point {
        final String file; final int line; final String condition; final boolean temporary;
        Point(String file, int line, String condition, boolean temporary) {
            this.file = file; this.line = line; this.condition = condition; this.temporary = temporary;
        }
        String key() { return file + ":" + line; }
    }

    static String q(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (char c : String.valueOf(s).toCharArray())
            if (c == '"' || c == '\\' || c < 32) b.append(String.format("\\u%04x", (int) c)); else b.append(c);
        return b.append('"').toString();
    }
    static void emit(String json) { synchronized (System.out) { System.out.print("\u001e" + json + "\n"); System.out.flush(); } }
    static void message(String text) { emit("{\"event\":\"message\",\"text\":" + q(text) + "}"); }

    static boolean isSystem(String n) { return n.startsWith("java.") || n.startsWith("jdk.") || n.startsWith("sun.") || n.startsWith("com.sun."); }

    static final Set<String> BOXED = new HashSet<>(Arrays.asList("java.lang.Integer", "java.lang.Long", "java.lang.Double", "java.lang.Float",
        "java.lang.Short", "java.lang.Byte", "java.lang.Character", "java.lang.Boolean"));
    static boolean isBoxed(ReferenceType t) { return BOXED.contains(t.name()); }
    static Value boxedValue(ObjectReference o) {
        Field f = o.referenceType().fieldByName("value");
        return f == null ? null : o.getValue(f);
    }
    static String clip(String s, int n) { return s.length() > n ? s.substring(0, n) + "\u2026" : s; }
    static String escChar(char c) {
        switch (c) {
            case '\n': return "\\n"; case '\t': return "\\t"; case '\r': return "\\r"; case '\\': return "\\\\"; case '\'': return "\\'"; case '"': return "\\\"";
            default: return c < 32 || c > 126 ? String.format("\\u%04x", (int) c) : String.valueOf(c);
        }
    }
    static String quote(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') b.append('\\').append(c);
            else if (c == '\n') b.append("\\n"); else if (c == '\t') b.append("\\t"); else if (c == '\r') b.append("\\r");
            else if (c < 32) b.append(String.format("\\u%04x", (int) c)); else b.append(c);
        }
        return b.append('"').toString();
    }

    static String brief(Value v) {
        if (v == null) return "null";
        if (v instanceof StringReference s) return quote(clip(s.value(), 60));
        if (v instanceof CharValue c) return "'" + escChar(c.value()) + "'";
        if (v instanceof PrimitiveValue) return String.valueOf(v);
        if (v instanceof ArrayReference a) return a.referenceType().name() + "[" + a.length() + "]";
        if (v instanceof ObjectReference o) {
            if (isBoxed(o.referenceType())) { Value b = boxedValue(o); return b == null ? "null" : brief(b); }
            return o.referenceType().name() + "@" + o.uniqueID();
        }
        return String.valueOf(v.type());
    }

    static String var(String name, Value v, String scope, int depth) {
        String type = v == null ? "null" : v.type().name();
        String text;
        List<String> kids = new ArrayList<>();
        if (v == null) text = "null";
        else if (v instanceof StringReference s) { type = "java.lang.String"; text = quote(s.value()); }
        else if (v instanceof CharValue c) { type = "char"; text = "'" + escChar(c.value()) + "'"; }
        else if (v instanceof PrimitiveValue) text = String.valueOf(v);
        else if (v instanceof ArrayReference a) {
            StringBuilder b = new StringBuilder(a.referenceType().name()).append(" {");
            int shown = Math.min(a.length(), 8);
            for (int i = 0; i < shown; i++) { if (i > 0) b.append(", "); b.append(brief(a.getValue(i))); }
            if (a.length() > shown) b.append(", \u2026");
            text = b.append("}").toString();
            if (depth > 0) for (int i = 0; i < Math.min(a.length(), 50); i++) kids.add(var("" + i, a.getValue(i), scope, depth - 1));
        } else if (v instanceof ObjectReference o && isBoxed(o.referenceType())) {
            Value inner = boxedValue(o);
            text = inner == null ? "null" : brief(inner);
        } else if (v instanceof ObjectReference o) {
            StringBuilder b = new StringBuilder(o.referenceType().name()).append("{");
            int shown = 0;
            for (Field f : o.referenceType().allFields()) {
                if (f.isStatic()) continue;
                if (shown >= 4) { b.append(", \u2026"); break; }
                if (shown > 0) b.append(", ");
                b.append(f.name()).append("=").append(brief(o.getValue(f)));
                shown++;
            }
            text = b.append("}").toString();
            if (depth > 0) {
                for (Field f : o.referenceType().allFields())
                    if (!f.isStatic() && kids.size() < 50) kids.add(var(f.name(), o.getValue(f), scope, depth - 1));
            }
        } else text = String.valueOf(v);
        if (text.length() > 200) text = text.substring(0, 200);
        return "{\"name\":" + q(name) + ",\"type\":" + q(type) + ",\"value\":" + q(text) + ",\"scope\":" + q(scope)
            + (kids.isEmpty() ? "" : ",\"children\":[" + String.join(",", kids) + "]") + "}";
    }

    static class EvalError extends Exception {
        EvalError(String m) { super(m); }
    }

    /** Safe Java watch-expression subset: literals, names, this, fields, array indexes, .length, unary + - !, binary * / % + -, comparisons, == !=, && ||, ?:, parentheses. No method calls. */
    static class Evaluator {
        static final Pattern NUM = Pattern.compile("(?:\\d+\\.\\d*|\\.\\d+|\\d+)(?:[eE][+-]?\\d+)?[lLfFdD]?");
        final StackFrame frame;
        final ThreadReference thread;
        final String src;
        int pos = 0, nesting = 0;
        boolean quiet = false;

        Evaluator(StackFrame frame, ThreadReference thread, String src) { this.frame = frame; this.thread = thread; this.src = src; }

        static Value eval(StackFrame frame, ThreadReference thread, String expr) throws EvalError {
            if (frame == null) throw new EvalError("No stack frame available");
            if (expr == null || expr.trim().isEmpty()) throw new EvalError("Empty expression");
            Evaluator e = new Evaluator(frame, thread, expr);
            try {
                Value v = e.ternary();
                e.ws();
                if (e.pos < e.src.length()) throw e.err("Unexpected '" + e.src.charAt(e.pos) + "'");
                return v;
            } catch (EvalError x) { throw x; }
            catch (Exception x) { throw new EvalError(message(x)); }
        }
        static String message(Exception e) { String m = e.getMessage(); return m == null || m.isEmpty() ? e.getClass().getSimpleName() : m; }
        EvalError err(String m) { return new EvalError(m); }
        void ws() { while (pos < src.length() && Character.isWhitespace(src.charAt(pos))) pos++; }
        char peek() { ws(); return pos < src.length() ? src.charAt(pos) : '\0'; }
        boolean eat(String s) { ws(); if (src.startsWith(s, pos)) { pos += s.length(); return true; } return false; }
        void expect(String s) throws EvalError { ws(); if (!src.startsWith(s, pos)) throw err("Expected '" + s + "'"); pos += s.length(); }
        boolean eatWord(String w) {
            ws();
            if (src.startsWith(w, pos) && (pos + w.length() >= src.length() || !Character.isJavaIdentifierPart(src.charAt(pos + w.length())))) { pos += w.length(); return true; }
            return false;
        }

        static Value unbox(Value v) {
            if (v instanceof ObjectReference o && isBoxed(o.referenceType())) { Value inner = boxedValue(o); return inner == null ? v : inner; }
            return v;
        }
        static boolean isNum(Value v) { return v instanceof PrimitiveValue && !(v instanceof BooleanValue); }
        static char kind(Value a, Value b) {
            if (a instanceof DoubleValue || b instanceof DoubleValue) return 'D';
            if (a instanceof FloatValue || b instanceof FloatValue) return 'F';
            if (a instanceof LongValue || b instanceof LongValue) return 'J';
            return 'I';
        }
        static long lng(Value v) {
            if (v instanceof CharValue c) return c.value();
            if (v instanceof LongValue x) return x.value();
            if (v instanceof IntegerValue x) return x.value();
            if (v instanceof ShortValue x) return x.value();
            if (v instanceof ByteValue x) return x.value();
            return 0;
        }
        static double dbl(Value v) {
            if (v instanceof DoubleValue x) return x.value();
            if (v instanceof FloatValue x) return x.value();
            if (v instanceof CharValue x) return x.value();
            if (v instanceof LongValue x) return x.value();
            if (v instanceof IntegerValue x) return x.value();
            if (v instanceof ShortValue x) return x.value();
            if (v instanceof ByteValue x) return x.value();
            return 0;
        }
        static double doubleOp(String op, double x, double y) {
            switch (op) { case "+": return x + y; case "-": return x - y; case "*": return x * y; case "/": return x / y; default: return x % y; }
        }
        Value boolV(boolean b) { return vm.mirrorOf(b); }

        boolean truth(Value v) throws EvalError {
            v = unbox(v);
            if (v instanceof BooleanValue b) return b.value();
            throw err("Expected a boolean but found " + (v == null ? "null" : v.type().name()));
        }

        String javaString(Value v) {
            if (v == null) return "null";
            if (v instanceof StringReference s) return s.value();
            if (v instanceof CharValue c) return String.valueOf(c.value());
            if (v instanceof ObjectReference o && isBoxed(o.referenceType())) { Value in = boxedValue(o); return in == null ? "null" : javaString(in); }
            if (v instanceof PrimitiveValue) return String.valueOf(v);
            return brief(v);
        }

        Value arith(String op, Value a, Value b) throws EvalError {
            a = unbox(a); b = unbox(b);
            if (a == null || b == null) throw err("Operator " + op + " cannot be applied to null");
            if (a instanceof BooleanValue || b instanceof BooleanValue) throw err("Operator " + op + " cannot be applied to boolean");
            if (!isNum(a) || !isNum(b)) throw err("Operator " + op + " cannot be applied to " + a.type().name() + " and " + b.type().name());
            char k = kind(a, b);
            if (k == 'D') return vm.mirrorOf(doubleOp(op, dbl(a), dbl(b)));
            if (k == 'F') return vm.mirrorOf((float) doubleOp(op, dbl(a), dbl(b)));
            long x = lng(a), y = lng(b);
            if (k == 'J') {
                if ((op.equals("/") || op.equals("%")) && y == 0) throw err("Division by zero");
                switch (op) { case "+": return vm.mirrorOf(x + y); case "-": return vm.mirrorOf(x - y); case "*": return vm.mirrorOf(x * y); case "/": return vm.mirrorOf(x / y); default: return vm.mirrorOf(x % y); }
            }
            int ix = (int) x, iy = (int) y;
            if ((op.equals("/") || op.equals("%")) && iy == 0) throw err("Division by zero");
            switch (op) { case "+": return vm.mirrorOf(ix + iy); case "-": return vm.mirrorOf(ix - iy); case "*": return vm.mirrorOf(ix * iy); case "/": return vm.mirrorOf(ix / iy); default: return vm.mirrorOf(ix % iy); }
        }

        Value plus(Value a, Value b) throws EvalError {
            Value ua = unbox(a), ub = unbox(b);
            if (ua instanceof StringReference || ub instanceof StringReference || a instanceof StringReference || b instanceof StringReference)
                return vm.mirrorOf(javaString(a) + javaString(b));
            return arith("+", a, b);
        }

        Value negate(Value v) throws EvalError {
            v = unbox(v);
            if (v == null) throw err("Operator - cannot be applied to null");
            if (!isNum(v)) throw err("Operator - cannot be applied to " + v.type().name());
            if (v instanceof DoubleValue d) return vm.mirrorOf(-d.value());
            if (v instanceof FloatValue f) return vm.mirrorOf(-f.value());
            if (v instanceof LongValue l) return vm.mirrorOf(-l.value());
            return vm.mirrorOf(-(int) lng(v));
        }

        boolean equal(Value a, Value b) throws EvalError {
            if (a == null || b == null) return a == b;
            Value ua = unbox(a), ub = unbox(b);
            if (ua instanceof BooleanValue || ub instanceof BooleanValue) {
                if (ua instanceof BooleanValue ba && ub instanceof BooleanValue bb) return ba.value() == bb.value();
                return false;
            }
            if (ua instanceof StringReference sa && ub instanceof StringReference sb) return sa.value().equals(sb.value());
            if (isNum(ua) && isNum(ub)) {
                char k = kind(ua, ub);
                return (k == 'D' || k == 'F') ? dbl(ua) == dbl(ub) : lng(ua) == lng(ub);
            }
            if ((ua instanceof StringReference) != (ub instanceof StringReference)) return false;
            if (ua instanceof PrimitiveValue || ub instanceof PrimitiveValue) return false;
            // JDI mirrors are unique per object in the target VM, so == is reference identity.
            return ua.equals(ub);
        }

        boolean compare(String op, Value a, Value b) throws EvalError {
            a = unbox(a); b = unbox(b);
            if (a == null || b == null) throw err("Operator " + op + " cannot be applied to null");
            if (a instanceof BooleanValue || b instanceof BooleanValue || !isNum(a) || !isNum(b))
                throw err("Operator " + op + " cannot be applied to " + (a == null ? "null" : a.type().name()) + " and " + (b == null ? "null" : b.type().name()));
            char k = kind(a, b);
            int c = (k == 'D' || k == 'F') ? Double.compare(dbl(a), dbl(b)) : Long.compare(lng(a), lng(b));
            switch (op) { case "<": return c < 0; case "<=": return c <= 0; case ">": return c > 0; default: return c >= 0; }
        }

        Value ternary() throws EvalError {
            Value c = or();
            if (eat("?")) {
                boolean save = quiet;
                boolean t = save ? false : truth(c);
                quiet = save || !t;
                Value a = ternary();
                quiet = save;
                expect(":");
                quiet = save || t;
                Value b = ternary();
                quiet = save;
                return save ? null : (t ? a : b);
            }
            return c;
        }
        Value or() throws EvalError {
            Value v = and();
            while (eat("||")) {
                boolean save = quiet;
                boolean l = save ? false : truth(v);
                quiet = save || l;
                Value r = and();
                quiet = save;
                v = save ? null : boolV(l || truth(r));
            }
            return v;
        }
        Value and() throws EvalError {
            Value v = eq();
            while (eat("&&")) {
                boolean save = quiet;
                boolean l = save ? true : truth(v);
                quiet = save || !l;
                Value r = eq();
                quiet = save;
                v = save ? null : boolV(l && truth(r));
            }
            return v;
        }
        Value eq() throws EvalError {
            Value v = rel();
            for (;;) {
                if (eat("==")) { Value r = rel(); if (!quiet) v = boolV(equal(v, r)); }
                else if (eat("!=")) { Value r = rel(); if (!quiet) v = boolV(!equal(v, r)); }
                else return v;
            }
        }
        Value rel() throws EvalError {
            Value v = add();
            for (;;) {
                String op = null;
                if (eat("<=")) op = "<="; else if (eat(">=")) op = ">="; else if (eat("<")) op = "<"; else if (eat(">")) op = ">"; else return v;
                Value r = add();
                if (!quiet) v = boolV(compare(op, v, r));
            }
        }
        Value add() throws EvalError {
            Value v = mul();
            for (;;) {
                if (eat("+")) { Value r = mul(); if (!quiet) v = plus(v, r); }
                else if (eat("-")) { Value r = mul(); if (!quiet) v = arith("-", v, r); }
                else return v;
            }
        }
        Value mul() throws EvalError {
            Value v = unary();
            for (;;) {
                String op = null;
                if (eat("*")) op = "*"; else if (eat("/")) op = "/"; else if (eat("%")) op = "%"; else return v;
                Value r = unary();
                if (!quiet) v = arith(op, v, r);
            }
        }
        Value unary() throws EvalError {
            ws();
            if (eat("!")) { Value v = unary(); return quiet ? null : boolV(!truth(v)); }
            if (eat("-")) { Value v = unary(); return quiet ? null : negate(v); }
            if (eat("+")) { Value v = unary(); if (!quiet) { Value u = unbox(v); if (u == null || !isNum(u)) throw err("Operator + cannot be applied to " + (u == null ? "null" : u.type().name())); } return v; }
            return postfix();
        }
        Value postfix() throws EvalError {
            Value v = primary();
            for (;;) {
                ws();
                if (peek() == '(') throw err("Method calls are not supported");
                if (eat(".")) {
                    ws();
                    if (peek() == '(') throw err("Method calls are not supported");
                    String name = ident();
                    if (peek() == '(') throw err("Method calls are not supported");
                    if (quiet) { v = null; continue; }
                    v = member(v, name);
                } else if (eat("[")) {
                    Value idx = ternary();
                    expect("]");
                    if (quiet) { v = null; continue; }
                    v = index(v, idx);
                } else return v;
            }
        }
        String ident() throws EvalError {
            ws();
            int start = pos;
            if (pos < src.length() && Character.isJavaIdentifierStart(src.charAt(pos))) {
                pos++;
                while (pos < src.length() && Character.isJavaIdentifierPart(src.charAt(pos))) pos++;
            }
            if (start == pos) throw err("Expected an identifier");
            return src.substring(start, pos);
        }
        Value primary() throws EvalError {
            ws();
            if (pos >= src.length()) throw err("Unexpected end of expression");
            char ch = src.charAt(pos);
            if (ch == '(') {
                pos++;
                if (++nesting > 32) throw err("Expression is too deeply nested");
                Value v = ternary();
                expect(")");
                nesting--;
                return v;
            }
            if (ch == '"') { String s = readString(); return quiet ? null : vm.mirrorOf(s); }
            if (ch == '\'') { char c = readChar(); return quiet ? null : vm.mirrorOf(c); }
            if (ch >= '0' && ch <= '9' || (ch == '.' && pos + 1 < src.length() && Character.isDigit(src.charAt(pos + 1)))) return readNumber();
            if (Character.isJavaIdentifierStart(ch)) {
                String name = ident();
                switch (name) {
                    case "true": return quiet ? null : boolV(true);
                    case "false": return quiet ? null : boolV(false);
                    case "null": return quiet ? null : null;
                    case "this":
                        if (quiet) return null;
                        if (frame.location().method().isStatic() || frame.thisObject() == null) throw err("'this' is not available in a static context");
                        return frame.thisObject();
                    case "new": throw err("Object creation is not supported");
                    case "instanceof": throw err("'instanceof' is not supported");
                    default: return quiet ? null : resolve(name);
                }
            }
            throw err("Unexpected '" + ch + "'");
        }
        Value readNumber() throws EvalError {
            Matcher m = NUM.matcher(src); m.region(pos, src.length());
            if (!m.lookingAt()) throw err("Invalid number");
            String tok = m.group(); pos = m.end();
            char last = tok.charAt(tok.length() - 1);
            String body = tok; char suffix = 0;
            if (last == 'l' || last == 'L' || last == 'f' || last == 'F' || last == 'd' || last == 'D') { suffix = Character.toLowerCase(last); body = tok.substring(0, tok.length() - 1); }
            boolean isFloat = body.indexOf('.') >= 0 || body.indexOf('e') >= 0 || body.indexOf('E') >= 0;
            try {
                if (suffix == 'f') return quiet ? null : vm.mirrorOf(Float.parseFloat(body));
                if (suffix == 'd' || isFloat) return quiet ? null : vm.mirrorOf(Double.parseDouble(body));
                long n = Long.parseLong(body);
                if (suffix == 'l') return quiet ? null : vm.mirrorOf(n);
                if (n > Integer.MAX_VALUE || n < Integer.MIN_VALUE) throw err("Integer literal out of range (add L for long)");
                return quiet ? null : vm.mirrorOf((int) n);
            } catch (NumberFormatException e) { throw err("Number out of range: " + tok); }
        }
        String readString() throws EvalError {
            pos++;
            StringBuilder b = new StringBuilder();
            while (pos < src.length()) {
                char c = src.charAt(pos++);
                if (c == '"') return b.toString();
                if (c == '\n') throw err("Unterminated string literal");
                if (c == '\\') b.append(readEscape()); else b.append(c);
            }
            throw err("Unterminated string literal");
        }
        char readChar() throws EvalError {
            pos++;
            if (pos >= src.length()) throw err("Unterminated character literal");
            char c = src.charAt(pos++);
            if (c == '\\') c = readEscape(); else if (c == '\'') throw err("Empty character literal");
            if (pos < src.length() && src.charAt(pos) == '\'') { pos++; return c; }
            throw err("Invalid character literal");
        }
        char readEscape() throws EvalError {
            if (pos >= src.length()) throw err("Invalid escape sequence");
            char e = src.charAt(pos++);
            switch (e) {
                case 'n': return '\n'; case 't': return '\t'; case 'r': return '\r'; case 'b': return '\b'; case 'f': return '\f';
                case '0': return '\0'; case '\\': return '\\'; case '"': return '"'; case '\'': return '\'';
                case 'u':
                    if (pos + 4 > src.length()) throw err("Invalid unicode escape");
                    try { char c = (char) Integer.parseInt(src.substring(pos, pos + 4), 16); pos += 4; return c; }
                    catch (NumberFormatException x) { throw err("Invalid unicode escape"); }
                default: throw err("Invalid escape sequence \\" + e);
            }
        }
        static Field findField(ReferenceType t, String name) {
            Field f = t.fieldByName(name);
            if (f != null) return f;
            for (Field x : t.allFields()) if (x.name().equals(name)) return x;
            return null;
        }
        Value resolve(String name) throws EvalError {
            try {
                LocalVariable l = frame.visibleVariableByName(name);
                if (l != null) {
                    Value v = frame.getValue(l);
                    return v;
                }
            } catch (AbsentInformationException e) {}
            ReferenceType decl = frame.location().declaringType();
            Field sf = findField(decl, name);
            if (sf != null && sf.isStatic()) return decl.getValue(sf);
            if (!frame.location().method().isStatic()) {
                ObjectReference self = frame.thisObject();
                if (self != null) {
                    Field f = findField(self.referenceType(), name);
                    if (f != null) return f.isStatic() ? f.declaringType().getValue(f) : self.getValue(f);
                }
            }
            throw err("Unknown name '" + name + "'");
        }
        Value member(Value v, String name) throws EvalError {
            if (v == null) throw err("Null reference");
            if (v instanceof ArrayReference a) {
                if (name.equals("length")) return vm.mirrorOf(a.length());
                throw err("Member '" + name + "' not found on array type " + a.referenceType().name());
            }
            if (v instanceof StringReference) {
                if (name.equals("length")) throw err("String length requires length() (method calls are not supported)");
                throw err("Member '" + name + "' not found on java.lang.String (method calls are not supported)");
            }
            if (v instanceof PrimitiveValue) throw err("Cannot access member '" + name + "' on primitive " + v.type().name());
            if (v instanceof ObjectReference o) {
                Field f = findField(o.referenceType(), name);
                if (f == null) {
                    if (name.equals("class")) throw err("Class literals are not supported");
                    throw err("Member '" + name + "' not found on " + o.referenceType().name());
                }
                return f.isStatic() ? f.declaringType().getValue(f) : o.getValue(f);
            }
            throw err("Cannot access member '" + name + "' on " + v.type().name());
        }
        int intIndex(Value idx) throws EvalError {
            idx = unbox(idx);
            if (idx instanceof IntegerValue iv) return iv.value();
            if (idx instanceof ShortValue sv) return sv.value();
            if (idx instanceof ByteValue bv) return bv.value();
            if (idx instanceof CharValue cv) return cv.value();
            if (idx instanceof LongValue lv) {
                if (lv.value() < Integer.MIN_VALUE || lv.value() > Integer.MAX_VALUE) throw err("Array index out of range");
                return (int) lv.value();
            }
            throw err("Array index must be an integer");
        }
        Value index(Value v, Value idx) throws EvalError {
            if (v == null) throw err("Null reference");
            int i = intIndex(idx);
            if (v instanceof ArrayReference a) {
                if (i < 0 || i >= a.length()) throw err("Array index out of bounds: index " + i + " for length " + a.length());
                return a.getValue(i);
            }
            throw err("Cannot index " + v.type().name());
        }
    }

    static Point[] parsePoints(String spec) {
        List<Point> out = new ArrayList<>();
        if (spec == null || spec.isEmpty()) return new Point[0];
        for (String entry : spec.split(";")) {
            if (entry.isEmpty()) continue;
            String cond = ""; boolean temp = false;
            int qm = entry.indexOf('?');
            String loc = qm >= 0 ? entry.substring(0, qm) : entry;
            if (qm >= 0) {
                for (String kv : entry.substring(qm + 1).split("&")) {
                    if (kv.startsWith("c=")) cond = URLDecoder.decode(kv.substring(2), StandardCharsets.UTF_8);
                    else if (kv.equals("t=1")) temp = true;
                }
            }
            int c = loc.lastIndexOf(':');
            if (c <= 0) continue;
            try { out.add(new Point(loc.substring(0, c), Integer.parseInt(loc.substring(c + 1)), cond.trim(), temp)); } catch (NumberFormatException e) {}
            if (out.size() >= 100) break;
        }
        return out.toArray(new Point[0]);
    }

    static void applyConfig(String[] c) throws Exception {
        String[] padded = new String[5];
        for (int i = 0; i < 5; i++) padded[i] = i < c.length && c[i] != null ? c[i] : "";
        stopOnEntry = "1".equals(padded[4]);
        watchList = padded[2].isEmpty() ? new String[0] : padded[2].split("\u001f");
        Point[] parsed = parsePoints(padded[1]);
        Set<String> tempKeys = new HashSet<>();
        for (Point p : parsed) if (p.temporary) tempKeys.add(p.key());
        firedTemp.retainAll(tempKeys);
        points = parsed;
        rebuildBreakpoints();
        selectThread(padded);
    }

    static void rebuildBreakpoints() throws Exception {
        requests.deleteAllBreakpoints();
        entryBp = null;
        bpPoints.clear();
        for (ReferenceType t : vm.allClasses()) {
            if (!t.isPrepared()) continue;
            try { addPoints(t); } catch (Exception e) {}
            if (stopOnEntry && !entryDone && t.name().equals(mainClass)) armEntry(t);
        }
    }

    /** Stop on entry: a one-shot breakpoint on the first executable line of the main class's main method. */
    static void armEntry(ReferenceType t) {
        if (entryBp != null || entryDone) return;
        try {
            for (Method m : t.methodsByName("main")) {
                List<Location> locs = m.allLineLocations();
                if (locs.isEmpty()) continue;
                BreakpointRequest r = requests.createBreakpointRequest(locs.get(0));
                r.enable();
                entryBp = r;
                return;
            }
        } catch (Exception e) {}
    }

    static void addPoints(ReferenceType t) throws Exception {
        String file;
        try { file = t.sourceName(); } catch (AbsentInformationException e) { return; }
        for (Point p : points) {
            if (!p.file.equals(file)) continue;
            if (p.temporary && firedTemp.contains(p.key())) continue;
            List<Location> locs;
            try { locs = t.locationsOfLine(p.line); } catch (AbsentInformationException e) { continue; }
            for (Location l : locs) {
                try {
                    BreakpointRequest r = requests.createBreakpointRequest(l);
                    r.enable();
                    bpPoints.put(r, p);
                } catch (Exception e) {}
            }
        }
    }

    static StackFrame firstUserFrame(ThreadReference t) {
        try {
            for (int i = 0; i < t.frameCount(); i++) {
                StackFrame f = t.frame(i);
                if (!isSystem(f.location().declaringType().name())) return f;
            }
            return t.frameCount() > 0 ? t.frame(0) : null;
        } catch (Exception e) { return null; }
    }

    static boolean hasUserFrame(ThreadReference t) {
        try {
            for (int i = 0; i < Math.min(t.frameCount(), 10); i++)
                if (!isSystem(t.frame(i).location().declaringType().name())) return true;
        } catch (Exception e) {}
        return false;
    }

    static ThreadReference choosePauseThread() {
        List<ThreadReference> all = vm.allThreads();
        for (ThreadReference t : all) { try { if (!t.isCollected() && "main".equals(t.name()) && hasUserFrame(t)) return t; } catch (Exception e) {} }
        for (ThreadReference t : all) { try { if (!t.isCollected() && hasUserFrame(t)) return t; } catch (Exception e) {} }
        for (ThreadReference t : all) { try { if (!t.isCollected()) return t; } catch (Exception e) {} }
        return null;
    }

    static ThreadReference findThread(String id) {
        try {
            long want = Long.parseLong(id);
            for (ThreadReference t : vm.allThreads()) {
                try { if (t.uniqueID() == want) return t; } catch (Exception e) {}
            }
        } catch (NumberFormatException e) {}
        return null;
    }

    static void selectThread(String[] c) {
        String spec = c.length > 3 ? c[3] : "";
        if (spec == null || spec.isEmpty()) { selectedThread = null; return; }
        ThreadReference t = findThread(spec);
        try { selectedThread = t != null && t.isSuspended() ? t : null; } catch (Exception e) { selectedThread = null; }
    }

    static Boolean evalCondition(ThreadReference bt, Point pt) {
        StackFrame top = firstUserFrame(bt);
        try {
            Value v = Evaluator.eval(top, bt, pt.condition);
            if (v instanceof BooleanValue b) return b.value();
            Value u = Evaluator.unbox(v);
            if (u instanceof BooleanValue b) return b.value();
            message("Breakpoint condition at " + pt.file + ":" + pt.line + " did not evaluate to a boolean");
            return true;
        } catch (EvalError e) {
            message("Breakpoint condition at " + pt.file + ":" + pt.line + ": " + e.getMessage());
            return true;
        } catch (Exception e) {
            message("Breakpoint condition at " + pt.file + ":" + pt.line + ": " + Evaluator.message(e));
            return true;
        }
    }

    static void report(ThreadReference thread, String reason) throws Exception {
        List<String> stack = new ArrayList<>(), seen = new ArrayList<>(), threads = new ArrayList<>();
        ThreadReference shown = thread;
        if (selectedThread != null) {
            try { if (selectedThread.isSuspended() && !selectedThread.isCollected()) shown = selectedThread; } catch (Exception e) {}
        }
        for (int i = 0; i < Math.min(shown.frameCount(), 50); i++) {
            StackFrame f = shown.frame(i);
            Location at = f.location();
            String file;
            try { file = at.sourceName(); } catch (AbsentInformationException e) { continue; }
            if (isSystem(at.declaringType().name())) continue;
            List<String> vars = new ArrayList<>();
            try { for (LocalVariable l : f.visibleVariables()) vars.add(var(l.name(), f.getValue(l), "local", 2)); }
            catch (AbsentInformationException e) {}
            if (f.thisObject() != null) vars.add(var("this", f.thisObject(), "local", 2));
            for (Field s : at.declaringType().fields())
                if (s.isStatic()) vars.add(var(s.name(), at.declaringType().getValue(s), "static", 2));
            stack.add("{\"name\":" + q(at.method().name()) + ",\"file\":" + q(file) + ",\"line\":" + at.lineNumber() + ",\"vars\":[" + String.join(",", vars) + "]}");
        }
        for (ThreadReference t : vm.allThreads()) {
            if (threads.size() >= 60) break;
            try {
                if (t.isCollected()) continue;
                threads.add("{\"id\":" + t.uniqueID() + ",\"name\":" + q(t.name()) + ",\"suspended\":" + t.isSuspended() + ",\"current\":" + (t == shown) + "}");
            } catch (Exception e) {}
        }
        StackFrame top = firstUserFrame(shown);
        for (String w : watchList) {
            try { seen.add(var(w, Evaluator.eval(top, shown, w), "watch", 2)); }
            catch (EvalError e) { seen.add("{\"name\":" + q(w) + ",\"value\":" + q("Cannot evaluate: " + e.getMessage()) + "}"); }
            catch (Exception e) { seen.add("{\"name\":" + q(w) + ",\"value\":" + q("Cannot evaluate: " + Evaluator.message(e)) + "}"); }
        }
        long shownId = -1;
        try { shownId = shown.uniqueID(); } catch (Exception e) {}
        emit("{\"event\":\"stopped\",\"reason\":" + q(reason) + ",\"thread\":" + shownId + ",\"threads\":[" + String.join(",", threads)
            + "],\"stack\":[" + String.join(",", stack) + "],\"watches\":[" + String.join(",", seen) + "]}");
    }

    static void createStep(ThreadReference thread, int depth) throws Exception {
        requests.deleteEventRequests(requests.stepRequests());
        StepRequest step = requests.createStepRequest(thread, StepRequest.STEP_LINE, depth);
        for (String skip : new String[] {"java.*", "jdk.*", "sun.*"}) step.addClassExclusionFilter(skip);
        step.addCountFilter(1);
        step.enable();
    }

    static int stepDepth(String cmd) { return cmd.equals("step") ? StepRequest.STEP_INTO : cmd.equals("next") ? StepRequest.STEP_OVER : cmd.equals("out") ? StepRequest.STEP_OUT : 0; }

    static String[] drain(String[] cmd) {
        String[] latest = cmd;
        for (String[] next = cmds.poll(); next != null; next = cmds.poll()) latest = next;
        return latest;
    }

    static Thread pump(InputStream from, OutputStream to) {
        Thread t = new Thread(() -> { try { from.transferTo(to); to.flush(); } catch (IOException e) {} });
        t.start();
        return t;
    }

    public static void main(String[] args) throws Exception {
        mainClass = args[0];
        var launcher = Bootstrap.virtualMachineManager().defaultConnector();
        var options = launcher.defaultArguments();
        options.get("main").setValue(args[0]);
        options.get("options").setValue("-Xmx128m -XX:+UseSerialGC -XX:ActiveProcessorCount=1 -cp " + args[1]);
        vm = launcher.launch(options);
        Process p = vm.process();
        Thread out = pump(p.getInputStream(), System.out), err = pump(p.getErrorStream(), System.err);
        try (OutputStream stdin = p.getOutputStream()) { Files.copy(Path.of("stdin.txt"), stdin); }
        catch (IOException e) {}
        requests = vm.eventRequestManager();
        ClassPrepareRequest prepare = requests.createClassPrepareRequest();
        for (String skip : new String[] {"java.*", "jdk.*", "sun.*"}) prepare.addClassExclusionFilter(skip);
        prepare.enable();
        requests.createExceptionRequest(null, false, true).enable();
        String first = in.readLine();
        if (first == null) { vm.exit(1); System.exit(1); }
        applyConfig(first.split("\t", -1));
        // Reader thread: commands arrive while the target is running (pause) or stopped (continue/step/evaluate/thread).
        Thread reader = new Thread(() -> {
            try {
                String line;
                while ((line = in.readLine()) != null) cmds.put(line.split("\t", -1));
            } catch (Exception e) {}
            try { vm.exit(1); } catch (Exception e) {}
            System.exit(1);
        });
        reader.setDaemon(true);
        reader.start();
        try {
            String[] pendingPause = null;
            while (true) {
                EventSet set = null;
                try { set = vm.eventQueue().remove(50); } catch (InterruptedException ie) {}
                String[] cmd = cmds.poll();
                if (cmd != null) cmd = drain(cmd);
                // A pause that arrives while startup ClassPrepare events are still draining must be kept, not dropped.
                if (cmd != null && cmd[0].equals("pause")) pendingPause = cmd;
                if (set == null) {
                    if (pendingPause != null) {
                        String[] pc = pendingPause;
                        pendingPause = null;
                        vm.suspend();
                        applyConfig(pc);
                        ThreadReference t = choosePauseThread();
                        if (t != null) {
                            selectedThread = null;
                            report(t, "paused");
                            while (true) {
                                String[] c = cmds.take();
                                if (c[0].equals("pause")) c = drain(c);
                                applyConfig(c);
                                String name = c[0];
                                if (name.equals("evaluate") || name.equals("thread") || name.equals("pause")) {
                                    selectThread(c);
                                    report(t, "paused");
                                    continue;
                                }
                                selectThread(c);
                                int depth = stepDepth(name);
                                if (depth != 0) createStep(t, depth);
                                vm.resume();
                                break;
                            }
                        } else vm.resume();
                    }
                    continue;
                }
                ThreadReference stopThread = null;
                String stopReason = null;
                for (Event e : set) {
                    if (e instanceof ClassPrepareEvent cp) {
                        try { addPoints(cp.referenceType()); } catch (Exception ex) {}
                        if (stopOnEntry && !entryDone && cp.referenceType().name().equals(mainClass)) armEntry(cp.referenceType());
                    } else if (e instanceof BreakpointEvent b) {
                        if (b.request() == entryBp) {
                            entryDone = true; entryBp = null;
                            try { requests.deleteEventRequest(b.request()); } catch (Exception ex) {}
                            if (stopThread == null) { stopThread = b.thread(); stopReason = "entry"; }
                            continue;
                        }
                        Point pt = bpPoints.get(b.request());
                        boolean skip = false;
                        if (pt != null) {
                            if (!pt.condition.isEmpty()) {
                                Boolean ok = evalCondition(b.thread(), pt);
                                if (ok != null && !ok) skip = true;
                            }
                            if (!skip && pt.temporary) {
                                firedTemp.add(pt.key());
                                try { requests.deleteEventRequest(b.request()); } catch (Exception ex) {}
                                bpPoints.remove(b.request());
                            }
                        }
                        if (!skip) { stopThread = b.thread(); stopReason = "breakpoint"; }
                    } else if (e instanceof StepEvent s) {
                        if (stopThread == null) { stopThread = s.thread(); stopReason = "step"; }
                    } else if (e instanceof ExceptionEvent x) {
                        stopThread = x.thread(); stopReason = "exception: " + x.exception().referenceType().name();
                    }
                }
                if (stopThread != null) {
                    pendingPause = null;
                    requests.deleteEventRequests(requests.stepRequests());
                    selectedThread = null;
                    report(stopThread, stopReason);
                    while (true) {
                        String[] c = cmds.take();
                        if (c[0].equals("pause")) { c = drain(c); c[0] = "evaluate"; }
                        applyConfig(c);
                        String name = c[0];
                        if (name.equals("evaluate") || name.equals("thread")) {
                            selectThread(c);
                            report(stopThread, stopReason);
                            continue;
                        }
                        selectThread(c);
                        int depth = stepDepth(name);
                        if (depth != 0) createStep(stopThread, depth);
                        break;
                    }
                }
                set.resume();
            }
        } catch (VMDisconnectedException e) {
            p.waitFor();
            out.join();
            err.join();
            emit("{\"event\":\"exit\",\"code\":" + p.exitValue() + "}");
        }
    }
}
