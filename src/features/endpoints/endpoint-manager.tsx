import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxTextScale, Radius, Spacing } from '@/constants/theme';
import { useScreenFocused, useScreenFocusEffect } from '@/core/navigation/focus';
import { useTheme } from '@/hooks/use-theme';
import { formatCount } from '@/utils/format';

import { ManagerActions, type ManagerAction } from './endpoint-manager-controls';
import {
  EndpointManagerError,
  type ConnectionChoices,
  type ConnectionReview,
  type EndpointManagerService,
  type EndpointProviderOption,
  type ManagedEndpoint,
} from './manager-contract';

import { ManagerSession } from './manager-session';
import { useManagerPrivacy } from './use-manager-privacy';

const accessLabels: Record<ManagedEndpoint['status'], string> = {
  'authorization-needed': 'Authorization needed',
  'link-only': 'Upload link only',
  connected: 'Connected',
  reconnect: 'Reconnect required',
  unavailable: 'Temporarily unavailable',
};

type Page =
  | { kind: 'list' | 'providers' }
  | { kind: 'detail' | 'rename' | 'remove'; id: string }
  | { kind: 'revoke'; id: string; affected: ManagedEndpoint[] }
  | { kind: 'setup'; provider: EndpointProviderOption; replacing?: ManagedEndpoint }
  | {
      kind: 'review';
      provider: EndpointProviderOption;
      replacing?: ManagedEndpoint;
      review: ConnectionReview;
    }
  | {
      kind: 'choose';
      provider: EndpointProviderOption;
      replacing?: ManagedEndpoint;
      choices: ConnectionChoices;
    };

const nameOf = (endpoint: ManagedEndpoint) => endpoint.nickname || endpoint.displayName;
const messageOf = (error: unknown) =>
  error instanceof EndpointManagerError ? error.message : 'Something went wrong. Please try again.';

function Metadata({ label, value }: { label: string; value: string }) {
  return (
    <View accessible style={styles.field}>
      <ThemedText type="footnote" themeColor="textSecondary">
        {label}
      </ThemedText>
      <ThemedText>{value}</ThemedText>
    </View>
  );
}

