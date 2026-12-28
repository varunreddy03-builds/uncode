// Turns compiler / syntax-checker output from the runner into structured problems that the editor
// can highlight with Monaco markers and list in the Problems panel. Only diagnostics that point at
// a file in the open project are kept; toolchain noise and system headers are ignored.
export type Diagnostic = { file: string; line: number; column?: number; severity: 'error' | 'warning'; message: string };

const MAX_PROBLEMS = 100;

/** Normalises a compiler-reported path (container path or relative) to a project file name. */
function projectFile(raw: string, known: Set<string>): string | null {
  let p = raw.trim();
  if (p.startsWith('/w/')) p = p.slice(3);
  p = p.replace(/^\.\//, '');
  return known.has(p) ? p : null;
}

export function parseDiagnostics(text: string, files: string[]): Diagnostic[] {
  const known = new Set(files);
  const out: Diagnostic[] = [];
  if (!text) return out;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const push = (rawFile: string, line: number, column: number | undefined, severity: 'error' | 'warning', message: string) => {
    const file = projectFile(rawFile, known);
    if (!file || !Number.isInteger(line) || line < 1 || out.length >= MAX_PROBLEMS) return;
    const d: Diagnostic = { file, line, severity, message: message.trim().slice(0, 300) || (severity === 'error' ? 'Compile error' : 'Warning') };
    if (column && column >= 1) d.column = column;
    out.push(d);
  };

  // GCC, G++ and javac: "path:line:col: error: message" or "path:line: error: message".
  const cli = /^([^\s:][^:]*?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning):\s*(.+)$/;
  let matched = false;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(cli);
    if (m) {
      matched = true;
      push(m[1], Number(m[2]), m[3] ? Number(m[3]) : undefined, m[4] === 'warning' ? 'warning' : 'error', m[5]);
      continue;
    }
    // Python compile(): File "src/main.py", line 2 ... followed by "SyntaxError: invalid syntax".
    const py = lines[i].match(/^\s*File "([^"]+)", line (\d+)/);
    if (py) {
      for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
        const e = lines[j].match(/^\s*([A-Za-z_]*(?:Error|Exception)):\s*(.*)$/);
        if (e) {
          matched = true;
          push(py[1], Number(py[2]), undefined, 'error', `${e[1]}: ${e[2]}`);
          break;
        }
      }
    }
  }
  if (matched) return out;

  // Node.js syntax check:
  //   /w/src/main.js:2
  //   const b = ;
  //             ^
  //   SyntaxError: Unexpected token ';'
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^(\/[^\s:]+|\S+):(\d+)$/);
    if (!h) continue;
    const caret = lines[i + 2] ?? '';
    const col = caret.indexOf('^');
    for (let j = i + 2; j < Math.min(lines.length, i + 8); j++) {
      const e = lines[j].match(/^([A-Za-z_]*Error):\s*(.+)$/);
      if (e) {
        push(h[1], Number(h[2]), col >= 0 ? col + 1 : undefined, 'error', `${e[1]}: ${e[2]}`);
        return out;
      }
    }
  }
  return out;
}
