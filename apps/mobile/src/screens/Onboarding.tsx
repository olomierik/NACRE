import {
  NETWORKS,
  createMnemonic,
  isValidMnemonic,
  normalizeMnemonic,
  type PearlNetwork,
} from '@nacre/wallet-core';
import { networkBanner } from '@nacre/wallet-app';
import { usePreventScreenCapture } from 'expo-screen-capture';
import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useChainTip } from '../data';
import { passwordProblem, pickWordsToConfirm } from '../lib/password';
import {
  Alert,
  Body,
  Button,
  Card,
  Check,
  Field,
  Loading,
  PasswordField,
  Screen,
  Title,
  errorText,
  mono,
  styles,
} from '../ui/kit';
import { colors } from '../ui/theme';
import { biometrics, walletSession } from '../wallet';

const WORDS = 12; // the official Pearl wallet's default (docs/DECISIONS.md, M8)

/** Blocks screenshots and screen recording while a recovery phrase is on screen. */
function NoCapture() {
  usePreventScreenCapture('recovery-phrase');
  return null;
}

/**
 * Encrypts the phrase with a new password and stores it; then offers biometric unlock.
 * The phrase and password are held in refs while this runs and cleared afterwards.
 */
function PasswordStep({
  phrase,
  network,
  label,
  onBack,
}: {
  phrase: () => string;
  network: PearlNetwork;
  label: string;
  onBack: () => void;
}) {
  const pw = useRef('');
  const repeat = useRef('');
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const canBio = biometrics.available();
  const [useBio, setUseBio] = useState(canBio);

  function submit() {
    const problem = passwordProblem(pw.current, repeat.current);
    setError(problem);
    if (problem) return;
    const password = pw.current;
    pw.current = '';
    repeat.current = '';
    setProgress(0);
    walletSession
      .create(phrase(), password, network, { withKey: canBio && useBio, onProgress: setProgress })
      .then(async (key) => {
        // Biometric unlock, if chosen; the password keeps working either way.
        if (key) {
          try {
            await biometrics.enable(key);
          } catch {
            // Cancelled or unavailable: it can be turned on later in Settings.
          } finally {
            key.fill(0);
          }
        }
      })
      .catch((e: unknown) => {
        setProgress(null);
        setError(errorText(e));
      });
  }

  return (
    <Card>
      <Text style={styles.label}>Choose a wallet password</Text>
      <Body muted>
        It encrypts the wallet on this phone (scrypt + AES-256-GCM). Erica CFO Labs never sees it
        and can’t reset it: if you forget it, restore from your recovery phrase.
      </Body>
      <PasswordField label="Wallet password" isNew onChange={(t) => (pw.current = t)} />
      <PasswordField
        label="Repeat password"
        isNew
        onChange={(t) => (repeat.current = t)}
        onSubmit={submit}
      />
      {canBio && (
        <Check value={useBio} onChange={setUseBio}>
          Also unlock with Face ID, Touch ID or my fingerprint (you can change this in Settings)
        </Check>
      )}
      {error && <Alert>{error}</Alert>}
      {progress !== null && <Body muted>Encrypting… {Math.round(progress * 100)}%</Body>}
      <Button label={label} onPress={submit} busy={progress !== null} />
      <Button label="Back" variant="outline" onPress={onBack} disabled={progress !== null} />
    </Card>
  );
}

function CreateWallet({ network, onBack }: { network: PearlNetwork; onBack: () => void }) {
  // The phrase exists only here while the wallet is made: never in storage, logs or the API.
  const [words, setWords] = useState<string[]>(() => createMnemonic(WORDS).split(' '));
  const [step, setStep] = useState<'show' | 'confirm' | 'password'>('show');
  const [wroteDown, setWroteDown] = useState(false);
  const [check, setCheck] = useState<number[]>([]);
  const answers = useRef<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);

  function back() {
    setWords([]);
    onBack();
  }

  if (step === 'show') {
    return (
      <>
        <NoCapture />
        <Card>
          <Text style={styles.label}>Your recovery phrase</Text>
          <Body muted>
            Write these {WORDS} words on paper, in order. They are the only way to restore this
            wallet. Don’t screenshot them or store them in the cloud. Erica CFO Labs never receives
            them.
          </Body>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {words.map((w, i) => (
              <Text key={i} style={[styles.address, { width: '30%', paddingVertical: 4 }]}>
                <Text style={{ color: colors.mutedText }}>{i + 1}. </Text>
                {w}
              </Text>
            ))}
          </View>
          <Check value={wroteDown} onChange={setWroteDown}>
            I have written these {WORDS} words down, in order, and stored them somewhere safe.
          </Check>
          <Button
            label="Continue"
            disabled={!wroteDown}
            onPress={() => {
              setCheck(pickWordsToConfirm(WORDS));
              answers.current = {};
              setError(null);
              setStep('confirm');
            }}
          />
          <Button label="Cancel" variant="outline" onPress={back} />
        </Card>
      </>
    );
  }

  if (step === 'confirm') {
    return (
      <Card>
        <Text style={styles.label}>Check your copy</Text>
        <Body muted>Enter these words from your written phrase.</Body>
        {check.map((i) => (
          <Field
            key={i}
            label={`Word #${String(i + 1)}`}
            importantForAutofill="no"
            onChangeText={(t) => {
              answers.current[i] = t;
            }}
          />
        ))}
        {error && <Alert>{error}</Alert>}
        <Button
          label="Confirm"
          onPress={() => {
            const wrong = check.find(
              (i) => (answers.current[i] ?? '').trim().toLowerCase() !== words[i],
            );
            if (wrong === undefined) {
              answers.current = {};
              setError(null);
              setStep('password');
            } else setError(`Word #${String(wrong + 1)} doesn’t match. Check your written copy.`);
          }}
        />
        <Button
          label="Show the words again"
          variant="outline"
          onPress={() => {
            setStep('show');
          }}
        />
      </Card>
    );
  }

  return (
    <PasswordStep
      phrase={() => words.join(' ')}
      network={network}
      label="Create wallet"
      onBack={() => {
        setStep('show');
      }}
    />
  );
}

