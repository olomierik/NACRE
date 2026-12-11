'use server';

import { AuthError } from 'next-auth';
import { signIn } from '@/auth';
import { safeNext } from '@/lib/next-path';
import { issueNonce } from '@/lib/siwe';

/** A single-use nonce for the next Sign-In with Ethereum message. */
export async function getSignInNonce(): Promise<string> {
  return issueNonce();
}

/** Signs in with a signed SIWE message; redirects to `next` (or /projects) on success. */
export async function signInWithWallet(
  message: string,
  signature: string,
  next?: string,
): Promise<{ error: string }> {
  try {
    await signIn('wallet', { message, signature, redirectTo: safeNext(next) ?? '/projects' });
  } catch (e) {
    // signIn redirects by throwing; only Auth.js errors mean the sign-in itself failed.
    if (e instanceof AuthError) {
      return { error: 'The signature could not be verified. Please try again.' };
    }
    throw e;
  }
  return { error: 'Sign-in did not complete.' };
}
