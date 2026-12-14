import { BRAND, isValidCodeChallenge, SKILLS_SCOPE } from '@aetherpay/core';
import { checkRedirect, resolveOAuthClient } from '@aetherpay/db';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { approveConnection, denyConnection } from '@/actions/skills';
import { LogoMark } from '@/components/logo-mark';
import { currentSession } from '@/lib/access';
import { prisma } from '@/lib/db';
import { API_URL, editableProjects, fetchClientMetadata } from '@/lib/skills';

export const metadata: Metadata = { title: 'Connect an app' };
export const dynamic = 'force-dynamic';

type Params = Record<string, string | string[] | undefined>;

function one(p: Params, k: string): string {
  const v = p[k];
  return typeof v === 'string' ? v : '';
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="landing relative flex min-h-screen items-center justify-center px-6">
      <main className="panel relative z-10 w-full max-w-md p-8">
        <p className="inline-flex items-center gap-2 font-mono text-sm tracking-wider">
          <LogoMark className="size-4 text-[var(--l-cyan)]" aria-hidden />
          {BRAND.toUpperCase()}
        </p>
        {children}
      </main>
    </div>
  );
}

function Problem({ message }: { message: string }) {
  return (
    <Frame>
      <h1 className="mt-6 text-xl font-semibold">This connection request cannot be used</h1>
      <p className="mt-2 text-sm text-[var(--l-dim)]">{message}</p>
      <p className="mt-4 text-sm text-[var(--l-dim)]">
        Start again from the app you were connecting. Nothing was shared.
      </p>
    </Frame>
  );
}

/**
 * The OAuth authorization endpoint for the skills connector. Claude (or another MCP client,
 * or the browser extension) sends the user here; they pick a project and approve.
 */
export default async function Authorize({ searchParams }: { searchParams: Promise<Params> }) {
  const p = await searchParams;
  const clientId = one(p, 'client_id');
  const redirectUri = one(p, 'redirect_uri');
  const client = clientId
    ? await resolveOAuthClient(prisma, clientId, fetchClientMetadata).catch(() => null)
    : null;
  // Without a known client and a registered redirect, never redirect anywhere.
  if (!client) return <Problem message="The app is not registered." />;
  if (!redirectUri || !checkRedirect(client, redirectUri))
    return <Problem message="The app asked to return to an address it did not register." />;

  const back = (error: string, description: string) => {
    const u = new URL(redirectUri);
    u.searchParams.set('error', error);
    u.searchParams.set('error_description', description);
    if (one(p, 'state')) u.searchParams.set('state', one(p, 'state'));
    u.searchParams.set('iss', API_URL);
    redirect(u.toString());
  };
  if (one(p, 'response_type') !== 'code')
    back('unsupported_response_type', 'Use response_type=code');
  if (one(p, 'code_challenge_method') !== 'S256' || !isValidCodeChallenge(one(p, 'code_challenge')))
    back('invalid_request', 'PKCE with S256 is required');
  const scope = one(p, 'scope');
  if (scope && !scope.split(' ').every((s) => s === SKILLS_SCOPE || s === ''))
    back('invalid_scope', `Only the "${SKILLS_SCOPE}" scope is offered`);

  const session = await currentSession();
  if (!session?.user.id) {
    const query = new URLSearchParams(
      Object.entries(p).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : [])),
    );
    redirect(`/signin?next=${encodeURIComponent(`/oauth/authorize?${query.toString()}`)}`);
  }
  const projects = await editableProjects(session.user.id);
  const hidden = {
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: one(p, 'code_challenge'),
    state: one(p, 'state'),
    resource: one(p, 'resource'),
  };
  const host = new URL(redirectUri).host;

  return (
    <Frame>
      <h1 className="mt-6 text-xl font-semibold">Connect {client.name}?</h1>
      <p className="mt-2 text-sm text-[var(--l-dim)]">
        <span className="text-[var(--l-text)]">{client.name}</span> ({host}) wants to use the skills
        marketplace for you. It will be able to:
      </p>
      <ul className="mt-3 space-y-1 text-sm text-[var(--l-dim)]">
        <li>· search skills and read their scorecards</li>
        <li>· run skills and read instruction skills</li>
        <li>
          · pay for skills from the project’s credit, up to $5 a day and $1 a run (change it any
          time)
        </li>
      </ul>
      <p className="mt-3 text-xs text-[var(--l-dim)]">
        It cannot withdraw money, change your projects or see your other agents.
      </p>
      {projects.length === 0 ? (
        <p className="mt-6 text-sm">
          You need a project first.{' '}
          <a className="text-[var(--l-cyan)] underline" href="/projects">
            Create one
          </a>
          , then come back from the app.
        </p>
      ) : (
        <form className="mt-6 space-y-4">
          {Object.entries(hidden).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <label className="block space-y-1 text-sm">
            <span className="hud-label">Project that pays</span>
            <select
              name="projectId"
              defaultValue={projects[0]?.id}
              className="w-full rounded-md border border-[var(--l-line)] bg-black/30 px-3 py-2 text-sm"
            >
              {projects.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex gap-2">
            <button
              formAction={approveConnection}
              className="flex-1 rounded-lg bg-[var(--l-cyan)] px-4 py-2 text-sm font-medium text-[#04060c] hover:bg-white"
            >
              Allow
            </button>
            <button
              formAction={denyConnection}
              className="flex-1 rounded-lg border border-[var(--l-line)] px-4 py-2 text-sm"
            >
              Deny
            </button>
          </div>
        </form>
      )}
    </Frame>
  );
}
