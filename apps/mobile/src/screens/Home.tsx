import { networkBanner, quantumExposedUtxos, type ChainTx } from '@nacre/wallet-app';
import type { PearlNetwork } from '@nacre/wallet-core';
import { FlatList, RefreshControl, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { WalletData } from '../data';
import { Alert, Body, Button, Card, Prl, Title, mono, styles } from '../ui/kit';
import { colors } from '../ui/theme';

function TxRow({ tx }: { tx: ChainTx }) {
  const net = BigInt(tx.netGrains);
  const pending = tx.height === null;
  return (
    <View
      style={[
        styles.row,
        { paddingVertical: 10, borderBottomColor: colors.border, borderBottomWidth: 1 },
      ]}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={styles.body}>{net >= 0n ? 'Received' : 'Sent'}</Text>
        <Text style={[styles.hint, { fontFamily: mono }]} numberOfLines={1} ellipsizeMode="middle">
          {tx.txid}
        </Text>
        <Text style={[styles.hint, pending && { color: colors.warning }]}>
          {pending
            ? 'Pending'
            : `${String(tx.confirmations)} confirmation${tx.confirmations === 1 ? '' : 's'}${tx.time ? ` · ${new Date(tx.time).toLocaleString()}` : ''}`}
        </Text>
      </View>
      <Prl grains={net} signed />
    </View>
  );
}

export function Home({
  network,
  data,
  onReceive,
  onSend,
  onProtect,
}: {
  network: PearlNetwork;
  data: WalletData;
  onReceive: () => void;
  onSend: () => void;
  /** Move coins on Taproot addresses to quantum-resistant P2MR ones. */
  onProtect: () => void;
}) {
  const { snapshot, tip } = data;
  const exposed = snapshot ? quantumExposedUtxos(snapshot) : [];
  const exposedGrains = exposed.reduce((s, u) => s + u.valueGrains, 0n);
  const banner = networkBanner(network);
  const mismatch = tip !== null && tip.network !== network;
  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <FlatList
        style={{ flex: 1 }}
        contentContainerStyle={styles.content}
        data={snapshot?.history ?? []}
        keyExtractor={(t) => t.txid}
        renderItem={({ item }) => <TxRow tx={item} />}
        refreshControl={
          <RefreshControl
            refreshing={data.refreshing}
            onRefresh={data.refresh}
            tintColor={colors.text}
          />
        }
        ListHeaderComponent={
          <View style={{ gap: 16 }}>
            <Title>Wallet</Title>
            {banner && <Alert tone="amber">{banner.text}</Alert>}
            {mismatch && (
              <Alert>
                This wallet is for {network}, but the Erica CFO Labs server is on {tip.network}.
                Balances and payments are unavailable.
              </Alert>
            )}
            {data.error && <Alert>{data.error}</Alert>}
            <Card>
              <Text style={styles.hint}>Balance</Text>
              {snapshot ? (
                <>
                  <Prl grains={snapshot.spendableGrains} large />
                  {snapshot.pendingGrains !== 0n && (
                    <Text style={styles.hint}>
                      Includes <Prl grains={snapshot.pendingGrains} /> pending
                    </Text>
                  )}
                </>
              ) : (
                <Body muted>Loading…</Body>
              )}
              {tip && !tip.synced && (
                <Alert tone="amber">
                  The Erica CFO Labs node is still syncing; balances may be behind.
                </Alert>
              )}
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <View style={{ flex: 1 }}>
                  <Button label="Receive" variant="outline" onPress={onReceive} />
                </View>
                <View style={{ flex: 1 }}>
                  <Button label="Send" onPress={onSend} disabled={!snapshot || mismatch} />
                </View>
              </View>
            </Card>
            {exposed.length > 0 && !mismatch && (
              <Card>
                <Text style={styles.label}>
                  <Prl grains={exposedGrains} /> is on older addresses
                </Text>
                <Body muted>
                  Those addresses show their public key, so a large quantum computer could one day
                  take the coins. New payments already go to quantum-resistant addresses. Move these
                  coins there too; it costs one network fee.
                </Body>
                <Button
                  label="Move to quantum-resistant addresses"
                  variant="outline"
                  onPress={onProtect}
                />
              </Card>
            )}
            <Text style={styles.label}>History</Text>
            {snapshot && snapshot.history.length === 0 && <Body muted>No transactions yet.</Body>}
          </View>
        }
      />
    </SafeAreaView>
  );
}
