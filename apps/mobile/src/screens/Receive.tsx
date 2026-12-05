import { NOT_NATIVE_PEARL_WARNING } from '@nacre/wallet-app';
import { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import type { WalletData } from '../data';
import { qrPath } from '../lib/qr';
import { AddressText, Alert, Body, Card, CopyButton, Loading, Screen, Title } from '../ui/kit';

function QrCode({ value }: { value: string }) {
  const { path, size } = useMemo(() => qrPath(value), [value]);
  return (
    <View style={{ alignSelf: 'center', backgroundColor: '#fff', borderRadius: 12, padding: 4 }}>
      <Svg
        width={220}
        height={220}
        viewBox={`0 0 ${String(size)} ${String(size)}`}
        accessibilityLabel="QR code of your address"
      >
        <Path d={path} fill="#000" />
      </Svg>
    </View>
  );
}

export function Receive({ data }: { data: WalletData }) {
  const next = data.snapshot?.nextReceive;
  if (!next) return <Loading label="Finding your next address…" />;
  return (
    <Screen>
      <Title>Receive PRL</Title>
      <Card>
        <QrCode value={next.address} />
        <AddressText address={next.address} compare />
        <CopyButton value={next.address} label="Copy address" />
        <Body muted>
          A fresh address each time keeps your payments private. Older addresses keep working.
        </Body>
      </Card>
      <Alert tone="amber">{NOT_NATIVE_PEARL_WARNING}</Alert>
    </Screen>
  );
}
