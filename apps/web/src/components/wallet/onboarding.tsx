'use client';

import {
  createMnemonic,
  isValidMnemonic,
  normalizeMnemonic,
  type PearlNetwork,
} from '@nacre/wallet-core';
import { KeyRoundIcon, Loader2Icon, ShieldCheckIcon } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { Field, FormAlert } from '@/components/auth/form-bits';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { passwordProblem } from '@/lib/password';
import { walletSession } from '@/lib/wallet/session';
import { formValue } from './form-value';

const WORDS = 12; // the official Pearl wallet's default (docs/DECISIONS.md, M8)

function pickThree(): number[] {
  const picked = new Set<number>();
  const rand = new Uint32Array(1);
  while (picked.size < 3) {
    crypto.getRandomValues(rand);
    picked.add((rand[0] as number) % WORDS);
  }
  return [...picked].sort((a, b) => a - b);
}

/** Password + confirmation; inputs are uncontrolled so secrets never sit in React state. */
function PasswordStep({
  submitLabel,
  onSubmit,
  error,
  busy,
}: {
  submitLabel: string;
  onSubmit: (password: string) => void;
  error: string | null;
  busy: boolean;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const password = formValue(form, 'password');
    const p =
      passwordProblem(password) ??
      (password === formValue(form, 'confirm') ? null : 'The passwords don’t match.');
    setProblem(p);
    if (!p) onSubmit(password);
  }
  return (
    <form onSubmit={submit} className="grid gap-4">
      <p className="text-sm text-muted-foreground">
        This password encrypts the wallet in this browser (scrypt + AES-256-GCM). Erica CFO Labs
        never sees it and can’t reset it: if you forget it, restore from your recovery phrase.
      </p>
      <Field id="wallet-password" label="Wallet password">
        <Input
          id="wallet-password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
        />
      </Field>
      <Field id="wallet-password-confirm" label="Repeat password">
        <Input
          id="wallet-password-confirm"
          name="confirm"
          type="password"
          autoComplete="new-password"
          required
        />
      </Field>
      {(problem ?? error) && <FormAlert>{problem ?? error}</FormAlert>}
      <Button type="submit" variant="nacre" disabled={busy}>
        {busy && <Loader2Icon className="animate-spin" />}
        {busy ? 'Encrypting…' : submitLabel}
      </Button>
    </form>
  );
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : 'Something went wrong.';
}

function CreateWallet({ network }: { network: PearlNetwork }) {
  // The phrase exists only in this component while the wallet is being made: never in
  // storage, URLs or logs. It is dropped once the encrypted vault is saved.
  const [words, setWords] = useState<string[]>([]);
  const [step, setStep] = useState<'intro' | 'show' | 'confirm' | 'password'>('intro');
  const [check, setCheck] = useState<number[]>([]);
  const [wroteDown, setWroteDown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (step === 'intro') {
    return (
      <div className="grid gap-4">
        <ul className="grid gap-2 text-sm text-muted-foreground">
          <li>
            • You’ll get a {WORDS}-word recovery phrase. It is the only way to restore this wallet.
          </li>
          <li>• Write it on paper. Don’t screenshot it, email it or store it in the cloud.</li>
          <li>• Erica CFO Labs never receives it. If you lose it, nobody can recover your PRL.</li>
        </ul>
        <Button
          variant="nacre"
          onClick={() => {
            setWords(createMnemonic(WORDS).split(' '));
            setStep('show');
          }}
        >
          Show my recovery phrase
        </Button>
      </div>
    );
  }

  if (step === 'show') {
    return (
      <div className="grid gap-4">
        <ol translate="no" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {words.map((w, i) => (
            <li
              key={i}
              className="flex gap-2 rounded-md border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-sm"
            >
              <span className="w-5 text-right text-muted-foreground select-none">{i + 1}</span>
              {w}
            </li>
          ))}
        </ol>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={wroteDown}
            onChange={(e) => {
              setWroteDown(e.target.checked);
            }}
          />
          I have written these {WORDS} words down, in order, and stored them somewhere safe.
        </label>
        <Button
          variant="nacre"
          disabled={!wroteDown}
          onClick={() => {
            setCheck(pickThree());
            setError(null);
            setStep('confirm');
          }}
        >
          Continue
        </Button>
      </div>
    );
  }

  if (step === 'confirm') {
    return (
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const wrong = check.find(
            (i) =>
              formValue(form, `w${String(i)}`)
                .trim()
                .toLowerCase() !== words[i],
          );
          if (wrong === undefined) {
            setError(null);
            setStep('password');
          } else setError(`Word #${String(wrong + 1)} doesn’t match. Check your written copy.`);
        }}
      >
        <p className="text-sm text-muted-foreground">
          To make sure your copy is right, type these words from it.
        </p>
        {check.map((i) => (
          <Field key={i} id={`w${String(i)}`} label={`Word #${String(i + 1)}`}>
            <Input
              id={`w${String(i)}`}
              name={`w${String(i)}`}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              required
            />
          </Field>
        ))}
        {error && <FormAlert>{error}</FormAlert>}
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setStep('show');
            }}
          >
            Back to the words
          </Button>
          <Button type="submit" variant="nacre" className="flex-1">
            Confirm
          </Button>
        </div>
      </form>
    );
  }

  return (
    <PasswordStep
      submitLabel="Create wallet"
      busy={busy}
      error={error}
      onSubmit={(password) => {
        setBusy(true);
        walletSession
          .create(words.join(' '), password, network)
          .then(() => {
            setWords([]);
          })
          .catch((e: unknown) => {
            setError(errorText(e));
            setBusy(false);
          });
      }}
    />
  );
}

