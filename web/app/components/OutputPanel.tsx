'use client';
import { STATUS_STYLE, statusLabel, type RunResult } from '../lib';

export default function OutputPanel({ result, busy }: { result: RunResult | null; busy: 'run' | 'compile' | null }) {
  if (busy) {
    return (
      <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400" role="status">
        <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />
        {busy === 'compile' ? 'Compiling in the Docker worker…' : 'Running in the Docker worker…'}
      </div>
    );
  }
  if (!result) {
    return (
      <p className="text-sm text-slate-500 dark:text-slate-400">
        Press <b>Run</b> to execute your code in the sandboxed Docker worker, or <b>Compile</b> to check it without running.
      </p>
    );
  }
  if (result.error) {
    return (
      <div role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-700 dark:text-rose-300">
        {result.error}
      </div>
    );
  }
  const status = result.status ?? 'system_error';
  const failed = status === 'compile_error' || status === 'runtime_error';
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wide ${STATUS_STYLE[status] ?? STATUS_STYLE.system_error}`}>
          {statusLabel(status)}
        </span>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          {result.stage} stage
          {result.exitCode !== null && result.exitCode !== undefined ? ` · exit code ${result.exitCode}` : ''}
          {typeof result.ms === 'number' ? ` · ${result.ms} ms` : ''}
        </span>
      </div>
      {result.stdout ? (
        <div>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Standard output</h3>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-[13px] dark:border-slate-800 dark:bg-slate-900">{result.stdout}</pre>
        </div>
      ) : status === 'success' && result.stage === 'compile' && !result.stderr ? (
        <p className="text-sm text-emerald-700 dark:text-emerald-300">Compiled successfully with no errors.</p>
      ) : null}
      {result.stderr ? (
        <div>
          <h3 className={`mb-1 text-xs font-semibold uppercase tracking-wide ${failed ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600 dark:text-amber-400'}`}>
            {result.stage === 'compile' ? 'Compiler messages' : failed ? 'Error output' : 'Warnings'}
          </h3>
          <pre className={`max-h-40 overflow-auto whitespace-pre-wrap rounded-md border p-3 font-mono text-[13px] ${failed ? 'border-rose-500/30 bg-rose-500/5 text-rose-700 dark:text-rose-300' : 'border-amber-500/30 bg-amber-500/5 text-amber-800 dark:text-amber-300'}`}>{result.stderr}</pre>
        </div>
      ) : null}
      {!result.stdout && !result.stderr && !(status === 'success' && result.stage === 'compile') && (
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {status === 'success' ? 'Finished successfully with no output.' : `Program ${statusLabel(status)}${result.exitCode !== null && result.exitCode !== undefined ? ` (exit code ${result.exitCode})` : ''} with no output.`}
        </p>
      )}
    </div>
  );
}
