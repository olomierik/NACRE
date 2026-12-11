# Next.js seller

A paid App Router route handler: `GET /api/report?topic=…` costs $0.10. It uses
`withPayment` from `@aetherpay/server/fetch`, which also works in Bun, Deno and
Cloudflare Workers.

```bash
PAY_TO=0xYourAddress pnpm dev
```

It runs on port 3003. See `app/api/report/route.ts`. The payment is settled before the
response is sent, and the buyer is not charged if the handler returns an error status.
