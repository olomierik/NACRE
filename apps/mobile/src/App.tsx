import type { PearlNetwork } from '@nacre/wallet-core';
import { enableAppSwitcherProtectionAsync } from 'expo-screen-capture';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useState } from 'react';
import { AppState, BackHandler, Pressable, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { useWalletData, useWalletStatus } from './data';
import { createBackgroundLock } from './lib/background-lock';
import { AddressBook } from './screens/AddressBook';
import { Home } from './screens/Home';
import { Onboarding } from './screens/Onboarding';
import { Receive } from './screens/Receive';
import { RemoveWallet } from './screens/RemoveWallet';
import { Send } from './screens/Send';
import { Settings } from './screens/Settings';
import { Unlock } from './screens/Unlock';
import { Loading, Screen, styles } from './ui/kit';
import { colors } from './ui/theme';
import { walletSession } from './wallet';

type Tab = 'home' | 'receive' | 'send' | 'contacts' | 'settings';
const TABS: { tab: Tab; label: string }[] = [
  { tab: 'home', label: 'Wallet' },
  { tab: 'receive', label: 'Receive' },
  { tab: 'send', label: 'Send' },
  { tab: 'contacts', label: 'Contacts' },
  { tab: 'settings', label: 'Settings' },
];

function TabBar({ tab, onChange }: { tab: Tab; onChange: (t: Tab) => void }) {
  return (
    <SafeAreaView edges={['bottom']} style={{ backgroundColor: colors.card }}>
      <View
        accessibilityRole="tablist"
        style={{ flexDirection: 'row', borderTopColor: colors.border, borderTopWidth: 1 }}
      >
        {TABS.map(({ tab: t, label }) => (
          <Pressable
            key={t}
            accessibilityRole="tab"
            accessibilityState={{ selected: t === tab }}
            onPress={() => {
              onChange(t);
            }}
            style={{ flex: 1, alignItems: 'center', paddingVertical: 12 }}
          >
            <Text style={[styles.hint, t === tab && { color: colors.text, fontWeight: '600' }]}>
              {label}
            </Text>
          </Pressable>
        ))}
      </View>
    </SafeAreaView>
  );
}

function UnlockedWallet({ network, onRemove }: { network: PearlNetwork; onRemove: () => void }) {
  const data = useWalletData(network);
  const [tab, setTab] = useState<Tab>('home');
  const [payTo, setPayTo] = useState<string | undefined>(undefined);
  const [protect, setProtect] = useState(false);

  // Android back button: return to the wallet tab before leaving the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (tab === 'home') return false;
      setTab('home');
      return true;
    });
    return () => {
      sub.remove();
    };
  }, [tab]);

  let body;
  if (tab === 'home') {
    body = (
      <Home
        network={network}
        data={data}
        onReceive={() => {
          setTab('receive');
        }}
        onSend={() => {
          setPayTo(undefined);
          setProtect(false);
          setTab('send');
        }}
        onProtect={() => {
          setPayTo(undefined);
          setProtect(true);
          setTab('send');
        }}
      />
    );
  } else if (tab === 'receive') body = <Receive data={data} />;
  else if (tab === 'send')
    body = (
      <Send
        key={protect ? 'protect' : (payTo ?? '')}
        network={network}
        data={data}
        protect={protect}
        onDone={() => {
          setProtect(false);
          setTab('home');
        }}
        {...(payTo ? { initialTo: payTo } : {})}
      />
    );
  else if (tab === 'contacts') {
    body = (
      <AddressBook
        network={network}
        data={data}
        onPay={(address) => {
          setPayTo(address);
          setProtect(false);
          setTab('send');
        }}
      />
    );
  } else body = <Settings network={network} data={data} onRemove={onRemove} />;

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1 }}>{body}</View>
      <TabBar
        tab={tab}
        onChange={(t) => {
          if (t === 'send') setPayTo(undefined);
          setProtect(false);
          setTab(t);
        }}
      />
    </View>
  );
}

function Root() {
  const status = useWalletStatus();
  const [removing, setRemoving] = useState(false);
  const backgroundLock = useMemo(
    () =>
      createBackgroundLock({
        lock: () => {
          walletSession.lock();
        },
      }),
    [],
  );

  useEffect(() => {
    void walletSession.load();
    // iOS: blur the app in the app switcher so balances and phrases don't show there.
    enableAppSwitcherProtectionAsync().catch(() => undefined);
    const sub = AppState.addEventListener('change', (s) => {
      backgroundLock.onChange(s);
    });
    return () => {
      sub.remove();
    };
  }, [backgroundLock]);

  if (removing && status.state !== 'none') {
    return (
      <RemoveWallet
        onDone={() => {
          setRemoving(false);
        }}
      />
    );
  }
  switch (status.state) {
    case 'loading':
      return (
        <Screen scroll={false}>
          <Loading label="Opening wallet…" />
        </Screen>
      );
    case 'none':
      return <Onboarding />;
    case 'locked':
      return (
        <Unlock
          onRemove={() => {
            setRemoving(true);
          }}
        />
      );
    case 'unlocked':
      return (
        <UnlockedWallet
          network={status.network}
          onRemove={() => {
            setRemoving(true);
          }}
        />
      );
  }
}

export function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      {/* Any touch counts as activity for the 5-minute auto-lock. */}
      <View
        style={{ flex: 1, backgroundColor: colors.background }}
        onTouchStart={() => {
          walletSession.touch();
        }}
      >
        <Root />
      </View>
    </SafeAreaProvider>
  );
}
