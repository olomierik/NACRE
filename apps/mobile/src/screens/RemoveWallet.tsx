import { useState } from 'react';
import { Alert, Body, Button, Card, Field, Screen, Title } from '../ui/kit';
import { removeWallet } from '../wallet';

/** `onDone` runs after removal or on cancel. */
export function RemoveWallet({ onDone }: { onDone: () => void }) {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Screen>
      <Title>Remove this wallet?</Title>
      <Card>
        <Body>
          The encrypted wallet is deleted from this phone. Your PRL stays on the Pearl network, but
          you can only get it back with your recovery phrase. Without the phrase, it is lost for
          good.
        </Body>
        <Field
          label="Type REMOVE to confirm"
          value={typed}
          onChangeText={setTyped}
          autoCapitalize="characters"
        />
        {error && <Alert>{error}</Alert>}
        <Button
          label="Remove wallet"
          variant="destructive"
          disabled={typed !== 'REMOVE'}
          busy={busy}
          onPress={() => {
            setBusy(true);
            removeWallet().then(onDone, () => {
              setBusy(false);
              setError('Could not remove the wallet. Try again.');
            });
          }}
        />
        <Button label="Cancel" variant="outline" onPress={onDone} disabled={busy} />
      </Card>
    </Screen>
  );
}
