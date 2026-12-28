import './globals.css';

export const metadata = {
  title: 'UNCODE — local-first IDE: editor, terminal, runner and debugger',
  description: 'Local-first development environment: project dashboard, file explorer and editor, interactive terminal, multi-language runner and debugger powered by sandboxed Docker workers.',
};

const themeScript = `try{if(localStorage.getItem('uncode-theme')==='light'){document.documentElement.classList.remove('dark')}else{document.documentElement.classList.add('dark')}}catch(e){document.documentElement.classList.add('dark')}`;

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="bg-slate-50 text-slate-900 antialiased dark:bg-slate-950 dark:text-slate-100">
        {children}
      </body>
    </html>
  );
}
