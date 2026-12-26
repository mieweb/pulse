import { useCallback, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  type TextInputProps,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ButtonPair } from '@/components/button-pair';
import { Icon, type IconName } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Radius, Spacing } from '@/constants/theme';
import { useToast } from '@/features/toast/toast-provider';
import { useTheme } from '@/hooks/use-theme';
import { DownloadProgress } from './project-download';
import type { SharingState } from './sharing';

export type Session = NonNullable<SharingState['current']>;
export type Beat = Session['revision']['beats'][number];

const SYNCING_GUIDE_URL =
  'https://github.com/mieweb/pulse/blob/main/docs/persistence.md#edit-a-pulse-together';

function SyncingGuideLink({ disabled }: { disabled?: boolean }) {
  const { showToast } = useToast();
  return (
    <PrimaryButton
      testID="sharing.syncingGuide"
      label="Learn more about syncing"
      accessibilityRole="link"
      accessibilityHint="Opens the syncing guide on GitHub"
      icon="arrow.up.right"
      variant="card"
      truncate="never"
      disabled={disabled}
      style={styles.guide}
      onPress={() =>
        Linking.openURL(SYNCING_GUIDE_URL).catch(() =>
          showToast({ kind: 'error', title: 'Couldn’t open the syncing guide' }),
        )
      }
    />
  );
}