export function EndpointManager({
  service,
  onClose,
  onOpenLinks,
  legacyLinks,
}: {
  service: EndpointManagerService;
  onClose(): void;
  onOpenLinks(): void;
  legacyLinks: number;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const focused = useScreenFocused();
  const [rows, setRows] = useState<ManagedEndpoint[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [page, setPage] = useState<Page>({ kind: 'list' });
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [session] = useState(() => new ManagerSession());
  const sessionProviderId =
    page.kind === 'setup' && page.provider.managesSession ? page.provider.id : null;
  const [login, setLogin] = useState<{ providerId: string; signedIn: boolean } | null>(null);
  useEffect(() => {
    if (!sessionProviderId || !focused || !service.sessionOwner) return;
    let stale = false;
    service
      .sessionOwner(sessionProviderId)
      .then((signedIn) => {
        if (!stale) setLogin({ providerId: sessionProviderId, signedIn });
      })
      .catch(() => {
        if (!stale) setError('Couldn’t check sign-in on this device.');
      });
    return () => {
      stale = true;
    };
  }, [service, sessionProviderId, focused]);
  const reload = useCallback(async () => {
    const currentRead = session.startRead();
    try {
      const loaded = await service.list();
      if (!currentRead()) return;
      setRows(loaded);
      setLoadState('ready');
      setPage((current) => {
        const selectedId =
          'id' in current ? current.id : 'replacing' in current ? current.replacing?.id : undefined;
        if (selectedId && !loaded.some((row) => row.id === selectedId)) return { kind: 'list' };
        if (
          current.kind === 'revoke' &&
          current.affected.some(
            (row) => !loaded.some((item) => item.id === row.id && item.grantId === row.grantId),
          )
        ) {
          return { kind: 'detail', id: current.id };
        }
        return current;
      });
    } catch {
      if (currentRead()) {
        setLoadState('failed');
        setRows([]);
        setPage({ kind: 'list' });
      }
    }
  }, [service, session]);

  useScreenFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );
  useEffect(() => () => session.cancel(), [session]);

  const discardChoices = useCallback(
    (choices: ConnectionChoices) => {
      session.cancel();
      setBusy('');
      setInput('');
      setPage((current) =>
        current.kind === 'choose' && current.choices === choices ? { kind: 'list' } : current,
      );
      setError('Sign in again to choose an account.');
    },
    [session],
  );
  const privateChoices = page.kind === 'choose' && page.choices.stillOwned ? page.choices : null;
  const covered = useManagerPrivacy(
    focused,
    rows.some((row) => !!row.authority),
    privateChoices,
    reload,
    discardChoices,
  );

  function go(next: Page) {
    Keyboard.dismiss();
    setError('');
    setInput('');
    setPage(next);
  }

  async function run<T>(
    label: string,
    operation: (signal: AbortSignal) => Promise<T>,
    done: (result: T) => void,
  ) {
    const request = session.start();
    if (!request) return;
    setError('');
    setBusy(label);
    try {
      const result = await operation(request.signal);
      if (!request.signal.aborted) done(result);
    } catch (cause) {
      if (!request.signal.aborted) {
        setError(messageOf(cause));
        void reload(); // A failed check can persist a new access status.
      }
    } finally {
      if (session.finish(request)) setBusy('');
    }
  }

  function back() {
    session.cancel();
    setBusy('');
    if (page.kind === 'list') {
      onClose();
      return;
    }
    if (page.kind === 'choose' || page.kind === 'review' || page.kind === 'setup') {
      go(page.replacing ? { kind: 'detail', id: page.replacing.id } : { kind: 'providers' });
    } else if (page.kind === 'rename' || page.kind === 'remove' || page.kind === 'revoke') {
      go({ kind: 'detail', id: page.id });
    } else {
      go({ kind: 'list' });
    }
    void reload();
  }
  useEffect(() => {
    if (!focused) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      back();
      return true;
    });
    return () => subscription.remove();
  });

  const endpoint = 'id' in page ? rows.find((row) => row.id === page.id) : undefined;
  const providerFor = (endpoint: ManagedEndpoint) =>
    service.providers.find((option) => option.id === endpoint.providerId);
  const begin = (provider: EndpointProviderOption, replacing?: ManagedEndpoint) => {
    setLogin(null);
    go({ kind: 'setup', provider, replacing });
    setInput(replacing?.serviceUrl ?? '');
  };
  function mutation(label: string, op: (signal: AbortSignal) => Promise<void>, next: Page) {
    void run(label, op, () => {
      go(next);
      void reload();
    });
  }

  let title = 'Endpoints';
  let info: ReactNode;
  let field: ReactNode;
  let actions: ManagerAction[] = [];
  let primary: { label: string; onPress(): void; disabled?: boolean } | undefined;
  let backTitle = 'Back';
  const note = (value: string) => <ThemedText themeColor="textSecondary">{value}</ThemedText>;
  const inputField = (label: string, placeholder?: string, url = false) => (
    <View style={styles.field}>
      <ThemedText type="subheadlineEmphasized">{label}</ThemedText>
      <TextInput
        accessibilityLabel={label}
        value={input}
        onChangeText={setInput}
        autoCapitalize={url ? 'none' : 'sentences'}
        autoCorrect={!url}
        spellCheck={!url}
        autoComplete="off"
        textContentType="none"
        importantForAutofill="no"
        secureTextEntry={url && /[?#]/.test(input)}
        keyboardType={url ? 'url' : 'default'}
        returnKeyType="done"
        onSubmitEditing={() => Keyboard.dismiss()}
        placeholder={placeholder}
        placeholderTextColor={theme.textSecondary}
        maxLength={url ? undefined : 80}
        maxFontSizeMultiplier={MaxTextScale}
        style={[
          styles.input,
          { backgroundColor: theme.card, color: theme.text, borderColor: theme.border },
        ]}
      />
    </View>
  );

  if (page.kind === 'list') {
    backTitle = 'Close';
    if (loadState === 'failed') {
      info = note('Couldn’t load your endpoints.');
      primary = { label: 'Try again', onPress: () => void reload() };
    } else if (loadState === 'loading') {
      info = note('Loading endpoints…');
    } else {
      info =
        rows.length > 0 ? (
          note(formatCount(rows.length, 'saved endpoint', 'saved endpoints'))
        ) : (
          <>
            <ThemedText type="headline">No saved endpoints</ThemedText>
            {note('Add a server or connect an account to manage its access here.')}
          </>
        );
      actions = rows.map((row) => ({
        key: row.id,
        label: nameOf(row),
        detail: [
          providerFor(row)?.name || row.providerId,
          accessLabels[row.status],
          row.enabled ? 'Enabled' : 'Disabled',
        ].join(' · '),
        onPress: () => go({ kind: 'detail', id: row.id }),
      }));
      if (legacyLinks)
        actions.push({
          label: 'Pending upload links',
          detail: formatCount(legacyLinks, 'single-use link', 'single-use links'),
          onPress: onOpenLinks,
        });
      primary = { label: 'Add endpoint', onPress: () => go({ kind: 'providers' }) };
    }
  } else if (page.kind === 'providers') {
    title = 'Add endpoint';
    info = note('Choose a provider.');
    actions = service.providers.map((provider) => ({
      key: provider.id,
      label: provider.name,
      detail: provider.unavailableReason ? 'Setup unavailable' : undefined,
      onPress: () => begin(provider),
    }));
  } else if (page.kind === 'setup') {
    const { provider, replacing } = page;
    title = provider.name;
    info = (
      <>
        {note(provider.description)}
        {provider.unavailableReason && <ThemedText>{provider.unavailableReason}</ThemedText>}
      </>
    );
    if (!provider.unavailableReason) {
      if (provider.managesSession && !replacing && login?.providerId === provider.id) {
        const { signIn, signOut } = service;
        if (login.signedIn && signOut) {
          actions.push({
            label: 'Sign out on this device',
            detail: 'Your saved connections will be hidden until you sign in again.',
            onPress: () =>
              mutation(
                'Signing out…',
                async (signal) => {
                  await signOut(provider.id, signal);
                  if (!signal.aborted) {
                    setRows([]);
                    setLoadState('loading');
                  }
                },
                { kind: 'list' },
              ),
          });
        } else if (!login.signedIn && signIn) {
          actions.push({
            label: 'Sign in to see saved connections',
            onPress: () =>
              mutation('Signing in…', (signal) => signIn(provider.id, signal), { kind: 'list' }),
          });
        }
      }
      if (provider.inputLabel)
        field = inputField(provider.inputLabel, provider.inputPlaceholder, true);
      primary = {
        label: 'Review connection',
        disabled: !!provider.inputLabel && !input.trim(),
        onPress: () => {
          try {
            const review = service.prepare(provider.id, input.trim(), replacing);
            go({ kind: 'review', provider, replacing, review });
          } catch (cause) {
            setError(messageOf(cause));
          }
        },
      };
    }
  } else if (page.kind === 'review') {
    title = page.review.title;
    info = note(page.review.message);
    backTitle = 'Cancel';
    primary = {
      label: 'Continue',
      onPress: () => {
        void run(
          'Checking access…',
          async (signal) => {
            const next = await page.review.connect(signal);
            if (signal.aborted) next.cancel?.();
            else if (!next.resources.length) {
              next.cancel?.();
              throw new EndpointManagerError(
                'No eligible accounts are available for this connection.',
              );
            }
            return next;
          },
          (next) => {
            session.choose(next);
            go({
              kind: 'choose',
              provider: page.provider,
              replacing: page.replacing,
              choices: next,
            });
          },
        );
      },
    };
  } else if (page.kind === 'choose') {
    title = 'Save endpoint';
    backTitle = 'Cancel';
    info = note(
      page.replacing
        ? 'Confirm the endpoint you want to reconnect.'
        : 'Choose the endpoint to save on this device.',
    );
    actions = page.choices.resources.map((resource) => ({
      key: resource.id,
      label: resource.label,
      detail: resource.detail,
      onPress: () =>
        void run(
          'Saving endpoint…',
          (signal) => page.choices.save(resource.id, signal),
          (saved) => {
            session.choose();
            setRows((current) => [...current.filter((row) => row.id !== saved.id), saved]);
            go({ kind: 'detail', id: saved.id });
            void reload();
          },
        ),
    }));
  } else if (endpoint) {
    const provider = providerFor(endpoint);
    if (page.kind === 'detail') {
      title = nameOf(endpoint);
      info = (
        <>
          <Metadata label="Provider" value={provider?.name || endpoint.providerId} />
          <Metadata label="Access" value={accessLabels[endpoint.status]} />
          <Metadata label="Endpoint" value={endpoint.enabled ? 'Enabled' : 'Disabled'} />
          {endpoint.status === 'link-only' &&
            note(
              'Open an upload link from this server to send a video. Each link is for one upload.',
            )}
          {endpoint.nickname && <Metadata label="Original name" value={endpoint.displayName} />}
          {endpoint.serviceUrl && <Metadata label="Server" value={endpoint.serviceUrl} />}
          {endpoint.authority && endpoint.authority !== endpoint.serviceUrl && (
            <Metadata
              label="Account authority"
              value={provider?.authorityDisplay ?? endpoint.authority}
            />
          )}
          {endpoint.resourceId && (
            <Metadata
              label={provider?.resourceLabel ?? 'Resource ID'}
              value={endpoint.resourceId}
            />
          )}
          {endpoint.permissions.length > 0 && (
            <Metadata
              label="Granted permissions"
              value={endpoint.permissions
                .map((scope) => {
                  const label = provider?.permissionLabels?.[scope];
                  return typeof label === 'string' ? label : scope;
                })
                .join(', ')}
            />
          )}
          <Metadata
            label="Last successful check"
            value={
              endpoint.lastCheckedAt == null
                ? 'Never'
                : new Date(endpoint.lastCheckedAt).toLocaleString()
            }
          />
        </>
      );
      if (endpoint.localOnly) {
        info = note(
          'This provider is unavailable in this build. You can forget the saved connection on this device.',
        );
        actions.push({
          label: 'Remove endpoint',
          onPress: () => go({ kind: 'remove', id: endpoint.id }),
        });
      } else {
        if (provider && !provider.unavailableReason) {
          actions.push(
            {
              label: 'Check connection',
              onPress: () =>
                mutation('Checking access…', (signal) => service.check(endpoint, signal), page),
            },
            { label: 'Reconnect', onPress: () => begin(provider, endpoint) },
          );
        }
        actions.push(
          {
            label: 'Rename',
            onPress: () => {
              go({ kind: 'rename', id: endpoint.id });
              setInput(endpoint.nickname || '');
            },
          },
          {
            label: endpoint.enabled ? 'Disable' : 'Enable',
            onPress: () =>
              mutation(
                'Saving…',
                (signal) => service.setEnabled(endpoint, !endpoint.enabled, signal),
                page,
              ),
          },
          { label: 'Remove endpoint', onPress: () => go({ kind: 'remove', id: endpoint.id }) },
        );
        if (endpoint.grantId && provider?.canRevoke)
          actions.push({
            label: provider.revokeLabel ?? 'Revoke provider access',
            onPress: () =>
              go({
                kind: 'revoke',
                id: endpoint.id,
                affected: rows.filter(
                  (row) =>
                    row.grantId === endpoint.grantId && row.providerId === endpoint.providerId,
                ),
              }),
          });
      }
    } else if (page.kind === 'rename') {
      title = 'Rename endpoint';
      field = inputField('Nickname', endpoint.displayName);
      primary = {
        label: 'Save name',
        onPress: () =>
          mutation('Saving name…', (signal) => service.rename(endpoint, input.trim(), signal), {
            kind: 'detail',
            id: endpoint.id,
          }),
      };
      backTitle = 'Cancel';
    } else if (page.kind === 'remove') {
      title = 'Remove endpoint?';
      info = note(
        endpoint.localOnly
          ? 'Forget this connection on this device. When the provider is unavailable, Pulse cannot confirm whether remote access has ended.'
          : provider?.removeDescription
            ? `Remove ${nameOf(endpoint)} from this device. ${provider.removeDescription}`
            : endpoint.grantId
              ? `Remove ${nameOf(endpoint)} from this device. Pulse will finish detaching it when online. Other endpoints using the same provider access stay connected.`
              : `Remove ${nameOf(endpoint)} from this device. Its pending upload links remain available.`,
      );
      primary = {
        label: 'Remove endpoint',
        onPress: () =>
          mutation('Removing endpoint…', (signal) => service.remove(endpoint, signal), {
            kind: 'list',
          }),
      };
      backTitle = 'Cancel';
    } else if (page.kind === 'revoke') {
      title = (provider?.revokeLabel ?? 'Revoke provider access') + '?';
      info = (
        <>
          {note(
            provider?.revokeDescription ??
              'Revoking this grant disconnects the endpoints below. Each will need to reconnect.',
          )}
          <ThemedText type="headline">Affected endpoints</ThemedText>
          {page.affected.map((row) => (
            <ThemedText key={row.id}>{nameOf(row)}</ThemedText>
          ))}
        </>
      );
      primary = {
        label: provider?.revokeLabel ?? 'Revoke access',
        onPress: () =>
          mutation(
            'Checking provider access…',
            (signal) =>
              service.revoke(
                endpoint,
                page.affected.map((row) => row.id),
                signal,
              ),
            { kind: 'detail', id: endpoint.id },
          ),
      };
      backTitle = 'Cancel';
    }
  }

  const announcement = covered ? 'Checking account access…' : error || busy || title;
  useEffect(() => {
    if (focused) AccessibilityInfo.announceForAccessibility(announcement);
  }, [announcement, focused]);

  if (covered) {
    return (
      <ThemedView type="groupedBackground" style={[styles.fill, { paddingTop: insets.top }]}>
        <View style={[styles.fill, styles.content]}>
          <ThemedText accessibilityRole="header" type="largeTitle">
            Endpoints
          </ThemedText>
          <ThemedText>Checking account access…</ThemedText>
        </View>
        <View style={[styles.controls, { paddingBottom: Math.max(Spacing.two, insets.bottom) }]}>
          <PrimaryButton label="Close" variant="card" onPress={onClose} />
        </View>
      </ThemedView>
    );
  }

  return (
    <ThemedView type="groupedBackground" style={styles.fill}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.fill, { paddingTop: insets.top }]}>
        <ScrollView
          key={page.kind}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled">
          <ThemedText accessibilityRole="header" type="largeTitle">
            {title}
          </ThemedText>
          {info}
          {!!error && <ThemedText accessibilityRole="alert">{error}</ThemedText>}
          {!!busy && <ThemedText accessibilityLiveRegion="polite">{busy}</ThemedText>}
        </ScrollView>
        <View style={[styles.controls, { paddingBottom: Math.max(Spacing.two, insets.bottom) }]}>
          {!busy && field}
          {!busy && (
            <ManagerActions key={page.kind + ('id' in page ? page.id : '')} actions={actions} />
          )}
          {!busy && primary && (
            <PrimaryButton
              label={primary.label}
              disabled={primary.disabled}
              onPress={primary.onPress}
            />
          )}
          <PrimaryButton label={busy ? 'Cancel' : backTitle} variant="card" onPress={back} />
        </View>
      </KeyboardAvoidingView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { gap: Spacing.three, padding: Spacing.three },
  field: { gap: Spacing.one },
  controls: { paddingHorizontal: Spacing.three, paddingTop: Spacing.two, gap: Spacing.two },
  input: {
    minHeight: 48,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: Radius.row,
    fontSize: 17,
  },
});
