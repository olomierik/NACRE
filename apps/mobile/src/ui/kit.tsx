import { formatPrl } from '@nacre/wallet-core';
import { splitForComparison } from '@nacre/wallet-app';
import * as Clipboard from 'expo-clipboard';
import { useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, radius } from './theme';

export const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

export function Screen({ children, scroll = true }: { children: ReactNode; scroll?: boolean }) {
  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      {scroll ? (
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.content, { flex: 1 }]}>{children}</View>
      )}
    </SafeAreaView>
  );
}

export function Title({ children }: { children: ReactNode }) {
  return (
    <Text style={styles.title} accessibilityRole="header">
      {children}
    </Text>
  );
}

export function Body({ children, muted }: { children: ReactNode; muted?: boolean }) {
  return <Text style={[styles.body, muted && { color: colors.mutedText }]}>{children}</Text>;
}

export function Card({ children }: { children: ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled,
  busy,
}: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'outline' | 'destructive';
  disabled?: boolean;
  busy?: boolean;
}) {
  const off = disabled === true || busy === true;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: off, busy: busy === true }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        variant === 'primary' && { backgroundColor: colors.primary },
        variant === 'outline' && { borderColor: colors.input, borderWidth: 1 },
        variant === 'destructive' && { backgroundColor: colors.destructive },
        (off || pressed) && { opacity: off ? 0.45 : 0.8 },
      ]}
    >
      {busy ? (
        <ActivityIndicator color={variant === 'primary' ? colors.primaryText : colors.text} />
      ) : (
        <Text
          style={[
            styles.buttonText,
            { color: variant === 'primary' ? colors.primaryText : colors.text },
          ]}
        >
          {label}
        </Text>
      )}
    </Pressable>
  );
}

export function Field({
  label,
  hint,
  ...input
}: TextInputProps & { label: string; hint?: string | undefined }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.mutedText}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        {...input}
        style={[styles.input, input.multiline && { minHeight: 96, textAlignVertical: 'top' }]}
      />
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

/**
 * A password field whose value never enters React state: the latest text sits in a ref
 * owned by the caller and is cleared after use.
 */
export function PasswordField({
  label,
  onChange,
  onSubmit,
  isNew,
  autoFocus,
}: {
  label: string;
  onChange: (text: string) => void;
  onSubmit?: () => void;
  isNew?: boolean;
  autoFocus?: boolean;
}) {
  return (
    <Field
      label={label}
      secureTextEntry
      autoComplete={isNew ? 'new-password' : 'current-password'}
      textContentType={isNew ? 'newPassword' : 'password'}
      importantForAutofill="no"
      onChangeText={onChange}
      onSubmitEditing={onSubmit}
      autoFocus={autoFocus === true}
      returnKeyType="done"
    />
  );
}

export function Alert({ children, tone = 'red' }: { children: ReactNode; tone?: 'red' | 'amber' }) {
  const color = tone === 'red' ? colors.destructive : colors.warning;
  return (
    <View
      accessibilityRole="alert"
      style={[styles.alert, { borderColor: color, backgroundColor: `${color}1f` }]}
    >
      <Text style={[styles.body, { color }]}>{children}</Text>
    </View>
  );
}

export function Check({
  value,
  onChange,
  children,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      onPress={() => {
        onChange(!value);
      }}
      style={styles.check}
    >
      <Switch value={value} onValueChange={onChange} />
      <Text style={[styles.body, { flex: 1 }]}>{children}</Text>
    </Pressable>
  );
}

export function Prl({
  grains,
  signed = false,
  large,
}: {
  grains: bigint;
  signed?: boolean;
  large?: boolean;
}) {
  const text = `${signed && grains > 0n ? '+' : ''}${formatPrl(grains)} PRL`;
  return (
    <Text style={[large ? styles.big : styles.body, { fontVariant: ['tabular-nums'] }]}>
      {text}
    </Text>
  );
}

/** The whole address, with the middle highlighted so it gets checked too (rule 3). */
export function AddressText({ address, compare }: { address: string; compare?: boolean }) {
  if (!compare)
    return (
      <Text style={styles.address} selectable>
        {address}
      </Text>
    );
  const [start, middle, end] = splitForComparison(address);
  return (
    <Text style={styles.address} selectable>
      <Text style={{ color: colors.lilac }}>{start}</Text>
      <Text style={{ backgroundColor: colors.muted }}>{middle}</Text>
      <Text style={{ color: colors.lilac }}>{end}</Text>
    </Text>
  );
}

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="outline"
      label={copied ? 'Copied' : label}
      onPress={() => {
        void Clipboard.setStringAsync(value).then(() => {
          setCopied(true);
          setTimeout(() => {
            setCopied(false);
          }, 1500);
        });
      }}
    />
  );
}

export function Loading({ label }: { label: string }) {
  return (
    <View style={styles.center}>
      <ActivityIndicator color={colors.text} accessibilityLabel={label} />
      <Text style={styles.hint}>{label}</Text>
    </View>
  );
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : 'Something went wrong.';
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, gap: 16 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  title: { color: colors.text, fontSize: 24, fontWeight: '600' },
  body: { color: colors.text, fontSize: 15, lineHeight: 22 },
  big: { color: colors.text, fontSize: 32, fontWeight: '600' },
  label: { color: colors.text, fontSize: 14, fontWeight: '500' },
  hint: { color: colors.mutedText, fontSize: 13, lineHeight: 18 },
  card: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius,
    padding: 16,
    gap: 12,
  },
  button: {
    minHeight: 48,
    borderRadius: radius,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  buttonText: { fontSize: 16, fontWeight: '600' },
  input: {
    color: colors.text,
    borderColor: colors.input,
    borderWidth: 1,
    borderRadius: radius,
    paddingHorizontal: 12,
    paddingVertical: 12,
    fontSize: 16,
  },
  alert: { borderWidth: 1, borderRadius: radius, padding: 12 },
  check: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  address: { color: colors.text, fontFamily: mono, fontSize: 14, lineHeight: 20 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
});
