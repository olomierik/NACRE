import type { Metadata } from 'next';
import Link from 'next/link';
import { GuaranteeCard } from '@/components/guarantees/guarantee-card';
import { PublicPage } from '@/components/public-page';
import { BASESCAN, listBonded } from '@/lib/guarantees';

export const metadata: Metadata = { title: 'Bonded APIs' };
export const revalidate = 60;

export default async function BondedApis({
  searchParams,
}: {
  searchParams: Promise<{ url?: string }>;
}) {
  const { url } = await searchParams;
  const data = await listBonded(url);
  const list = data?.guarantees ?? [];
  const contracts = data?.contracts ?? null;

  return (
    <PublicPage
      label="Bonded APIs"
      title="APIs with money behind their promises"
      intro={
        <>
          Each seller below holds a USDC bond on Base. When an hourly epoch breaks its promise,
          buyers who paid in that epoch are paid back from the bond. Scores come from independent
          monitors and from signed receipts of real paid calls.
        </>
      }
    >
      <form className="mb-6 flex flex-wrap gap-2" action="/guarantees">
        <input
          name="url"
          defaultValue={url ?? ''}
          placeholder="Look up an endpoint, e.g. https://api.example.com/v1/forecast"
          className="min-w-0 flex-1 rounded-lg border border-[var(--l-line)] bg-transparent px-3 py-2 text-sm"
        />
        <button
          type="submit"
          className="rounded-lg border border-[var(--l-line)] px-4 py-2 text-sm hover:border-[var(--l-cyan)]"
        >
          Look up
        </button>
        {url ? (
          <Link
            href="/guarantees"
            className="px-2 py-2 text-sm text-[var(--l-dim)] hover:underline"
          >
            Clear
          </Link>
        ) : null}
      </form>

      {data === null ? (
        <p className="panel p-6 text-sm text-[var(--l-dim)]">
          The API did not answer just now. Refresh in a moment.
        </p>
      ) : list.length === 0 ? (
        <p className="panel p-6 text-sm text-[var(--l-dim)]">
          {url
            ? 'No guarantee covers that endpoint. Without a bond, a failed paid call is not refunded.'
            : 'No bonded APIs yet.'}
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((g) => (
            <GuaranteeCard key={g.id} g={g} />
          ))}
        </div>
      )}

      {contracts ? (
        <section className="mt-10 text-xs text-[var(--l-dim)]">
          <p className="hud-label">
            Contracts ({contracts.chainId === 8453 ? 'Base' : 'Base Sepolia'})
          </p>
          <ul className="mt-2 grid gap-1 font-mono sm:grid-cols-2">
            {(
              [
                ['Registry', contracts.registry],
                ['Bond vault', contracts.bondVault],
                ['Settlement', contracts.settlement],
                ['Dispute court', contracts.disputeCourt],
                ['Monitor staking', contracts.monitorStaking],
                ['USDC', contracts.usdc],
              ] as const
            ).map(([label, addr]) => (
              <li key={label}>
                {label}:{' '}
                <a
                  className="hover:text-[var(--l-text)]"
                  href={`${BASESCAN[contracts.chainId] ?? BASESCAN[84532] ?? ''}/address/${addr}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {addr}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </PublicPage>
  );
}
