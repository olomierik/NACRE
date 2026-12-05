import { poisoningMatch, validateRecipient } from '@nacre/wallet-app';
import type { PearlNetwork } from '@nacre/wallet-core';
import { useState } from 'react';
import { Text, View } from 'react-native';
import type { WalletData } from '../data';
import {
  AddressText,
  Alert,
  Body,
  Button,
  Card,
  Field,
  Screen,
  Title,
  errorText,
  styles,
} from '../ui/kit';

export function AddressBook({
  network,
  data,
  onPay,
}: {
  network: PearlNetwork;
  data: WalletData;
  onPay: (address: string) => void;
}) {
  const { meta } = data;
  const [address, setAddress] = useState('');
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);

  const target = address.trim();
  const check = target ? validateRecipient(target, network) : null;
  const lookalike =
    check?.ok === true
      ? poisoningMatch(
          check.address,
          meta.addressBook.map((e) => e.address),
          network,
        )
      : null;

  function add() {
    if (!check?.ok) return;
    if (!label.trim()) {
      setError('Give the address a name.');
      return;
    }
    if (meta.addressBook.some((e) => e.address === check.address)) {
      setError('That address is already saved.');
      return;
    }
    data
      .saveMeta({
        ...meta,
        addressBook: [...meta.addressBook, { address: check.address, label: label.trim() }],
      })
      .then(() => {
        setAddress('');
        setLabel('');
        setError(null);
      })
      .catch((e: unknown) => {
        setError(errorText(e));
      });
  }

  return (
    <Screen>
      <Title>Address book</Title>
      <Body muted>Saved on this phone only. Paying a saved address skips retyping it.</Body>
      {meta.addressBook.length === 0 && <Body muted>No saved addresses yet.</Body>}
      {meta.addressBook.map((e) => (
        <Card key={e.address}>
          <Text style={styles.label}>{e.label}</Text>
          <AddressText address={e.address} compare />
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <Button
                label="Pay"
                onPress={() => {
                  onPay(e.address);
                }}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                label="Delete"
                variant="outline"
                onPress={() => {
                  void data.saveMeta({
                    ...meta,
                    addressBook: meta.addressBook.filter((x) => x.address !== e.address),
                  });
                }}
              />
            </View>
          </View>
        </Card>
      ))}
      <Card>
        <Text style={styles.label}>Add an address</Text>
        <Field
          label="Name"
          value={label}
          onChangeText={setLabel}
          maxLength={60}
          autoCapitalize="sentences"
        />
        <Field
          label="Address"
          value={address}
          onChangeText={setAddress}
          importantForAutofill="no"
        />
        {check && !check.ok && <Alert>{check.message}</Alert>}
        {lookalike && (
          <Alert>
            This address starts and ends like a saved one, but the middle is different. Make sure it
            is really a different recipient.
          </Alert>
        )}
        {error && <Alert>{error}</Alert>}
        <Button label="Save address" onPress={add} disabled={!check?.ok} />
      </Card>
    </Screen>
  );
}
