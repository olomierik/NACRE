import { AppShell } from '@/components/app-shell';

/** Shell for public pages: sidebar, dark landing style, a label, title and intro. */
export function PublicPage({
  label,
  title,
  intro,
  children,
  width = 'max-w-6xl',
}: {
  label: string;
  title: string;
  intro?: React.ReactNode;
  children: React.ReactNode;
  width?: string;
}) {
  return (
    <AppShell>
      <div className="landing min-h-screen">
        <main className={`mx-auto ${width} px-6 py-10`}>
          <p className="hud-label">{label}</p>
          <h1 className="mt-2 text-3xl font-semibold">{title}</h1>
          {intro ? <div className="mt-2 max-w-3xl text-[var(--l-dim)]">{intro}</div> : null}
          <div className="mt-8">{children}</div>
        </main>
      </div>
    </AppShell>
  );
}

/** A small stat tile for public pages. */
export function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="panel p-5">
      <p className="hud-label">{label}</p>
      <p className="mt-2 font-mono text-3xl text-[var(--l-text)] tabular-nums">{value}</p>
      {hint ? <p className="mt-1 text-xs text-[var(--l-dim)]">{hint}</p> : null}
    </div>
  );
}