function ImportWallet({ network, onBack }: { network: PearlNetwork; onBack: () => void }) {
  const phrase = useRef('');
  // Drop the typed phrase when this screen goes away (after the wallet is saved, or on back).
  useEffect(
    () => () => {
      phrase.current = '';
    },
    [],
  );
  const [step, setStep] = useState<'phrase' | 'password'>('phrase');
  const [error, setError] = useState<string | null>(null);

  if (step === 'password') {
    return (
      <PasswordStep
        phrase={() => phrase.current}
        network={network}
        label="Import wallet"
        onBack={() => {
          phrase.current = '';
          setStep('phrase');
        }}
      />
    );
  }
  return (
    <>
      <NoCapture />
      <Card>
        <Field
          label="Recovery phrase"
          hint="The 12 or 24 words, separated by spaces."
          multiline
          importantForAutofill="no"
          autoComplete="off"
          keyboardType="visible-password"
          onChangeText={(t) => (phrase.current = t)}
        />
        {error && <Alert>{error}</Alert>}
        <Button
          label="Continue"
          onPress={() => {
            const p = normalizeMnemonic(phrase.current);
            if (!isValidMnemonic(p)) {
              setError('That isn’t a valid recovery phrase. Check the words and their order.');
              return;
            }
            phrase.current = p;
            setError(null);
            setStep('password');
          }}
        />
        <Button
          label="Back"
          variant="outline"
          onPress={() => {
            phrase.current = '';
            onBack();
          }}
        />
      </Card>
    </>
  );
}

export function Onboarding() {
  const { tip, error, retry } = useChainTip();
  const [mode, setMode] = useState<'choose' | 'create' | 'import'>('choose');

  const known = tip !== null && Object.hasOwn(NETWORKS, tip.network);
  if (!tip || !known) {
    return (
      <Screen scroll={false}>
        {error || tip ? (
          <View style={styles.center}>
            <Alert>
              {error ??
                `The Erica CFO Labs server is on an unknown network (${tip?.network ?? ''}).`}
            </Alert>
            <Button label="Try again" onPress={retry} />
          </View>
        ) : (
          <Loading label="Connecting to Erica CFO Labs…" />
        )}
      </Screen>
    );
  }
  const network = tip.network as PearlNetwork;
  const banner = networkBanner(network);
  return (
    <Screen>
      <Title>Erica CFO Labs Wallet</Title>
      {banner && <Alert tone="amber">{banner.text}</Alert>}
      {mode === 'choose' && (
        <Card>
          <Body>
            A Pearl (PRL) wallet that keeps your keys on this phone. Erica CFO Labs never sees your
            recovery phrase or password, and can’t move your PRL.
          </Body>
          <Button
            label="Create a new wallet"
            onPress={() => {
              setMode('create');
            }}
          />
          <Button
            label="Import a recovery phrase"
            variant="outline"
            onPress={() => {
              setMode('import');
            }}
          />
        </Card>
      )}
      {mode === 'create' && (
        <CreateWallet
          network={network}
          onBack={() => {
            setMode('choose');
          }}
        />
      )}
      {mode === 'import' && (
        <ImportWallet
          network={network}
          onBack={() => {
            setMode('choose');
          }}
        />
      )}
      <Text style={[styles.hint, { fontFamily: mono }]}>Network: {network}</Text>
    </Screen>
  );
}