export function useOperation() {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (task: () => void | Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setError(null);
    setBusy(true);
    try {
      await task();
    } catch (e) {
      // Never log invitations, input text or errors containing connection details.
      setError(e instanceof Error ? e.message : 'Couldn’t finish. Try again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, error, run };
}

type Action = ComponentProps<typeof PrimaryButton>;

/** Only the short navigation row stays fixed. Large text and keyboards can scroll every form. */
export function Page({
  title,
  back,
  backLabel = 'Back',
  action,
  additionalAction,
  sheet = false,
  showSyncingGuide,
  error,
  children,
}: {
  title: string;
  back: () => void;
  backLabel?: string;
  action?: Action;
  additionalAction?: Action;
  sheet?: boolean;
  showSyncingGuide?: boolean;
  error?: string | null;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const previous = {
    testID: 'sharing.back',
    label: backLabel,
    variant: 'card' as const,
    onPress: back,
  };
  const content = (
    <ThemedView
      type="groupedBackground"
      style={[
        sheet ? styles.sheet : styles.fill,
        {
          paddingHorizontal: Spacing.three,
          paddingTop: sheet ? 0 : insets.top,
          paddingBottom: insets.bottom + Spacing.two,
        },
      ]}>
      <KeyboardAvoidingView behavior="padding" style={sheet ? styles.shrink : styles.fill}>
        <ScrollView
          style={sheet && styles.shrink}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          automaticallyAdjustsScrollIndicatorInsets={false}>
          <ThemedText type="title2" accessibilityRole="header">
            {title}
          </ThemedText>
          {children}
          {showSyncingGuide && <SyncingGuideLink disabled={action?.busy} />}
        </ScrollView>
        {!!error && (
          <ThemedText
            type="footnote"
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={styles.error}>
            {error}
          </ThemedText>
        )}
        {action && additionalAction ? (
          <InvitationActions back={previous} share={action} offer={additionalAction} />
        ) : action ? (
          <ButtonPair secondary={previous} primary={{ testID: 'sharing.primary', ...action }} />
        ) : (
          <PrimaryButton {...previous} />
        )}
      </KeyboardAvoidingView>
    </ThemedView>
  );
  if (!sheet) return content;
  return (
    <View
      style={[styles.backdrop, { paddingTop: insets.top }]}
      onAccessibilityEscape={back}
      accessibilityViewIsModal>
      {content}
    </View>
  );
}

function InvitationActions({ back, share, offer }: { back: Action; share: Action; offer: Action }) {
  const { width, fontScale } = useWindowDimensions();
  const stacked = width / fontScale < 320;
  return (
    <View style={[styles.actions, !stacked && styles.inline]}>
      <PrimaryButton {...back} truncate="never" style={!stacked && styles.compact} />
      <PrimaryButton
        testID="sharing.primary"
        {...share}
        truncate="never"
        style={!stacked && [styles.fill, styles.compact]}
      />
      <PrimaryButton
        {...offer}
        truncate="never"
        style={!stacked && [styles.fill, styles.compact]}
      />
    </View>
  );
}

export function Row({
  title,
  testID,
  detail,
  icon,
  onPress,
  disabled,
  destructive,
}: {
  title: string;
  testID?: string;
  detail?: string;
  icon?: IconName;
  onPress: () => void;
  disabled?: boolean;
  destructive?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      testID={testID}
      disabled={disabled}
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: pressed ? theme.backgroundSelected : theme.card,
          opacity: disabled ? 0.55 : 1,
        },
      ]}
      onPress={onPress}>
      {icon && <Icon name={icon} size={20} tintColor={destructive ? theme.accent : theme.text} />}
      <View style={styles.fill}>
        <ThemedText type="headline" themeColor={destructive ? 'accent' : 'text'}>
          {title}
        </ThemedText>
        {!!detail && (
          <ThemedText type="subheadline" themeColor="textSecondary">
            {detail}
          </ThemedText>
        )}
      </View>
      <Icon name="chevron.right" size={14} tintColor={theme.textSecondary} />
    </Pressable>
  );
}

export function Field({ label, ...input }: TextInputProps & { label: string }) {
  const theme = useTheme();
  return (
    <View style={styles.field}>
      <ThemedText type="subheadlineEmphasized">{label}</ThemedText>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={theme.textSecondary}
        style={[
          styles.input,
          { color: theme.text, backgroundColor: theme.card },
          input.multiline && styles.multiline,
        ]}
        {...input}
      />
    </View>
  );
}

export function Status({ session, preparing = false }: { session: Session; preparing?: boolean }) {
  const { owner, host, hosting, status } = session;
  return (
    <ThemedView type="card" style={styles.card}>
      {(preparing || session.download) && (
        <ThemedText type="headline">{session.revision.title || 'Untitled'}</ThemedText>
      )}
      <ThemedText type="subheadlineEmphasized">
        Owner · {owner}
        {session.role === 'owner' ? ' (you)' : ''}
      </ThemedText>
      <ThemedText type="subheadline">
        Host · {host || (hosting ? 'This device' : 'None connected')}
      </ThemedText>
      {session.download || preparing ? (
        <DownloadProgress project={session} />
      ) : (
        <ThemedText type="footnote" accessibilityLiveRegion="polite" themeColor="textSecondary">
          {status}
        </ThemedText>
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0, 0, 0, 0.4)' },
  sheet: {
    flexShrink: 1,
    maxHeight: '100%',
    borderTopLeftRadius: Radius.card,
    borderTopRightRadius: Radius.card,
  },
  shrink: { flexShrink: 1, flexGrow: 0 },
  fill: { flex: 1 },
  guide: { marginTop: 'auto' },
  actions: { gap: Spacing.two, marginTop: Spacing.two },
  inline: { flexDirection: 'row' },
  compact: { minWidth: 60, paddingHorizontal: Spacing.one },
  content: { flexGrow: 1, gap: Spacing.two, paddingVertical: Spacing.three },
  error: { paddingVertical: Spacing.two },
  row: {
    minHeight: 52,
    borderRadius: Radius.row,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    padding: Spacing.three,
  },
  card: { padding: Spacing.three, borderRadius: Radius.card, gap: Spacing.one },
  field: { gap: Spacing.one, marginTop: Spacing.two },
  input: {
    fontSize: 17,
    minHeight: 48,
    borderRadius: Radius.row,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  multiline: { minHeight: 105, textAlignVertical: 'top' },
});
