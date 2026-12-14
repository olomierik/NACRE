import type { PayoutView } from '@aetherpay/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ClaimButtons } from '@/components/guarantees/claim-buttons';
import { PublicPage, Stat } from '@/components/public-page';
import { BASESCAN, buyerPayouts, listBonded, usdText } from '@/lib/guarantees';

export const metadata: Metadata = { title: 'Payouts' };
export const dynamic = 'force-dynamic';

const STATE: Record<PayoutView['state'], { text: string; tone: string }> = {
  pending: { text: 'In dispute window', tone: 'text-[var(--l-amber)]' },
  claimable: { text: 'Claimable', tone: 'text-[var(--l-green)]' },
  claimed: { text: 'Claimed', tone: 'text-[var(--l-dim)]' },
  expired: { text: 'Expired', tone: 'text-[var(--l-dim)]' },
  voided: { text: 'Voided by dispute', tone: 'text-[var(--l-red)]' },
};

export default async function Payouts({
  searchParams,
}: {
  searchParams: Promise<{ address?: string }>;
}) {
  const { address: raw } = await searchParams;
  const address = raw?.trim() ?? '';
  const valid = /^0x[0-9a-fA-F]{40}$/.test(address);
  const [data, list] = valid
    ? await Promise.all([buyerPayouts(address), listBonded()])
    : [null, null];
  const chainId = list?.contracts?.chainId ?? 84532;
  const explorer = BASESCAN[chainId] ?? '';

  return (
    <PublicPage
      label="Payouts"
      title="Money owed to your wallet"
      intro={
        <>
          When a bonded API breaks its promise in an hour you paid it, you are owed a multiple of
          what you spent. Payouts become claimable 24 hours after the epoch closes, once no dispute
          holds them, and can be claimed for 90 days.
        </>
      }
      width="max-w-4xl"
    >
      <form className="mb-6 flex flex-wrap gap-2" action="/payouts">
        <input
          name="address"
          defaultValue={address}
          placeholder="Your agent's wallet address, 0x…"
          className="min-w-0 flex-1 rounded-lg border border-[var(--l-line)] bg-transparent px-3 py-2 font-mono text-sm"
        />
        <button
          type="submit"
          className="rounded-lg border border-[var(--l-line)] px-4 py-2 text-sm hover:border-[var(--l-cyan)]"
        >
          Check
        </button>
      </form>

      {address && !valid ? (
        <p className="panel p-6 text-sm text-[var(--l-red)]">That is not a wallet address.</p>
      ) : null}
      {valid && data === null ? (
        <p className="panel p-6 text-sm text-[var(--l-dim)]">
          The API did not answer just now. Refresh in a moment.
        </p>
      ) : null}

      {data ? (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Stat label="Claimable" value={usdText(data.claimableUsd)} />
            <Stat
              label="Pending"
              value={usdText(data.pendingUsd)}
              hint="Dispute window still open"
            />
            <Stat label="Claimed" value={usdText(data.claimedUsd)} />
          </div>

          {Number(data.claimableUsd) > 0 ? (
            <div className="panel mt-6 p-5">
              <ClaimButtons buyer={address} chainId={chainId} />
            </div>
          ) : null}

          <div className="panel mt-6 overflow-x-auto p-5">
            {data.payouts.length === 0 ? (
              <p className="text-sm text-[var(--l-dim)]">
                No payouts for this wallet. Receipts from the buyer SDK make paid calls count.
              </p>
            ) : (
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-[var(--l-dim)]">
                  <tr>
                    <th className="py-1.5 pr-3 font-normal">API</th>
                    <th className="py-1.5 pr-3 font-normal">Epoch</th>
                    <th className="py-1.5 pr-3 font-normal">Amount</th>
                    <th className="py-1.5 font-normal">State</th>
                  </tr>
                </thead>
                <tbody>
                  {data.payouts.map((p) => (
                    <tr
                      key={`${p.guaranteeId}:${String(p.epoch)}`}
                      className="border-t border-[var(--l-line)]"
                    >
                      <td className="py-2 pr-3">
                        <Link href={`/guarantees/${p.guaranteeId}`} className="hover:underline">
                          {p.guaranteeName}
                        </Link>
                      </td>
                      <td className="py-2 pr-3 font-mono text-xs">{p.epoch}</td>
                      <td className="py-2 pr-3 font-mono">{usdText(p.amountUsd)}</td>
                      <td className={`py-2 text-xs ${STATE[p.state].tone}`}>
                        {p.claimedTx && explorer ? (
                          <a
                            href={`${explorer}/tx/${p.claimedTx}`}
                            target="_blank"
                            rel="noreferrer"
                            className="hover:underline"
                          >
                            {STATE[p.state].text}
                          </a>
                        ) : (
                          STATE[p.state].text
                        )}
                        {p.state === 'claimable' && p.expiresAt ? (
                          <span className="text-[var(--l-dim)]">
                            {' '}
                            · until {p.expiresAt.slice(0, 10)}
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      ) : null}
    </PublicPage>
  );
}
