import {
  WrongPasswordError,
  assessRecipient,
  isFeeHigh,
  isLargeSend,
  rememberRecipient,
  spendableUtxos,
  type FeeEstimate,
} from '@nacre/wallet-app';
import {
  WalletError,
  formatPrl,
  parsePrl,
  planSweep,
  planTransaction,
  type PearlNetwork,
  type TxPlan,
} from '@nacre/wallet-core';
import * as Clipboard from 'expo-clipboard';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { WalletData } from '../data';
import {
  AddressText,
  Alert,
  Body,
  Button,
  Card,
  Check,
  CopyButton,
  Field,
  Loading,
  PasswordField,
  Prl,
  Screen,
  Title,
  errorText,
  styles,
} from '../ui/kit';
import { colors } from '../ui/theme';
import { biometrics, walletFetch, walletSession } from '../wallet';

type FeeLevel = 'slow' | 'normal' | 'fast';
const LEVELS: { level: FeeLevel; label: string }[] = [
  { level: 'slow', label: 'Slow' },
  { level: 'normal', label: 'Normal' },
  { level: 'fast', label: 'Fast' },
];

function FeePicker({
  fees,
  level,
  onChange,
}: {
  fees: FeeEstimate | null;
  level: FeeLevel;
  onChange: (l: FeeLevel) => void;
}) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>Network fee</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {LEVELS.map(({ level: l, label }) => (
          <Pressable
            key={l}
            accessibilityRole="radio"
            accessibilityState={{ selected: l === level }}
            onPress={() => {
              onChange(l);
            }}
            style={[
              styles.card,
              { flex: 1, padding: 10, gap: 2 },
              l === level && { borderColor: colors.lilac },
            ]}
          >
            <Text style={styles.body}>{label}</Text>
            <Text style={styles.hint}>{fees ? `${fees[l]} grains/vB` : '…'}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** Review: the whole address, amount, fee and total; then biometrics or the password. */
function Review({
  plan,
  to,
  label,
  data,
  onBack,
  onSent,
}: {
  plan: TxPlan;
  to: string;
  label: string | undefined;
  data: WalletData;
  onBack: () => void;
  onSent: (txid: string) => void;
}) {
  const spendable = data.snapshot?.spendableGrains ?? 0n;
  const limit =
    data.meta.largeSendLimitGrains === null ? null : BigInt(data.meta.largeSendLimitGrains);
  const large = isLargeSend(plan.sendGrains, spendable, limit);
  const feeHigh = isFeeHigh(plan.feeGrains, plan.sendGrains);
  const [largeOk, setLargeOk] = useState(false);
  const [feeOk, setFeeOk] = useState(false);
  const [bio, setBio] = useState(false);
  const password = useRef('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const blocked = (large && !largeOk) || (feeHigh && !feeOk);

  useEffect(() => {
    void biometrics.isEnabled().then((on) => {
      setBio(on && biometrics.available());
    });
  }, []);

  async function signAndSend() {
    const signed = walletSession.sign(plan);
    const { txid } = await walletFetch<{ txid: string }>('/wallet/broadcast', {
      rawTxHex: signed.hex,
    });
    onSent(txid);
  }

  function run(confirm: () => Promise<boolean>) {
    setBusy(true);
    setError(null);
    confirm()
      .then(async (ok) => {
        if (ok) await signAndSend();
        else setBusy(false);
      })
      .catch((e: unknown) => {
        setBusy(false);
        setError(e instanceof WrongPasswordError ? 'Wrong password.' : errorText(e));
      });
  }

  const withBiometrics = () => {
    run(async () => {
      const read = await biometrics.read(`Send ${formatPrl(plan.sendGrains)} PRL`);
      if (read.kind === 'cancelled') return false;
      if (read.kind === 'gone') {
        setBio(false);
        throw new Error('Biometrics changed on this phone. Confirm with your password.');
      }
      try {
        await walletSession.confirmKey(read.key);
      } finally {
        read.key.fill(0);
      }
      return true;
    });
  };

  const withPassword = () => {
    const pw = password.current;
    if (!pw) return;
    password.current = '';
    run(async () => {
      await walletSession.confirmPassword(pw);
      return true;
    });
  };

  return (
    <Screen>
      <Title>Review payment</Title>
      <Card>
        <Body muted>
          Check the whole address against the one you were given, especially the highlighted middle.
        </Body>
        {label && <Text style={styles.label}>{label}</Text>}
        <AddressText address={to} compare />
        <View style={styles.row}>
          <Text style={styles.hint}>Amount</Text>
          <Prl grains={plan.sendGrains} />
        </View>
        <View style={styles.row}>
          <Text style={styles.hint}>
            Network fee ({plan.feeRate.toString()} grains/vB × {plan.vsize} vB)
          </Text>
          <Prl grains={plan.feeGrains} />
        </View>
        <View style={styles.row}>
          <Text style={styles.label}>Total</Text>
          <Prl grains={plan.sendGrains + plan.feeGrains} />
        </View>
      </Card>
      {large && (
        <Check value={largeOk} onChange={setLargeOk}>
          This is a large payment (
          {limit !== null && plan.sendGrains > limit
            ? 'above your limit'
            : 'more than a quarter of your balance'}
          ). I have checked the address and amount.
        </Check>
      )}
      {feeHigh && (
        <Check value={feeOk} onChange={setFeeOk}>
          The fee is more than 10% of the amount. I want to pay {formatPrl(plan.feeGrains)} PRL in
          fees anyway.
        </Check>
      )}
      {error && <Alert>{error}</Alert>}
      {bio && (
        <Button
          label={`Send ${formatPrl(plan.sendGrains)} PRL with biometrics`}
          onPress={withBiometrics}
          disabled={blocked}
          busy={busy}
        />
      )}
      <Card>
        <PasswordField
          label="Wallet password"
          onChange={(t) => (password.current = t)}
          onSubmit={withPassword}
        />
        <Button
          label={busy ? 'Signing and sending…' : `Send ${formatPrl(plan.sendGrains)} PRL`}
          variant={bio ? 'outline' : 'primary'}
          onPress={withPassword}
          disabled={blocked}
          busy={busy}
        />
      </Card>
      <Button label="Back" variant="outline" onPress={onBack} disabled={busy} />
      <Body muted>
        The transaction is signed on this phone. Only the signed transaction is sent to the network.
      </Body>
    </Screen>
  );
}

export function Send({
  network,
  data,
  initialTo,
}: {
  network: PearlNetwork;
  data: WalletData;
  initialTo?: string;
}) {
  const { snapshot, fees, meta } = data;
  const [to, setTo] = useState(initialTo ?? '');
  const [pasted, setPasted] = useState(false);
  const [amount, setAmount] = useState('');
  const [max, setMax] = useState(false);
  const [level, setLevel] = useState<FeeLevel>('normal');
  const [plan, setPlan] = useState<TxPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const own = useMemo(() => snapshot?.addresses.map((a) => a.address) ?? [], [snapshot]);

  if (!snapshot) return <Loading label="Loading your coins…" />;

  const target = to.trim();
  const assessed = target ? assessRecipient(target, network, meta, own) : null;
  const check = assessed?.check ?? null;

  let amountGrains: bigint | null = null;
  let amountError: string | null = null;
  if (!max && amount.trim()) {
    try {
      amountGrains = parsePrl(amount.trim());
      if (amountGrains === 0n) amountError = 'Enter an amount above zero.';
    } catch (e) {
      amountError = e instanceof WalletError ? e.message : 'Invalid amount.';
    }
  }
  const feeRate = fees ? BigInt(fees[level]) : null;
  const ready =
    check?.ok === true &&
    feeRate !== null &&
    (max || (amountGrains !== null && amountError === null));

  if (sent) {
    return (
      <Screen>
        <Title>Payment sent</Title>
        <Card>
          <Body>
            Payment sent to the network. It shows as pending in History until it is mined.
          </Body>
          <AddressText address={sent} />
          <CopyButton value={sent} label="Copy transaction ID" />
          <Button
            label="New payment"
            variant="outline"
            onPress={() => {
              setSent(null);
              setTo('');
              setAmount('');
              setMax(false);
              setPasted(false);
            }}
          />
        </Card>
      </Screen>
    );
  }

  if (plan && check?.ok) {
    return (
      <Review
        plan={plan}
        to={check.address}
        label={assessed?.saved?.label}
        data={data}
        onBack={() => {
          setPlan(null);
        }}
        onSent={(txid) => {
          void data.saveMeta(rememberRecipient(meta, check.address));
          data.refresh();
          setPlan(null);
          setSent(txid);
        }}
      />
    );
  }

  function review() {
    if (!check?.ok || feeRate === null || !snapshot) return;
    try {
      setPlanError(null);
      const utxos = spendableUtxos(snapshot);
      setPlan(
        max
          ? planSweep({ network, utxos, to: check.address, feeRate })
          : planTransaction({
              network,
              utxos,
              recipients: [{ address: check.address, grains: amountGrains ?? 0n }],
              feeRate,
              change: snapshot.nextChange,
            }),
      );
    } catch (err) {
      setPlanError(err instanceof WalletError ? err.message : 'Could not prepare this payment.');
    }
  }

  return (
    <Screen>
      <Title>Send PRL</Title>
      <Card>
        <Field
          label="Recipient address"
          value={to}
          onChangeText={(t) => {
            setTo(t);
            setPasted(false);
          }}
          importantForAutofill="no"
          hint={assessed?.saved ? `Saved as “${assessed.saved.label}”` : undefined}
        />
        <Button
          label="Paste"
          variant="outline"
          onPress={() => {
            void Clipboard.getStringAsync().then((t) => {
              setTo(t.trim());
              setPasted(true);
            });
          }}
        />
        {check && !check.ok && <Alert>{check.message}</Alert>}
        {assessed?.foreignWarning && <Alert tone="amber">{assessed.foreignWarning}</Alert>}
        {assessed?.poisonedLike && (
          <>
            <Alert>
              Possible address poisoning. This address starts and ends like one you’ve used before,
              but the middle is different. Scammers send tiny payments from look-alike addresses so
              you copy theirs by mistake.
            </Alert>
            <AddressText address={assessed.poisonedLike} compare />
          </>
        )}
        {check?.ok && pasted && !assessed?.poisonedLike && (
          <>
            <Body muted>
              Pasted address. Compare it in full with the original: malware can swap clipboard
              contents.
            </Body>
            <AddressText address={check.address} compare />
          </>
        )}
        {assessed?.toSelf && <Body muted>This is one of your own addresses.</Body>}
        {!max && (
          <Field
            label="Amount (PRL)"
            value={amount}
            onChangeText={setAmount}
            keyboardType="decimal-pad"
            hint={amountError ?? undefined}
          />
        )}
        <Check value={max} onChange={setMax}>
          Send all spendable PRL (minus the fee)
        </Check>
        <Text style={styles.hint}>
          Spendable: {formatPrl(snapshot.spendableGrains)} PRL · No USD estimate yet (no PRL price
          source).
        </Text>
        <FeePicker fees={fees} level={level} onChange={setLevel} />
        {planError && <Alert>{planError}</Alert>}
        <Button label="Review payment" onPress={review} disabled={!ready} />
      </Card>
    </Screen>
  );
}
