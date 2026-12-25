import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  type TextLayoutEvent,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ActionMenu, type Anchor } from '@/components/action-menu';
import { Icon } from '@/components/icon';
import { StateMessage } from '@/components/state-message';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { FloatShadow, Opacity, Radius, Spacing } from '@/constants/theme';
import {
  deleteDraft,
  draftListQuery,
  duplicateDraft,
  renameDraft,
  segmentsForDraft,
} from '@/db/drafts';
import type { ThemePreference } from '@/db/settings';
import { adoptMergedCaptionEdit } from '@/db/transcripts';
import { librarySource } from '@/features/collab/catalog-source';
import { IncomingProjectCard } from '@/features/collab/project-download';
import { sharing } from '@/features/collab/sharing';
import { SharingScreen, type SharingEntry } from '@/features/collab/sharing-screen';
import {
  catalogVisibility,
  incomingProjects,
  isLinked,
  projectForDraft,
  sharingLabel,
} from '@/features/collab/sharing-view';
import { canSaveToDevice } from '@/features/draft-transfer/save-to-device';
import { useDraftTransfer } from '@/features/draft-transfer/use-draft-transfer';
import { LibraryCatalogScreen, useLibraryCatalog } from '@/features/library-catalog';
import { useToast } from '@/features/toast/toast-provider';
import { dropClipJobs } from '@/features/transcription/clip-queue';
import { DestinationsFloat } from '@/features/upload/pairing/destinations-float';
import { usePlaceLabels } from '@/features/upload/pairing/use-destinations';
import { useNow } from '@/hooks/use-now';
import { useTheme, useThemePreference } from '@/hooks/use-theme';
import { formatCount } from '@/utils/format';
import { userMessage } from '@/utils/user-message';

import type { DraftsScreenProps } from './contract';
import { DraftCard } from './draft-card';
import { DraftMenu } from './draft-menu';
import { PausedUploadSheet } from './paused-upload-sheet';

// Dev-only seeding controls, behind a `__DEV__`-guarded require so the component and `@/dev/seed`
// (with its perf fixtures) are dead-code-eliminated from the production bundle, not just hidden.
const DevSeedRow = __DEV__
  ? // eslint-disable-next-line @typescript-eslint/no-require-imports -- must stay conditional (see above)
    (require('@/dev/dev-seed-row') as typeof import('@/dev/dev-seed-row')).DevSeedRow
  : null;

/** How often the cards' date labels ("Just now", "Today, 2:30 PM", …) re-evaluate. */
const DATE_LABEL_REFRESH_MS = 60_000;

/**
 * Home: the drafts, newest first, with rename, duplicate, delete and `.pulse` import and export,
 * and + for a new project. No router: where a draft, + and About go is the caller's
 * (`DraftsScreenProps`), and whether the screen is the one on top comes through the focus port.
 */
