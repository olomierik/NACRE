import { BRAND } from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicPage } from '@/components/public-page';
import { publicGet } from '@/lib/public-api';

export const metadata: Metadata = { title: 'API marketplace' };
export const revalidate = 300;

interface Service {
  id: string;
  name: string;
  description: string | null;
  docs: string;
  note: string;
  live: boolean;
  source: 'curated' | 'listed';
  endpoints: {
    url: string;
    method: string;
    pricing: string | null;
    prices: { usd: string; networkName: string }[];
  }[];
}

export default async function Services() {
  const data = await publicGet<{ services: Service[] }>('/v1/public/services', 300);
  const services = data?.services ?? [];
  return (
    <PublicPage
      label="API marketplace"
      title="Pay-per-call APIs your agent can pay"
      intro={
        <>
          Real x402 services read from each provider&rsquo;s own price list (
          <code>/.well-known/x402</code>). Only endpoints that take USDC on a network {BRAND} agents
          pay on are shown, so an agent can call any of them inside its spending limits. Prices are
          what the provider quotes; {BRAND} takes no cut.
        </>
      }
    >
      <div className="mb-6 flex flex-wrap gap-3 text-sm">
        <Link
          href="/go/listings"
          className="rounded-lg bg-[var(--l-cyan)] px-4 py-2 font-semibold text-[#04060c] hover:bg-white"
        >
          List your API
        </Link>
        <Link
          href="/developers"
          className="rounded-lg border border-[var(--l-line)] px-4 py-2 hover:border-[var(--l-cyan)]"
        >
          How agents pay
        </Link>
      </div>
      {services.length === 0 ? (
        <p className="panel p-6 text-sm text-[var(--l-dim)]">
          The directory did not answer just now. Refresh in a moment.
        </p>
      ) : (
        <div className="space-y-5">
          {services.map((s) => (
            <section key={s.id} className="panel p-6">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-xl font-semibold">{s.name}</h2>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] ${
                    s.source === 'curated'
                      ? 'bg-[var(--l-cyan)]/15 text-[var(--l-cyan)]'
                      : 'bg-white/10 text-[var(--l-dim)]'
                  }`}
                >
                  {s.source === 'curated' ? 'Reviewed' : 'Listed by seller'}
                </span>
                {s.live ? null : (
                  <span className="rounded-full bg-[var(--l-amber)]/15 px-2 py-0.5 text-[11px] text-[var(--l-amber)]">
                    Not live
                  </span>
                )}
                <a
                  href={s.docs}
                  target="_blank"
                  rel="noreferrer"
                  className="ml-auto text-sm text-[var(--l-cyan)] hover:underline"
                >
                  Docs ↗
                </a>
              </div>
              {s.description ? (
                <p className="mt-2 text-sm text-[var(--l-dim)]">{s.description}</p>
              ) : null}
              <p className="mt-2 text-xs text-[var(--l-dim)]">{s.note}</p>
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-[var(--l-dim)]">
                    <tr>
                      <th className="py-2 pr-4 font-normal">Endpoint</th>
                      <th className="py-2 pr-4 font-normal">From</th>
                      <th className="py-2 font-normal">Networks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.endpoints.map((e) => (
                      <tr key={`${e.method} ${e.url}`} className="border-t border-[var(--l-line)]">
                        <td className="py-2 pr-4 font-mono text-xs">
                          <span className="text-[var(--l-violet)]">{e.method}</span> {e.url}
                        </td>
                        <td className="py-2 pr-4 font-mono">
                          ${e.prices[0]?.usd ?? '?'}
                          {e.pricing === 'per_request_ceiling' ? (
                            <span className="ml-1 text-[10px] text-[var(--l-dim)]">max</span>
                          ) : null}
                        </td>
                        <td className="py-2 text-xs text-[var(--l-dim)]">
                          {e.prices.map((p) => p.networkName).join(', ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </div>
      )}
    </PublicPage>
  );
}