function ImportWallet({ network }: { network: PearlNetwork }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const phrase = normalizeMnemonic(formValue(form, 'phrase'));
    const password = formValue(form, 'password');
    if (!isValidMnemonic(phrase)) {
      setError('That isn’t a valid recovery phrase. Check the spelling and order of the words.');
      return;
    }
    const p =
      passwordProblem(password) ??
      (password === formValue(form, 'confirm') ? null : 'The passwords don’t match.');
    if (p) {
      setError(p);
      return;
    }
    setError(null);
    setBusy(true);
    const formEl = e.currentTarget;
    walletSession
      .create(phrase, password, network)
      .then(() => {
        formEl.reset();
      })
      .catch((err: unknown) => {
        setError(errorText(err));
        setBusy(false);
      });
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4">
      <Field id="import-phrase" label="Recovery phrase">
        <Textarea
          id="import-phrase"
          name="phrase"
          rows={3}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="word1 word2 word3 …"
          className="font-mono"
          required
        />
      </Field>
      <p className="text-xs text-muted-foreground">
        Works with phrases from the official Pearl wallet (same BIP-86 paths). The phrase stays in
        this browser.
      </p>
      <Field id="import-password" label="New wallet password">
        <Input
          id="import-password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
        />
      </Field>
      <Field id="import-confirm" label="Repeat password">
        <Input
          id="import-confirm"
          name="confirm"
          type="password"
          autoComplete="new-password"
          required
        />
      </Field>
      {error && <FormAlert>{error}</FormAlert>}
      <Button type="submit" variant="nacre" disabled={busy}>
        {busy && <Loader2Icon className="animate-spin" />}
        {busy ? 'Encrypting…' : 'Import wallet'}
      </Button>
    </form>
  );
}

export function Onboarding({ network }: { network: PearlNetwork }) {
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <Card>
        <CardContent className="pt-6">
          <Tabs defaultValue="create">
            <TabsList className="mb-6">
              <TabsTrigger value="create">Create a wallet</TabsTrigger>
              <TabsTrigger value="import">Import a phrase</TabsTrigger>
            </TabsList>
            <TabsContent value="create">
              <CreateWallet network={network} />
            </TabsContent>
            <TabsContent value="import">
              <ImportWallet network={network} />
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
      <aside className="grid content-start gap-3 text-sm text-muted-foreground">
        <p className="flex items-center gap-2 font-medium text-foreground">
          <ShieldCheckIcon className="size-4 text-success" aria-hidden /> How this wallet keeps your
          PRL safe
        </p>
        <p>
          Keys are made and used only in this browser. Erica CFO Labs’ servers never receive your
          phrase, keys or password.
        </p>
        <p>
          The phrase is stored encrypted on this device; the page has a strict security policy that
          blocks third-party scripts.
        </p>
        <p className="flex items-start gap-2">
          <KeyRoundIcon className="mt-0.5 size-4 shrink-0" aria-hidden /> New coins go to
          quantum-resistant P2MR addresses (prl1z…), which keep the public key hidden until you
          spend. The phrase also finds coins on Taproot addresses (prl1p…) from Pearl’s official
          wallet; P2MR coins show only in Erica CFO Labs wallets for now.
        </p>
      </aside>
    </div>
  );
}
