import { VaultKeyError, WrongPasswordError } from '@nacre/wallet-app';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Body, Button, Card, PasswordField, Screen, Title, errorText } from '../ui/kit';
import { biometrics, walletSession } from '../wallet';

const CHANGED =
  'Biometrics changed on this phone, so biometric unlock was turned off. Unlock with your password, then turn it on again in Settings.';

export function Unlock({ onRemove }: { onRemove: () => void }) {
  const password = useRef('');
  const [bio, setBio] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const tried = useRef(false);

  const withBiometrics = useCallback(async () => {
    setError(null);
    const read = await biometrics.read('Unlock your Erica CFO Labs wallet');
    if (read.kind === 'cancelled') return;
    if (read.kind === 'gone') {
      setBio(false);
      setError(CHANGED);
      return;
    }
    try {
      await walletSession.unlockWithKey(read.key);
    } catch (e) {
      if (e instanceof VaultKeyError) {
        await biometrics.disable();
        setBio(false);
        setError(CHANGED);
      } else setError(errorText(e));
    } finally {
      read.key.fill(0);
    }
  }, []);

  useEffect(() => {
    void biometrics.isEnabled().then((on) => {
      const usable = on && biometrics.available();
      setBio(usable);
      // Prompt once when the screen opens.
      if (usable && !tried.current) {
        tried.current = true;
        void withBiometrics();
      }
    });
  }, [withBiometrics]);

  function submit() {
    const pw = password.current;
    if (!pw) return;
    password.current = '';
    setError(null);
    setProgress(0);
    walletSession.unlock(pw, { onProgress: setProgress }).catch((e: unknown) => {
      setProgress(null);
      setError(e instanceof WrongPasswordError ? 'Wrong password.' : errorText(e));
    });
  }

  return (
    <Screen>
      <Title>Unlock wallet</Title>
      <Card>
        <Body muted>Your wallet is encrypted on this phone.</Body>
        {bio && (
          <Button
            label="Unlock with biometrics"
            onPress={() => void withBiometrics()}
            disabled={progress !== null}
          />
        )}
        <PasswordField
          label="Wallet password"
          onChange={(t) => (password.current = t)}
          onSubmit={submit}
          autoFocus={!bio}
        />
        {error && <Alert>{error}</Alert>}
        {progress !== null && <Body muted>Unlocking… {Math.round(progress * 100)}%</Body>}
        <Button
          label="Unlock"
          variant={bio ? 'outline' : 'primary'}
          onPress={submit}
          busy={progress !== null}
        />
      </Card>
      <Button label="Forgot password? Remove and restore" variant="outline" onPress={onRemove} />
    </Screen>
  );
}
