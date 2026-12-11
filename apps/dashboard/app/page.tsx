import { Gauge, Route, ShieldCheck, Webhook } from 'lucide-react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { buttonVariants } from '@/components/ui';

const FEATURES = [
  {
    icon: ShieldCheck,
    title: 'Spending policies, enforced server-side',
    body: 'Per-request, hourly, daily and monthly limits, allow and deny lists, schedules. Written in plain English, compiled to rules you review before they apply.',
  },
  {
    icon: Route,
    title: 'Smart facilitator routing',
    body: 'Each payment goes to the facilitator with the best mix of fee, success rate and latency right now, with automatic failover.',
  },
  {
    icon: Gauge,
    title: 'Live payments and analytics',
    body: 'Every authorization, denial and settlement across agents and paid endpoints, on Base, Arbitrum, Polygon and Solana.',
  },
  {
    icon: Webhook,
    title: 'Signed webhooks',
    body: 'payment.settled, payment.denied, agent.paused and more, signed and retried with backoff.',
  },
];

export default async function Home() {
  const session = await auth();
  if (session?.user.id) redirect('/projects');
  return (
    <main className="mx-auto max-w-5xl px-6 py-16">
      <p className="text-sm font-medium text-primary">AetherPay</p>
      <h1 className="mt-3 max-w-3xl text-4xl font-semibold tracking-tight">
        Let your AI agents pay for APIs, with budgets they cannot break.
      </h1>
      <p className="mt-4 max-w-2xl text-lg text-muted-foreground">
        Middleware, an agent SDK and a dashboard on top of the open x402 protocol. Charge for an
        endpoint in one line; give an agent a wallet and a policy in two.
      </p>
      <div className="mt-8 flex gap-3">
        <Link href="/signin" className={buttonVariants()}>
          Sign in
        </Link>
        <a
          href="https://github.com/olomierik/NACRE/tree/new-project/docs"
          className={buttonVariants({ variant: 'outline' })}
        >
          Read the docs
        </a>
      </div>
      <pre className="mt-12 overflow-x-auto rounded-lg border bg-muted p-4 text-sm">
        {`// Seller: charge $0.01 in USDC per call
const aether = createAetherPay({ payTo: '0xYourAddress', networks: ['base'], apiKey: process.env.AETHERPAY_SERVER_KEY });
app.use(aetherpayExpress(aether, { 'GET /forecast': { price: '$0.01' } }));

// Agent: 402 → policy check → sign → retry, in one call
const { response, payment } = await agent.pay('https://api.example.com/forecast?city=Lagos');`}
      </pre>
      <div className="mt-12 grid gap-6 sm:grid-cols-2">
        {FEATURES.map((f) => (
          <div key={f.title} className="rounded-lg border p-5">
            <f.icon className="size-5 text-primary" aria-hidden />
            <h2 className="mt-3 font-medium">{f.title}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{f.body}</p>
          </div>
        ))}
      </div>
    </main>
  );
}
