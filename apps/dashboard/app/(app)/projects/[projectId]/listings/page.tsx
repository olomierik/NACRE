import type { X402Endpoint } from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { addListing, removeListing } from '@/actions/desk';
import { ListingForm } from '@/components/desk-forms';
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardTitle,
  EmptyState,
  PageHeader,
  Table,
  Td,
  Th,
} from '@/components/ui';
import { canEdit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { timeAgo } from '@/lib/format';

export const metadata: Metadata = { title: 'Marketplace listing' };

const TONE = { LIVE: 'good', BROKEN: 'critical', REJECTED: 'neutral' } as const;

export default async function Listings({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role } = await requireProject(projectId);
  const listings = await prisma.serviceListing.findMany({
    where: { projectId },
    orderBy: { createdAt: 'asc' },
  });
  const editable = canEdit(role);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Marketplace listing"
        description="Sell your API to AI agents. List an x402 pay-per-call API and it appears in the AetherPay marketplace and the MCP x402_services tool, where agents with budgets look for services. Payments go straight to your address; AetherPay takes no cut."
      />
      {editable ? (
        <Card>
          <CardTitle>List an API</CardTitle>
          <CardDescription>
            Your API needs an x402 manifest. See{' '}
            <a className="underline" href="https://x402.org" target="_blank" rel="noreferrer">
              x402.org
            </a>{' '}
            for the format and seller libraries.
          </CardDescription>
          <div className="mt-4">
            <ListingForm action={addListing.bind(null, projectId)} />
          </div>
        </Card>
      ) : null}

      {listings.length === 0 ? (
        <EmptyState title="Nothing listed yet">
          See what is already in the{' '}
          <Link href="/services" className="underline">
            marketplace
          </Link>
          .
        </EmptyState>
      ) : (
        <Card className="p-0">
          <Table>
            <thead>
              <tr>
                <Th>API</Th>
                <Th>Endpoints</Th>
                <Th>Status</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {listings.map((l) => {
                const endpoints = l.endpoints as unknown as X402Endpoint[];
                return (
                  <tr key={l.id}>
                    <Td>
                      <span className="font-medium">{l.name}</span>
                      <span className="block font-mono text-xs text-muted-foreground">
                        {l.manifestUrl}
                      </span>
                    </Td>
                    <Td>{endpoints.length}</Td>
                    <Td>
                      <Badge tone={TONE[l.status]}>{l.status.toLowerCase()}</Badge>
                      <span className="block text-xs text-muted-foreground">
                        checked {timeAgo(l.lastCheckedAt)}
                        {l.lastError ? ` · ${l.lastError}` : ''}
                      </span>
                    </Td>
                    <Td>
                      {editable ? (
                        <form action={removeListing.bind(null, projectId, l.id)}>
                          <Button variant="ghost" size="sm">
                            Remove
                          </Button>
                        </form>
                      ) : null}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      )}
    </div>
  );
}