export function DraftsScreen({ onRecord, onOpenDraft, onAbout, onClose }: DraftsScreenProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { data: drafts } = useLiveQuery(draftListQuery);
  const catalog = useLibraryCatalog(librarySource);
  const [browsing, setBrowsing] = useState(false);
  const [shared, setShared] = useState<SharingEntry | null>(null);
  const { projects } = useSyncExternalStore(
    sharing.subscribe,
    sharing.getSnapshot,
    sharing.getSnapshot,
  );
  const closeSharing = () => {
    setShared(null);
    catalog.refresh();
  };
  // What an unnamed draft recorded for a place is called: that place's label, live from the pool.
  const placeLabels = usePlaceLabels();
  // One clock for every card's date label, so "Just now" and "Today" move on (and roll over at
  // midnight) without a DB write.
  const now = useNow(DATE_LABEL_REFRESH_MS);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [pausedDraftId, setPausedDraftId] = useState<string | null>(null);
  // Name shown ahead of the DB write; dropped once the live query reflects it.
  const [pendingRename, setPendingRename] = useState<{ id: string; name: string | null } | null>(
    null,
  );
  // Rows hidden optimistically while their delete is in flight.
  const [deletingIds, setDeletingIds] = useState<ReadonlySet<string>>(new Set());

  // Multi-select for `.pulse` export. `selectionMode` swaps the header for a selection toolbar
  // and turns each card into a checkbox; `selectedIds` tracks the chosen drafts.
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const { busy, state: transferState, shareDrafts, saveDrafts, importDrafts } = useDraftTransfer();
  const { showToast } = useToast();

  // Appearance preference (system-follow / pinned light / pinned dark), persisted so it
  // survives restarts (see `useTheme`).
  const { preference: themePref, mode: themeMode, setPreference } = useThemePreference();
  const appearanceRef = useRef<View>(null);
  const [appearanceAnchor, setAppearanceAnchor] = useState<Anchor | null>(null);
  const chooseAppearance = (preference: ThemePreference) => {
    setAppearanceAnchor(null);
    setPreference(preference).catch((error) => {
      showToast({
        kind: 'error',
        title: 'Couldn’t change appearance',
        message: userMessage(error, 'Try again.'),
      });
    });
  };

  // Once the live query reflects the pending name, drop it so the DB value takes back over.
  if (
    pendingRename &&
    drafts.some((d) => d.id === pendingRename.id && d.name === pendingRename.name)
  ) {
    setPendingRename(null);
  }
  // Once a delete lands (row gone from the query), stop tracking it so the set stays small.
  if (deletingIds.size) {
    const live = new Set(drafts.map((d) => d.id));
    if ([...deletingIds].some((id) => !live.has(id))) {
      setDeletingIds(new Set([...deletingIds].filter((id) => live.has(id))));
    }
  }

  const visibleDrafts = drafts.filter((d) => !deletingIds.has(d.id));
  // Pending memberships have no exportable draft or draft menu yet.
  const incoming = selectionMode ? [] : incomingProjects(projects, drafts);
  const allSelected = visibleDrafts.length > 0 && visibleDrafts.every((d) => selectedIds.has(d.id));

  const exitSelection = () => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  };

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const exporting = transferState === 'exporting';
  const shareDisabled = selectedIds.size === 0 || (busy && !exporting);
  const saving = transferState === 'saving';
  const saveDisabled = selectedIds.size === 0 || (busy && !saving);

  const toggleSelectAll = () =>
    setSelectedIds(allSelected ? new Set() : new Set(visibleDrafts.map((d) => d.id)));

  const submitRename = (draftId: string, currentName: string | null, input: string) => {
    setEditingDraftId(null);
    const name = input || null;
    if (name === currentName) return;
    setPendingRename({ id: draftId, name });
    renameDraft(draftId, name).catch((e) => {
      setPendingRename(null);
      showToast({
        kind: 'error',
        title: 'Couldn’t rename the draft',
        message: userMessage(e, 'Try again.', 'rename'),
      });
    });
  };

  // The copy lands at the top of the list (newest first); only a failure says anything. A hand edit
  // from the old merged-video subtitle editor moves onto the clips first (as upload, the editor
  // and export do), so the copy carries it.
  const copyDraft = (draftId: string) => {
    adoptMergedCaptionEdit(draftId)
      .catch((e: unknown) => console.warn('[captions] could not carry over the edited captions', e))
      .then(() => duplicateDraft(draftId))
      .catch((e: unknown) => {
        showToast({
          kind: 'error',
          title: 'Couldn’t duplicate the draft',
          message: userMessage(e, 'Try again.', 'duplicate'),
        });
      });
  };

  // No confirm dialog: the card goes at once.
  const removeDraft = (draftId: string) => {
    setDeletingIds((prev) => new Set(prev).add(draftId));
    // Delete isn't offered while uploading (see `draftMenuActions`) and `deleteDraft` refuses an
    // uploading draft, so there's no live run to stop first.
    dropClipJobs({ draftId });
    deleteDraft(draftId).catch((e: unknown) => {
      // The card comes back, so it never vanishes without its delete having happened.
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.delete(draftId);
        return next;
      });
      showToast({
        kind: 'error',
        title: 'Couldn’t delete the draft',
        message: userMessage(e, 'Try again.', 'delete'),
      });
    });
  };

  // Built per-render from the open draft; new actions are added here.
  return (
    <ThemedView type="groupedBackground" style={styles.container}>
      {selectionMode ? (
        <SelectionHeader
          paddingTop={insets.top + Spacing.three}
          title={
            selectedIds.size === 0
              ? 'Select drafts'
              : formatCount(selectedIds.size, 'selected', 'selected')
          }
          onCancel={exitSelection}
          selectAllLabel={allSelected ? 'Deselect all' : 'Select all'}
          onSelectAll={toggleSelectAll}
          selectAllDisabled={visibleDrafts.length === 0}
        />
      ) : (
        <View style={[styles.header, styles.headerEnd, { paddingTop: insets.top + Spacing.three }]}>
          <View style={styles.headerActions}>
            {/* Embedded in another app: go back to it without a video. */}
            {onClose && (
              <Pressable
                onPress={onClose}
                hitSlop={12}
                accessibilityRole="button"
                accessibilityLabel="Close"
                accessibilityHint="Closes Pulse and goes back to the app you came from"
                testID="drafts.close"
                style={({ pressed }) => [
                  styles.headerButton,
                  pressed && { backgroundColor: theme.backgroundSelected },
                ]}>
                <Icon name="xmark" size={20} tintColor={theme.text} scalesWithText={1.3} />
                <ThemedText type="caption2" style={styles.headerButtonLabel}>
                  Close
                </ThemedText>
              </Pressable>
            )}
            <Pressable
              onPress={importDrafts}
              hitSlop={12}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={
                transferState === 'importing' ? 'Importing drafts' : 'Import drafts'
              }
              accessibilityHint="Imports drafts from a .pulse file"
              accessibilityState={{ disabled: busy, busy: transferState === 'importing' }}
              style={({ pressed }) => [
                styles.headerButton,
                pressed && { backgroundColor: theme.backgroundSelected },
              ]}>
              {transferState === 'importing' ? (
                <ActivityIndicator size="small" color={theme.textSecondary} />
              ) : (
                <Icon
                  name="square.and.arrow.down"
                  size={20}
                  tintColor={busy ? theme.textSecondary : theme.text}
                  scalesWithText={1.3}
                />
              )}
              <ThemedText
                type="caption2"
                themeColor={busy ? 'textSecondary' : 'text'}
                style={styles.headerButtonLabel}>
                Import
              </ThemedText>
            </Pressable>
            {/* Always rendered (disabled with no drafts) so Import doesn't slide over when the
                first draft appears. */}
            <Pressable
              onPress={() => setSelectionMode(true)}
              disabled={visibleDrafts.length === 0}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Export drafts"
              accessibilityHint="Select drafts to share as a .pulse file"
              accessibilityState={{ disabled: visibleDrafts.length === 0 }}
              style={({ pressed }) => [
                styles.headerButton,
                visibleDrafts.length === 0 && styles.disabled,
                pressed && { backgroundColor: theme.backgroundSelected },
              ]}>
              <Icon
                name="square.and.arrow.up"
                size={20}
                tintColor={theme.text}
                scalesWithText={1.3}
              />
              <ThemedText type="caption2" style={styles.headerButtonLabel}>
                Export
              </ThemedText>
            </Pressable>
            <Pressable
              ref={appearanceRef}
              onPress={() =>
                appearanceRef.current?.measureInWindow((x, y, width, height) =>
                  setAppearanceAnchor({ x, y, width, height }),
                )
              }
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Appearance"
              accessibilityHint="Choose System to follow your device, or lock Light or Dark"
              accessibilityState={{ expanded: appearanceAnchor !== null }}
              accessibilityValue={{
                text: themePref === 'system' ? `System (${themeMode})` : themePref,
              }}
              style={({ pressed }) => [
                styles.headerButton,
                pressed && { backgroundColor: theme.backgroundSelected },
              ]}>
              <Icon
                name={
                  themePref === 'system'
                    ? 'circle.lefthalf.filled'
                    : themeMode === 'dark'
                      ? 'moon.fill'
                      : 'sun.max.fill'
                }
                size={20}
                tintColor={theme.text}
                scalesWithText={1.3}
              />
              <ThemedText type="caption2" style={styles.headerButtonLabel}>
                {themePref === 'system' ? 'System' : themePref === 'dark' ? 'Dark' : 'Light'}
              </ThemedText>
            </Pressable>
            <Pressable
              onPress={onAbout}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="About"
              accessibilityHint="Shows the version, build details and debug logs"
              style={({ pressed }) => [
                styles.headerButton,
                pressed && { backgroundColor: theme.backgroundSelected },
              ]}>
              <Icon name="info.circle" size={20} tintColor={theme.text} scalesWithText={1.3} />
              <ThemedText type="caption2" style={styles.headerButtonLabel}>
                About
              </ThemedText>
            </Pressable>
          </View>
        </View>
      )}

      <ActionMenu
        visible={appearanceAnchor !== null}
        anchor={appearanceAnchor}
        actions={[
          {
            key: 'system',
            label: 'System (device)',
            icon: 'circle.lefthalf.filled',
            selected: themePref === 'system',
            onPress: () => chooseAppearance('system'),
          },
          {
            key: 'light',
            label: 'Always light',
            icon: 'sun.max.fill',
            selected: themePref === 'light',
            onPress: () => chooseAppearance('light'),
          },
          {
            key: 'dark',
            label: 'Always dark',
            icon: 'moon.fill',
            selected: themePref === 'dark',
            onPress: () => chooseAppearance('dark'),
          },
        ]}
        onClose={() => setAppearanceAnchor(null)}
      />

      {/* Dev-only seeding controls live on their own line so they never crowd the AI action. */}
      {DevSeedRow && (
        <View style={styles.devRowWrap}>
          <DevSeedRow />
        </View>
      )}

      {visibleDrafts.length === 0 && !incoming.length ? (
        <View style={styles.empty}>
          <StateMessage
            icon="video.badge.plus"
            title="No drafts yet"
            message="Tap + to start a blank project or collect beats into a summary."
          />
        </View>
      ) : (
        <FlatList
          data={[...incoming, ...visibleDrafts]}
          keyExtractor={(item) => ('owner' in item ? 'incoming:' + item.id : item.id)}
          contentContainerStyle={[
            styles.list,
            { paddingBottom: insets.bottom + Spacing.six + Spacing.four },
          ]}
          renderItem={({ item }) => {
            if ('owner' in item)
              return (
                <IncomingProjectCard
                  project={item}
                  onPress={() => setShared({ kind: 'open', projectId: item.id })}
                />
              );
            const name = pendingRename?.id === item.id ? pendingRename.name : item.name;
            const project = projectForDraft(projects, item.id);
            const linked = project && isLinked(project);
            const recover = project?.recovered
              ? () => setShared({ kind: 'manage', projectId: project.id })
              : undefined;
            return (
              <DraftCard
                id={item.id}
                uploadStatus={item.uploadStatus}
                name={name}
                sharingLabel={project && sharingLabel(project)}
                placeLabel={placeLabels(item.contextServer, item.contextRef)}
                firstSegmentFilename={item.firstSegmentFilename}
                firstSegmentThumbnail={item.firstSegmentThumbnail}
                firstSegmentEditState={item.firstSegmentEditState}
                segmentCount={item.segmentCount}
                durationMs={item.durationMs}
                lastModified={item.lastModified}
                now={now}
                editing={!recover && editingDraftId === item.id}
                selectionMode={selectionMode}
                selected={selectedIds.has(item.id)}
                onPress={() => {
                  if (selectionMode) toggleSelected(item.id);
                  else if (recover) recover();
                  // Locked while uploading — the card shows the ring; ⋯ offers Cancel.
                  else if (item.uploadStatus !== 'uploading') onOpenDraft(item.id);
                }}
                onPausedPress={() => setPausedDraftId(item.id)}
                onLongPress={
                  item.uploadStatus === 'uploading' || recover
                    ? undefined
                    : () => setEditingDraftId(item.id)
                }
                menu={(watchLink) => (
                  <DraftMenu
                    draftId={item.id}
                    watchLink={watchLink}
                    uploading={item.uploadStatus === 'uploading'}
                    besidePill={item.uploadStatus === 'uploaded'}
                    onRename={() => setEditingDraftId(item.id)}
                    shared={linked}
                    onRecover={recover}
                    onCollaborate={
                      sharing.available
                        ? () =>
                            setShared(
                              linked
                                ? { kind: 'manage', projectId: project.id }
                                : {
                                    kind: 'create',
                                    draftId: item.id,
                                    title: name || 'Untitled',
                                  },
                            )
                        : undefined
                    }
                    onDuplicate={() => copyDraft(item.id)}
                    onDelete={() => removeDraft(item.id)}
                  />
                )}
                onSubmitName={
                  recover ? undefined : (input) => submitRename(item.id, item.name, input)
                }
              />
            );
          }}
        />
      )}

      {/* Android's share sheet has no Files target for a .pulse, so it gets Save to device beside
          Share. iOS saves from its share sheet. */}
      {selectionMode && canSaveToDevice(Platform.OS) && (
        <Pressable
          onPress={() => saveDrafts([...selectedIds])}
          // As Share: busy keeps full strength with its spinner, and ignores taps.
          disabled={selectedIds.size === 0 || busy}
          accessibilityRole="button"
          accessibilityLabel="Save selected drafts to device"
          accessibilityHint="Saves them as one .pulse file in a folder you choose"
          accessibilityState={{ disabled: saveDisabled, busy: saving }}
          style={({ pressed }) => [
            styles.fab,
            styles.fabSecondary,
            {
              backgroundColor: theme.cardRaised,
              bottom: insets.bottom + Spacing.four,
              opacity: saveDisabled ? Opacity.disabled : pressed ? Opacity.pressed : 1,
            },
          ]}>
          {saving ? (
            <ActivityIndicator color={theme.accent} />
          ) : (
            <Icon
              name="square.and.arrow.down"
              size={26}
              weight="semibold"
              tintColor={theme.accent}
            />
          )}
        </Pressable>
      )}

      {selectionMode ? (
        <Pressable
          onPress={() => shareDrafts([...selectedIds])}
          // Busy isn't disabled: while it exports it ignores taps but stays at full strength
          // with its spinner. Dimmed only when there's nothing to share, or an import (no
          // spinner here) holds the transfer.
          disabled={selectedIds.size === 0 || busy}
          accessibilityRole="button"
          accessibilityLabel="Share selected drafts"
          accessibilityState={{ disabled: shareDisabled, busy: exporting }}
          style={({ pressed }) => [
            styles.fab,
            {
              backgroundColor: theme.accent,
              bottom: insets.bottom + Spacing.four,
              opacity: shareDisabled ? Opacity.disabled : pressed ? Opacity.pressed : 1,
            },
          ]}>
          {exporting ? (
            <ActivityIndicator color={theme.onAccent} />
          ) : (
            <Icon
              name="square.and.arrow.up"
              size={26}
              weight="semibold"
              tintColor={theme.onAccent}
            />
          )}
        </Pressable>
      ) : (
        <Pressable
          onPress={onRecord}
          accessibilityRole="button"
          accessibilityLabel="New project"
          testID="drafts.record"
          style={({ pressed }) => [
            styles.fab,
            {
              backgroundColor: theme.accent,
              bottom: insets.bottom + Spacing.four,
              opacity: pressed ? Opacity.pressed : 1,
            },
          ]}>
          <Icon name="plus" size={28} weight="semibold" tintColor={theme.onAccent} />
        </Pressable>
      )}

      {!selectionMode && (
        <>
          <DestinationsFloat />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Browse library"
            accessibilityHint="Find beats across projects and see files on this device"
            testID="drafts.library"
            onPress={() => {
              setBrowsing(true);
              catalog.refresh();
            }}
            style={({ pressed }) => [
              styles.fab,
              styles.fabSecondary,
              {
                bottom: insets.bottom + Spacing.four,
                backgroundColor: theme.cardRaised,
                opacity: pressed ? Opacity.pressed : 1,
              },
            ]}>
            <Icon name="folder" size={24} tintColor={theme.accent} />
          </Pressable>
        </>
      )}
      <Modal
        visible={browsing || shared !== null}
        onRequestClose={shared ? closeSharing : () => setBrowsing(false)}>
        {shared ? (
          <SharingScreen
            entry={shared}
            onClose={closeSharing}
            onOpenDraft={(id, clipId) => {
              closeSharing();
              setBrowsing(false);
              if (
                visibleDrafts.some((draft) => draft.id === id && draft.uploadStatus === 'uploading')
              ) {
                showToast({ kind: 'error', title: 'Wait for this project to finish uploading.' });
                return;
              }
              onOpenDraft(id, clipId);
            }}
          />
        ) : browsing ? (
          <LibraryCatalogScreen
            onSharedPulses={sharing.available ? () => setShared({ kind: 'list' }) : undefined}
            {...catalogVisibility(projects, catalog.data?.projects ?? [])}
            catalog={catalog}
            onClose={() => setBrowsing(false)}
            onOpenBeat={(draftId, clipId) => {
              if (
                sharing.available &&
                projects.some((project) => project.id === draftId && isLinked(project))
              ) {
                setShared({ kind: 'open', projectId: draftId, beatId: clipId });
                return;
              }
              const draft = visibleDrafts.find((item) => item.id === draftId);
              setBrowsing(false);
              if (
                !draft ||
                draft.uploadStatus === 'uploading' ||
                !segmentsForDraft(draftId)
                  .all()
                  .some((clip) => clip.id === clipId)
              ) {
                catalog.refresh();
                showToast({
                  kind: 'error',
                  title: 'Couldn’t open beat',
                  message:
                    draft?.uploadStatus === 'uploading'
                      ? 'Wait for this project to finish uploading.'
                      : 'This beat is no longer in the project.',
                });
                return;
              }
              onOpenDraft(draftId, clipId);
            }}
          />
        ) : null}
      </Modal>
      {pausedDraftId && (
        <PausedUploadSheet draftId={pausedDraftId} onClose={() => setPausedDraftId(null)} />
      )}
    </ThemedView>
  );
}

