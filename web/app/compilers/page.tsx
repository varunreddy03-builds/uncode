'use client';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Header from '../components/Header';
import { authHeaders } from '../lib';

type Check = {
  id: string;
  kind: 'compiler' | 'debugger' | 'language-server';
  name: string;
  version: string | null;
  installed: boolean;
  verified: boolean;
  detail: string;
  platform: string;
};
type ToolInfo = {
  id: string;
  group: string;
  name: string;
  role: string;
  kind: 'compiler' | 'runtime';
  version: string | null;
  path: string | null;
  paths: { name: string; path: string }[];
  installed: boolean;
  verified: boolean;
  detail: string;
  install: string;
  probe: { compile: string; run: string; expect: string } | null;
};
type WorkerImage = { image: string; docker: boolean; id: string | null; created: string | null; sizeBytes: number | null; detail: string };
type Toolchains = { worker: WorkerImage; tools: ToolInfo[]; groups: { id: string; title: string }[]; policy: string };
type Report = { checkedAt: string; workerImage: string; checks: Check[]; toolchains?: Toolchains };

function StatusBadge({ tone, children }: { tone: 'ok' | 'warn' | 'bad'; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold uppercase tracking-wide ${tone === 'ok'
      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
      : tone === 'warn' ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300'
      : 'border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300'}`}>
      {children}
    </span>
  );
}

function ToolCard({ t }: { t: ToolInfo }) {
  const tone = t.installed && t.verified ? 'ok' : t.installed ? 'warn' : 'bad';
  return (
    <li data-tool={t.id} className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-semibold">{t.name}</h4>
          <p className="text-xs text-slate-500 dark:text-slate-400">{t.role}</p>
        </div>
        <StatusBadge tone={tone}>{tone === 'ok' ? 'Verified' : tone === 'warn' ? 'Installed — not verified' : 'Missing'}</StatusBadge>
      </div>
      <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-[9rem_1fr]">
        <dt className="text-slate-500 dark:text-slate-400">Version</dt>
        <dd className="break-all font-mono text-[13px]">{t.version ?? '—'}</dd>
        <dt className="text-slate-500 dark:text-slate-400">{t.paths.length > 1 ? 'Binaries' : 'Binary path'}</dt>
        <dd className="space-y-0.5 font-mono text-[13px]">
          {t.paths.length ? t.paths.map(p => <div key={p.name} className="break-all">{p.name}: {p.path}</div>) : '—'}
        </dd>
        <dt className="text-slate-500 dark:text-slate-400">Verified by real compile + run</dt>
        <dd>{t.verified ? 'Yes' : 'No'}</dd>
        {t.detail && <>
          <dt className="text-slate-500 dark:text-slate-400">Check detail</dt>
          <dd className="whitespace-pre-wrap font-mono text-[13px]">{t.detail}</dd>
        </>}
        {t.probe && <>
          <dt className="text-slate-500 dark:text-slate-400">Probe commands</dt>
          <dd className="space-y-0.5 break-all font-mono text-[12px] text-slate-600 dark:text-slate-300">
            <div>compile: {t.probe.compile}</div>
            <div>run: {t.probe.run}</div>
          </dd>
        </>}
      </dl>
      {!t.installed && t.install && (
        <p data-install-instructions={t.id} className="mt-2 rounded-md border border-rose-500/30 bg-rose-500/10 p-2 text-sm text-rose-800 dark:text-rose-200">
          <span className="font-semibold">How to install: </span>{t.install}
        </p>
      )}
    </li>
  );
}

export default function Compilers() {
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const check = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await fetch('/api/compilers', { headers: authHeaders() });
      const text = await r.text();
      let body: any;
      try { body = JSON.parse(text); } catch { throw new Error(`Unexpected response from the runner (HTTP ${r.status}).`); }
      if (!r.ok || !Array.isArray(body?.checks)) throw new Error(body?.error ?? `The runner could not complete the check (HTTP ${r.status}).`);
      setReport(body);
    } catch (e: any) {
      setError(e?.message === 'Failed to fetch'
        ? 'Cannot reach the UNCODE runner. Start it with start.ps1 / start.sh, or run "npm start" in the runner folder.'
        : (e?.message ?? 'Cannot reach the UNCODE runner.'));
    }
    setLoading(false);
  }, []);

  useEffect(() => { check(); }, [check]);

  const compilers = report?.checks.filter(c => c.kind === 'compiler') ?? [];
  const debuggers = report?.checks.filter(c => c.kind === 'debugger') ?? [];
  const languageServers = report?.checks.filter(c => c.kind === 'language-server') ?? [];
  const okCount = report?.checks.filter(c => c.installed && c.verified).length ?? 0;

  const Card = ({ c }: { c: Check }) => {
    const ok = c.installed && c.verified;
    return (
      <li className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{c.name}</h3>
          <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold uppercase tracking-wide ${ok
            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
            : c.installed ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300'
            : 'border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300'}`}>
            {ok ? 'Verified' : c.installed ? 'Installed — not verified' : 'Missing'}
          </span>
        </div>
        <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-[8rem_1fr]">
          <dt className="text-slate-500 dark:text-slate-400">Version</dt>
          <dd className="break-all font-mono text-[13px]">{c.version ?? '—'}</dd>
          <dt className="text-slate-500 dark:text-slate-400">Installed</dt>
          <dd>{c.installed ? 'Yes' : 'No'}</dd>
          <dt className="text-slate-500 dark:text-slate-400">{c.kind === 'language-server' ? 'Verified by live session' : 'Verified by execution'}</dt>
          <dd>{c.verified ? 'Yes' : 'No'}</dd>
          <dt className="text-slate-500 dark:text-slate-400">Platform</dt>
          <dd>{c.platform}</dd>
          {c.detail && <>
            <dt className="text-slate-500 dark:text-slate-400">Check detail</dt>
            <dd className="whitespace-pre-wrap font-mono text-[13px]">{c.detail}</dd>
          </>}
        </dl>
      </li>
    );
  };

  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main className="mx-auto w-full max-w-3xl flex-1 space-y-6 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Compilers, debuggers &amp; language servers</h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Every check compiles and runs a real probe program, starts a real debug session, or opens a live language server session inside the Docker worker container — nothing is read from the host machine.
            </p>
          </div>
          <button type="button" onClick={check} disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800">
            {loading ? 'Checking…' : 'Re-check dependencies'}
          </button>
        </div>

        {loading && (
          <div role="status" className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-sky-500 border-t-transparent" aria-hidden />
            Running checks in the Docker worker container (detecting and verifying every compiler and runtime — GCC, Clang, G++, Clang++, Python, OpenJDK 21 and 25, Node.js — compiling samples for each compiler, starting a real debug session for GDB (C and C++), bdb, JDI and the Node.js inspector, and starting each language server — clangd, pylsp, Eclipse JDT LS and the TypeScript language server — for a hover probe). This can take up to two minutes.
          </div>
        )}

        {!loading && error && (
          <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-700 dark:text-rose-300">
            <p className="font-semibold">Dependency check failed</p>
            <p className="mt-1">{error}</p>
            <button type="button" onClick={check} className="mt-3 rounded-md border border-rose-500/50 px-3 py-1.5 font-medium hover:bg-rose-500/10">Try again</button>
          </div>
        )}

        {!loading && report && (
          <>
            <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900">
              <p>
                <span className="font-semibold">{okCount} of {report.checks.length}</span> checks verified in worker image <span className="font-mono">{report.workerImage}</span>.
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Last checked: {new Date(report.checkedAt).toLocaleString()}</p>
            </div>

            {report.toolchains && (
              <section aria-labelledby="manager-heading" className="space-y-3">
                <div>
                  <h2 id="manager-heading" className="text-lg font-semibold">Compiler &amp; runtime manager</h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{report.toolchains.policy}</p>
                </div>
                <div data-testid="worker-image" className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-semibold">Worker image <span className="font-mono">{report.toolchains.worker.image}</span></h3>
                    <StatusBadge tone={report.toolchains.worker.id ? 'ok' : 'bad'}>
                      {report.toolchains.worker.id ? 'Image present' : report.toolchains.worker.docker ? 'Image not built' : 'Docker unavailable'}
                    </StatusBadge>
                  </div>
                  <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-[9rem_1fr]">
                    <dt className="text-slate-500 dark:text-slate-400">Image ID</dt>
                    <dd className="break-all font-mono text-[13px]">{report.toolchains.worker.id ?? '—'}</dd>
                    <dt className="text-slate-500 dark:text-slate-400">Built</dt>
                    <dd>{report.toolchains.worker.created ? new Date(report.toolchains.worker.created).toLocaleString() : '—'}</dd>
                    <dt className="text-slate-500 dark:text-slate-400">Size</dt>
                    <dd>{report.toolchains.worker.sizeBytes ? `${(report.toolchains.worker.sizeBytes / 1e9).toFixed(2)} GB` : '—'}</dd>
                    {report.toolchains.worker.detail && <>
                      <dt className="text-slate-500 dark:text-slate-400">Detail</dt>
                      <dd className="font-mono text-[13px] text-rose-700 dark:text-rose-300">{report.toolchains.worker.detail}</dd>
                    </>}
                  </dl>
                </div>
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {report.toolchains.groups.map(g => {
                    const tools = report.toolchains!.tools.filter(t => t.group === g.id);
                    return (
                      <div key={g.id} data-toolchain-group={g.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                        <h3 className="mb-2 font-semibold">{g.title}</h3>
                        <ul className="space-y-2">{tools.map(t => <ToolCard key={t.id} t={t} />)}</ul>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            <section aria-labelledby="compilers-heading">
              <h2 id="compilers-heading" className="mb-2 text-lg font-semibold">Compilers &amp; runtimes</h2>
              <ul className="space-y-2">{compilers.map(c => <Card key={c.id} c={c} />)}</ul>
            </section>

            <section aria-labelledby="debuggers-heading">
              <h2 id="debuggers-heading" className="mb-2 text-lg font-semibold">Debuggers</h2>
              <ul className="space-y-2">{debuggers.map(c => <Card key={c.id} c={c} />)}</ul>
            </section>

            <section aria-labelledby="lsp-heading">
              <h2 id="lsp-heading" className="mb-2 text-lg font-semibold">Language servers</h2>
              <ul className="space-y-2">{languageServers.map(c => <Card key={c.id} c={c} />)}</ul>
              <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
                Editor code intelligence (autocomplete, hover, go to definition, references, rename, signature help, diagnostics, code actions, formatting and symbol search) is provided by these servers in the editor. If a server fails to start, the editor shows “Language server unavailable” for that language and does not pretend that intelligence is working.
              </p>
            </section>
          </>
        )}

        <section className="rounded-lg border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900" aria-labelledby="install-heading">
          <h2 id="install-heading" className="text-lg font-semibold">Installation</h2>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-slate-700 dark:text-slate-300">
            <li>Install Docker Desktop (Windows/macOS) or Docker Engine (Linux) and start it.</li>
            <li>Run <span className="font-mono">setup.ps1</span> (Windows) or <span className="font-mono">sh setup.sh</span> (Linux/macOS) in the UNCODE folder. It checks dependencies, builds the <span className="font-mono">uncode-worker</span> image and runs the test suite.</li>
            <li>Start UNCODE with <span className="font-mono">start.ps1</span> or <span className="font-mono">sh start.sh</span>, then press <b>Re-check dependencies</b>.</li>
          </ol>
          <p className="mt-2 text-slate-500 dark:text-slate-400">
            The worker image is built from <span className="font-mono">runner/Dockerfile</span> and contains GCC, G++, GDB, Clang, clangd, Python&nbsp;3 with pylsp, OpenJDK (21 and 25), Eclipse JDT LS, Node.js and the TypeScript language server. If you change the Dockerfile, rebuild it with <span className="font-mono">docker build -t uncode-worker runner</span>.
          </p>
        </section>
      </main>
    </div>
  );
}
