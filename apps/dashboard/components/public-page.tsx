import { Circuit } from '@/components/site/circuit';

/** Frame for public pages: a title over moving circuit lines, then the content. */
export function PublicPage({
  label,
  title,
  intro,
  children,
  width = 'max-w-[1120px]',
}: {
  label: string;
  title: string;
  intro?: React.ReactNode;
  children: React.ReactNode;
  width?: string;
}) {
  return (
    <main className="relative min-h-[70vh] overflow-hidden">
      <Circuit className="top-0 right-0 h-[360px] w-full max-w-[900px]" />
      <div className={`relative mx-auto ${width} px-5 pt-14 pb-24 sm:pt-20`}>
        <p className="hud-label">{label}</p>
        <h1 className="mt-3 max-w-3xl text-[40px] leading-[1.06] sm:text-[56px]">{title}</h1>
        {intro ? (
          <div className="mt-5 max-w-[62ch] text-[17px] leading-relaxed text-[var(--l-dim)]">
            {intro}
          </div>
        ) : null}
        <div className="mt-12">{children}</div>
      </div>
    </main>
  );
}

/** A small stat tile for public pages. */
export function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="panel p-5">
      <p className="text-sm text-[var(--l-dim)]">{label}</p>
      <p className="mt-2 font-[family-name:var(--font-display)] text-[32px] leading-tight font-[350] text-[var(--l-text)] tabular-nums">
        {value}
      </p>
      {hint ? <p className="mt-1.5 text-[13px] text-[var(--l-dim)]">{hint}</p> : null}
    </div>
  );
}
