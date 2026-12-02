'use client';

import { CopyButton } from '@/components/copy-button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { tokenizeLine, type TokenKind } from '@/lib/highlight';
import { cn } from '@/lib/utils';

const KIND_CLASS: Record<TokenKind, string> = {
  plain: 'text-foreground/90',
  string: 'text-nacre-aqua',
  comment: 'text-muted-foreground/70 italic',
  keyword: 'text-nacre-lilac',
  number: 'text-nacre-rose',
  punct: 'text-muted-foreground',
};

export interface Snippet {
  id: string;
  label: string;
  code: string;
  /** 1-based line numbers to highlight as "changed". */
  highlight?: number[];
}

function Code({ snippet }: { snippet: Snippet }) {
  const lines = snippet.code.split('\n');
  return (
    <pre className="overflow-x-auto py-4 font-mono text-[13px] leading-6">
      <code>
        {lines.map((line, i) => {
          const changed = snippet.highlight?.includes(i + 1) ?? false;
          return (
            <span
              key={i}
              className={cn(
                'block border-l-2 pr-6 pl-4',
                changed ? 'border-nacre-aqua/80 bg-nacre-aqua/[0.06]' : 'border-transparent',
              )}
            >
              <span className="mr-4 inline-block w-4 text-right text-muted-foreground/40 select-none">
                {i + 1}
              </span>
              {tokenizeLine(line).map((t, j) => (
                <span key={j} className={KIND_CLASS[t.kind]}>
                  {t.text}
                </span>
              ))}
              {line === '' && ' '}
            </span>
          );
        })}
      </code>
    </pre>
  );
}

export function CodeWindow({ snippets, className }: { snippets: Snippet[]; className?: string }) {
  const first = snippets[0];
  if (!first) return null;
  return (
    <Tabs
      defaultValue={first.id}
      className={cn(
        'overflow-hidden rounded-xl border border-white/10 bg-[oklch(0.16_0.007_265)] shadow-[0_30px_80px_-30px_rgba(0,0,0,0.8)]',
        className,
      )}
    >
      <div className="flex items-center justify-between border-b border-white/[0.07] px-3 py-2">
        <div className="flex items-center gap-3">
          <div className="flex gap-1.5 pl-1" aria-hidden>
            <span className="size-2.5 rounded-full bg-white/10" />
            <span className="size-2.5 rounded-full bg-white/10" />
            <span className="size-2.5 rounded-full bg-white/10" />
          </div>
          <TabsList aria-label="Language">
            {snippets.map((s) => (
              <TabsTrigger key={s.id} value={s.id}>
                {s.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {snippets.map((s) => (
          <TabsContent key={s.id} value={s.id} asChild>
            <CopyButton value={s.code} />
          </TabsContent>
        ))}
      </div>
      {snippets.map((s) => (
        <TabsContent key={s.id} value={s.id} className="focus-visible:outline-none">
          <Code snippet={s} />
        </TabsContent>
      ))}
    </Tabs>
  );
}
