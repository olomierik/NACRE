import { Button } from '@/components/ui/button';
import { publicEnv } from '@/env';
import { ApiStatus } from './api-status';

export default function HomePage() {
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-6 px-6 py-24">
      <h1 className="text-4xl font-semibold tracking-tight">Nacre</h1>
      <p className="text-muted-foreground text-lg">
        One OpenAI-compatible API for every AI model, with the cheapest open models served by
        Pearl-mining GPUs.
      </p>
      <ApiStatus apiUrl={publicEnv.NEXT_PUBLIC_API_URL} />
      <div className="flex gap-3">
        <Button disabled>Sign up (coming in M2)</Button>
        <Button variant="outline" disabled>
          Docs
        </Button>
      </div>
    </main>
  );
}
