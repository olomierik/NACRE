/**
 * Auth.js v5. Sign-in providers:
 * - Wallet: Sign-In with Ethereum (EIP-4361), see lib/siwe.ts. No email, no password.
 * - "Dev login" (email only, no password) when AUTH_DEV_LOGIN=true, and never in production
 *
 * Sessions are JWTs (required by the credentials provider); users and wallet accounts are
 * stored through the Prisma adapter.
 */
import { PrismaAdapter } from '@auth/prisma-adapter';
import NextAuth, { type NextAuthConfig } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { userForWallet, verifyWalletSignIn } from '@/lib/siwe';

export const devLoginEnabled =
  process.env.AUTH_DEV_LOGIN === 'true' && process.env.NODE_ENV !== 'production';

/** The host a SIWE message must name: AUTH_URL's host in production, else the request's. */
function expectedHost(request: Request): string {
  const configured = process.env.AUTH_URL;
  if (configured) return new URL(configured).host;
  return new URL(request.url).host;
}

const providers: NextAuthConfig['providers'] = [
  Credentials({
    id: 'wallet',
    name: 'Wallet',
    credentials: { message: {}, signature: {} },
    async authorize(raw, request) {
      const parsed = z
        // Passkey wallets not yet on chain send long ERC-6492 signatures.
        .object({ message: z.string().max(2_000), signature: z.string().max(10_000) })
        .safeParse(raw);
      if (!parsed.success) return null;
      const address = await verifyWalletSignIn({ ...parsed.data, host: expectedHost(request) });
      if (!address) return null;
      const user = await userForWallet(address);
      return { id: user.id, name: address, email: null };
    },
  }),
];
if (devLoginEnabled) {
  providers.push(
    Credentials({
      id: 'dev',
      name: 'Dev login',
      credentials: { email: { label: 'Email', type: 'email' } },
      async authorize(raw) {
        const parsed = z.object({ email: z.email() }).safeParse(raw);
        if (!parsed.success) return null;
        const email = parsed.data.email.toLowerCase();
        const user = await prisma.user.upsert({
          where: { email },
          create: { email, name: email.split('@')[0] ?? email },
          update: {},
        });
        return { id: user.id, email: user.email, name: user.name };
      },
    }),
  );
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: PrismaAdapter(prisma),
  session: { strategy: 'jwt', maxAge: 7 * 24 * 3600 },
  providers,
  pages: { signIn: '/signin' },
  trustHost: true,
  callbacks: {
    jwt({ token, user }) {
      // `user` is only present on the sign-in call, despite its declared type.
      const signedIn = user as typeof user | undefined;
      if (signedIn?.id) token.uid = signedIn.id;
      return token;
    },
    session({ session, token }) {
      if (typeof token.uid === 'string') session.user.id = token.uid;
      return session;
    },
  },
});