/**
 * Export selection's header: Cancel, the title and Select all in one row. When the title doesn't
 * fit between them on one line (a narrow screen at the largest text and display sizes, where it
 * ran into both and pushed Select all off the screen), the title moves to its own line under
 * Cancel and Select all. Measured again whenever the window's width or text size changes.
 */
function SelectionHeader({
  paddingTop,
  title,
  onCancel,
  selectAllLabel,
  onSelectAll,
  selectAllDisabled,
}: {
  paddingTop: number;
  title: string;
  onCancel: () => void;
  selectAllLabel: string;
  onSelectAll: () => void;
  selectAllDisabled: boolean;
}) {
  const { width, fontScale } = useWindowDimensions();
  const fit = `${width}:${fontScale}`;
  const [stackedFor, setStackedFor] = useState<string | null>(null);
  const stacked = stackedFor === fit;

  const actionStyle = ({ pressed }: { pressed: boolean }) => [
    styles.selectionAction,
    stacked && styles.selectionActionShrinks,
    pressed && styles.pressedText,
  ];
  const cancel = (
    <Pressable onPress={onCancel} hitSlop={12} accessibilityRole="button" style={actionStyle}>
      <ThemedText themeColor="accent">Cancel</ThemedText>
    </Pressable>
  );
  const selectAll = (
    <Pressable
      onPress={onSelectAll}
      hitSlop={12}
      accessibilityRole="button"
      disabled={selectAllDisabled}
      style={actionStyle}>
      <ThemedText
        themeColor={selectAllDisabled ? 'textSecondary' : 'accent'}
        style={styles.selectAllLabel}>
        {selectAllLabel}
      </ThemedText>
    </Pressable>
  );
  const titleText = (
    <ThemedText
      type="subheadlineEmphasized"
      accessibilityRole="header"
      style={stacked ? styles.selectionTitleStacked : styles.selectionTitle}
      // Only the row measures: on its own line, the title has the full width and may wrap there.
      onTextLayout={
        stacked
          ? undefined
          : (e: TextLayoutEvent) => {
              if (e.nativeEvent.lines.length !== 1) setStackedFor(fit);
            }
      }>
      {title}
    </ThemedText>
  );

  return stacked ? (
    <View style={[styles.selectionHeaderStacked, { paddingTop }]}>
      <View style={styles.selectionActions}>
        {cancel}
        {selectAll}
      </View>
      {titleText}
    </View>
  ) : (
    <View style={[styles.header, { paddingTop }]}>
      {cancel}
      {titleText}
      {selectAll}
    </View>
  );
}

