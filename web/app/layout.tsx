import './globals.css';

export const metadata = {
  title: 'UNCODE — code, run, debug',
  description: 'A minimal self-contained IDE: write C, Python, Java or JavaScript, then run, debug and use a terminal inside one local app.',
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="bg-slate-950 text-slate-100 antialiased">{children}</body>
    </html>
  );
}
