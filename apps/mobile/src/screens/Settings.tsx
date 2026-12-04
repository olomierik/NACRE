import { WrongPasswordError } from '@nacre/wallet-app';
import { WalletError, formatPrl, parsePrl, type PearlNetwork } from '@nacre/wallet-core';
import Constants from 'expo-constants';
import { useEffect, useRef, useState } from 'react';
import { Text } from 'react-native';
import { config } from '../config';
import type { WalletData } from '../data';
import {
  Alert,
  Body,
  Button,
  Card,
  Field,
  PasswordField,
  Screen,
  Title,
  errorText,
  mono,
  styles,
} from '../ui/kit';
import { biometrics, walletSession } from '../wallet';

function BiometricSetting() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [asking, setAsking] = useState(false);
  const password = useRef('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const available = biometrics.available();

  useEffect(() => {
    void biometrics.isEnabled().then(setEnabled);
  }, []);

  if (!available) {
    return (
      <Card>
        <Text style={styles.label}>Biometric unlock</Text>
        <Body muted>Set up Face ID, Touch ID or a fingerprint on this phone to use it here.</Body>
      </Card>
    );
  }

  function turnOn() {
    const pw = password.current;
    if (!pw) return;
    password.current = '';
    setBusy(true);
    setError(null);
    walletSession
      .vaultKey(pw)
      .then(async (key) => {
        try {
          await biometrics.enable(key);
        } finally {
          key.fill(0);
        }
        setEnabled(true);
        setAsking(false);
      })
      .catch((e: unknown) => {
        setError(e instanceof WrongPasswordError ? 'Wrong password.' : errorText(e));
      })
      .finally(() => {
        setBusy(false);
      });
  }

  return (
    <Card>
      <Text style={styles.label}>Biometric unlock</Text>
      <Body muted>
        Unlock and confirm payments with Face ID, Touch ID or your fingerprint. Your password keeps
        working. If the biometrics on this phone change, this turns itself off.
      </Body>
      {enabled ? (
        <Button
          label="Turn off biometric unlock"
          variant="outline"
          onPress={() => {
            void biometrics.disable().then(() => {
              setEnabled(false);
            });
          }}
        />
      ) : asking ? (
        <>
          <PasswordField
            label="Wallet password"
            onChange={(t) => (password.current = t)}
            onSubmit={turnOn}
            autoFocus
          />
          {error && <Alert>{error}</Alert>}
          <Button label="Turn on" onPress={turnOn} busy={busy} />
        </>
      ) : (
        <Button
          label="Turn on biometric unlock"
          onPress={() => {
            setAsking(true);
          }}
          disabled={enabled === null}
        />
      )}
    </Card>
  );
}

function LimitSetting({ data }: { data: WalletData }) {
  const { meta } = data;
  const [limit, setLimit] = useState(
    meta.largeSendLimitGrains === null ? '' : formatPrl(BigInt(meta.largeSendLimitGrains)),
  );
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  function save() {
    let grains: string | null = null;
    if (limit.trim()) {
      try {
        grains = parsePrl(limit.trim()).toString();
      } catch (e) {
        setMessage({ ok: false, text: e instanceof WalletError ? e.message : 'Invalid amount.' });
        return;
      }
    }
    data.saveMeta({ ...meta, largeSendLimitGrains: grains }).then(
      () => {
        setMessage({ ok: true, text: grains === null ? 'Limit removed.' : 'Limit saved.' });
      },
      (e: unknown) => {
        setMessage({ ok: false, text: errorText(e) });
      },
    );
  }

  return (
    <Card>
      <Text style={styles.label}>Large-payment limit</Text>
      <Body muted>
        Payments above this amount, or above a quarter of your balance, need an extra confirmation.
      </Body>
      <Field
        label="Limit in PRL (empty for none)"
        value={limit}
        onChangeText={setLimit}
        keyboardType="decimal-pad"
      />
      {message && (message.ok ? <Body muted>{message.text}</Body> : <Alert>{message.text}</Alert>)}
      <Button label="Save limit" variant="outline" onPress={save} />
    </Card>
  );
}

export function Settings({
  network,
  data,
  onRemove,
}: {
  network: PearlNetwork;
  data: WalletData;
  onRemove: () => void;
}) {
  return (
    <Screen>
      <Title>Settings</Title>
      <BiometricSetting />
      <LimitSetting data={data} />
      <Card>
        <Button
          label="Lock now"
          variant="outline"
          onPress={() => {
            walletSession.lock();
          }}
        />
        <Button label="Remove wallet from this phone" variant="destructive" onPress={onRemove} />
      </Card>
      <Text style={[styles.hint, { fontFamily: mono }]}>
        Network {network} · Server {config.apiUrl} · App {Constants.expoConfig?.version ?? ''}
      </Text>
    </Screen>
  );
}
