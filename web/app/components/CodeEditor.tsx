'use client';
import { useEffect, useState } from 'react';
import Editor, { loader, type OnMount } from '@monaco-editor/react';

let ready: Promise<void> | null = null;

function createWorker(label: string) {
  // Bundlers turn each new URL(...) into a self-hosted worker chunk; nothing is fetched from a CDN.
  const opts = { type: 'module' as const, name: label };
  switch (label) {
    case 'json':
      return new Worker(new URL('monaco-editor/esm/vs/language/json/json.worker.js', import.meta.url), opts);
    case 'css': case 'scss': case 'less':
      return new Worker(new URL('monaco-editor/esm/vs/language/css/css.worker.js', import.meta.url), opts);
    case 'html': case 'handlebars': case 'razor':
      return new Worker(new URL('monaco-editor/esm/vs/language/html/html.worker.js', import.meta.url), opts);
    case 'typescript': case 'javascript':
      return new Worker(new URL('monaco-editor/esm/vs/language/typescript/ts.worker.js', import.meta.url), opts);
    default:
      return new Worker(new URL('monaco-editor/esm/vs/editor/editor.worker.js', import.meta.url), opts);
  }
}

function loadMonaco() {
  if (!ready) {
    ready = import('monaco-editor').then(m => {
      (window as any).MonacoEnvironment = { getWorker: (_id: string, label: string) => createWorker(label) };
      // The real TypeScript language server answers JS/TS intelligence. Monaco's bundled TS mode registers
      // its own providers the first time a JS/TS model is created, so switch them off before any model exists.
      const ts = m.languages.typescript;
      const off: Record<string, boolean> = {
        completionItems: false, hovers: false, documentSymbols: false, definitions: false, references: false, documentHighlights: false,
        rename: false, colors: false, foldingRanges: false, diagnostics: false, selectionRanges: false, documentFormattingEdits: false,
        documentRangeFormattingEdits: false, signatureHelp: false, onTypeFormattingEdits: false, codeActions: false, inlayHints: false,
      };
      ts.javascriptDefaults.setModeConfiguration(off);
      ts.typescriptDefaults.setModeConfiguration(off);
      ts.javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: true });
      loader.config({ monaco: m as any });
    });
  }
  return ready;
}

export default function CodeEditor({ language, value, theme, onChange, readOnly = false, options, onMount, path, keepCurrentModel = false }: {
  language: string;
  value: string;
  theme: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  path?: string;
  keepCurrentModel?: boolean;
  options?: any;
  onMount?: OnMount;
}) {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    let alive = true;
    loadMonaco().then(() => { if (alive) setState('ready'); }, () => { if (alive) setState('error'); });
    return () => { alive = false; };
  }, []);

  if (state === 'error') {
    return <div role="alert" className="flex h-full w-full items-center justify-center p-4 text-sm text-rose-600 dark:text-rose-400">The code editor failed to load. Reload the page to try again.</div>;
  }
  if (state === 'loading') {
    return <div role="status" className="flex h-full w-full items-center justify-center text-sm text-slate-500 dark:text-slate-400">Loading editor…</div>;
  }
  return (
    <Editor
      path={path}
      keepCurrentModel={keepCurrentModel}
      language={language}
      theme={theme}
      value={value}
      onChange={v => onChange?.(v ?? '')}
      onMount={onMount}
      options={{
        automaticLayout: true,
        minimap: { enabled: false },
        fontSize: 14,
        tabSize: 4,
        scrollBeyondLastLine: false,
        readOnly,
        ...options,
      }}
    />
  );
}
