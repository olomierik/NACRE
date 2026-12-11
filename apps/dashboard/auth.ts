/**
 * Auth.js v5. Sign-in providers:
 * - GitHub OAuth when AUTH_GITHUB_ID / AUTH_GITHUB_SECRET are set
 * - "Dev login" (email only, no password) when AUTH_DEV_LOGIN=true, and never in production
 *
 * Sessions are JWTs (required by the credentials provider); users and OAuth accounts are
 * stored through the Prisma adapter.
 */
import { PrismaAdapter } from '@auth/prisma-adapter';
import NextAuth, { type NextAuthConfig } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import GitHub from 'next-auth/providers/github';
import { z } from 'zod';
import { prisma } from '@/lib/db';

export const devLoginEnabled =
  process.env.AUTH_DEV_LOGIN === 'true' && process.env.NODE_ENV !== 'production';
export const githubEnabled = Boolean(process.env.AUTH_GITHUB_ID && process.env.AUTH_GITHUB_SECRET);

const providers: NextAuthConfig['providers'] = [];
if (githubEnabled) providers.push(GitHub);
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
