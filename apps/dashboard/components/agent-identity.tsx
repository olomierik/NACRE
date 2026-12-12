import { ERC8004_CHAINS, ERC8004_IDENTITY_REGISTRY, type Erc8004Identity } from '@aetherpay/core';
import Link from 'next/link';
import { confirmErc8004, setAgentPublic } from '@/actions/desk';
import { Erc8004Register } from '@/components/desk-forms';
import { Button, Card, CardDescription, CardTitle } from '@/components/ui';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'https://api.privex.world';

/** Public track record + on-chain ERC-8004 identity for one agent (desk card). */
export function AgentIdentityCard({
  projectId,
  agentId,
  publicSlug,
  erc8004,
  editable,
}: {
  projectId: string;
  agentId: string;
  publicSlug: string | null;
  erc8004: Erc8004Identity | null;
  editable: boolean;
}) {
  const chain = erc8004 ? ERC8004_CHAINS[erc8004.chainId] : undefined;
  return (
    <Card>
      <CardTitle>Public track record</CardTitle>
      <CardDescription>
        A public page with this agent&apos;s verified results (realized P&amp;L, refused orders,
        halts, payments) and a place on the leaderboard. Nothing private is shown: no keys, wallet
        balances or rules.
      </CardDescription>
      <div className="mt-4 space-y-4 text-sm">
        {publicSlug ? (
          <p>
            Public at{' '}
            <Link href={`/agents/${publicSlug}`} className="font-mono underline">
              /agents/{publicSlug}
            </Link>
          </p>
        ) : (
          <p className="text-muted-foreground">Private.</p>
        )}
        {editable && !(publicSlug && erc8004) ? (
          <form action={setAgentPublic.bind(null, projectId, agentId, !publicSlug)}>
            <Button variant={publicSlug ? 'outline' : 'default'} size="sm">
              {publicSlug ? 'Make private' : 'Make track record public'}
            </Button>
          </form>
        ) : null}

        {publicSlug ? (
          <div className="border-t pt-4">
            <p className="font-medium">On-chain identity (ERC-8004)</p>
            {erc8004 && chain ? (
              <p className="mt-1">
                Agent <span className="font-mono">#{erc8004.agentId}</span> on {chain.name} ·{' '}
                <a
                  className="underline"
                  href={`${chain.explorer}/tx/${erc8004.txHash}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  transaction
                </a>
              </p>
            ) : editable ? (
              <div className="mt-2">
                <Erc8004Register
                  action={confirmErc8004.bind(null, projectId, agentId)}
                  agentUri={`${API_URL}/v1/public/agents/${publicSlug}/erc8004.json`}
                  registry={ERC8004_IDENTITY_REGISTRY}
                  chains={Object.entries(ERC8004_CHAINS).map(([id, c]) => ({
                    chainId: Number(id),
                    name: c.name,
                  }))}
                />
              </div>
            ) : (
              <p className="mt-1 text-muted-foreground">Not registered.</p>
            )}
          </div>
        ) : null}
      </div>
    </Card>
  );
}