/** The New, Share and Save to device floats. */
const FAB_SIZE = 60;

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    // The cards' 16 pt gutter. The buttons carry their own inner padding, so their pressed fill
    // lines up with the cards' edge and the glyphs sit a little inside it.
    paddingHorizontal: Spacing.three,
    paddingBottom: Spacing.two,
  },
  // No title — the actions alone, trailing-aligned. (Selection mode keeps space-between.)
  headerEnd: { justifyContent: 'flex-end' },
  // Same 44pt row as the normal header's buttons (`headerButton.minHeight`), so entering or
  // leaving export selection doesn't change the header's height and shift the drafts.
  selectionAction: { minHeight: 44, justifyContent: 'center' },
  // On its own line the title leaves Cancel and Select all the row, and a long label wraps by word.
  selectionActionShrinks: { flexShrink: 1 },
  selectAllLabel: { textAlign: 'right' },
  // In the row, the title takes what Cancel and Select all leave (measured by `SelectionHeader`).
  selectionTitle: { flexShrink: 1, textAlign: 'center', marginHorizontal: Spacing.two },
  selectionHeaderStacked: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.two },
  selectionActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  selectionTitleStacked: { textAlign: 'center' },
  pressedText: { opacity: Opacity.pressedGlyph },
  disabled: { opacity: Opacity.disabled },
  // Wraps onto a second line, trailing-aligned, when the actions don't fit (a narrow screen at the
  // largest text and display sizes), instead of running off the leading edge.
  headerActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    flexShrink: 1,
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: Spacing.two,
  },
  // Shared header action: icon stacked above its label, with a ≥44×44pt touch target (HIG).
  headerButton: {
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.half,
    minHeight: 44,
    minWidth: 44,
    borderRadius: Radius.row,
    borderCurve: 'continuous',
    paddingHorizontal: Spacing.two,
  },
  // Size/leading come from the `caption2` type; semibold, as the labels under the header icons.
  headerButtonLabel: { fontWeight: '600' },
  devRowWrap: {
    alignItems: 'flex-end',
    paddingHorizontal: Spacing.three,
    paddingBottom: Spacing.two,
  },
  list: {
    paddingHorizontal: Spacing.three,
    gap: Spacing.two,
  },
  empty: { flex: 1, justifyContent: 'center' },
  fab: {
    position: 'absolute',
    right: Spacing.four,
    width: FAB_SIZE,
    height: FAB_SIZE,
    borderRadius: FAB_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    ...FloatShadow,
  },
  // Library beside New, or Save to device beside Share during selection.
  fabSecondary: { right: Spacing.four + FAB_SIZE + Spacing.three },
});
