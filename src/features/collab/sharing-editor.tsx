import { useVideoPlayer, VideoView } from 'expo-video';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ButtonPair } from '@/components/button-pair';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { formatCount, formatDuration } from '@/utils/format';
import { cutBounds } from './editor-metadata';
import { sharing } from './sharing';
import { Access } from './sharing-access';
import {
  Field,
  Page,
  Row,
  Status,
  useOperation,
  type Beat,
  type Session,
} from './sharing-controls';

type Props = {
  session: Session;
  error: string | null;
  initialBeat?: string;
  onBack: () => void;
  onOpenDraft: (id: string) => void;
};

export function SharedEditor({ session, error, initialBeat, onBack, onOpenDraft }: Props) {
  const [panel, setPanel] = useState<'timeline' | 'access' | 'rename' | 'copy'>('timeline');
  const [selected, setSelected] = useState(initialBeat);
  const [copy, setCopy] = useState<string>();
  const op = useOperation();
  const { title, beats, pending } = session.revision;
  const timeline = () => setPanel('timeline');
  const conflicts = beats.filter((b) => b.conflicts.length > 0).length;
  if (!session.left && panel === 'access')
    return <Access session={session} onBack={timeline} onLeave={onBack} />;
  if (!session.left && panel === 'rename')
    return (
      <EditText
        title="Rename Pulse"
        value={title}
        onBack={timeline}
        save={(name) => sharing.edit(['renameProject', name])}
      />
    );
  if (panel === 'copy') {
    return (
      <Page
        title={copy ? 'Draft created' : 'Copy to drafts'}
        back={timeline}
        error={op.error}
        action={
          copy
            ? { label: 'Open draft', onPress: () => onOpenDraft(copy) }
            : {
                label: 'Make copy',
                busy: op.busy,
                disabled: op.busy || conflicts > 0,
                onPress: () =>
                  void op.run(async () => {
                    setCopy(await sharing.copyToDraft());
                  }),
              }
        }>
        <ThemedText>
          {copy
            ? 'The editable copy is in Drafts. Changes there stay separate from the shared Pulse.'
            : 'Save an independent, editable draft on this iPhone. Changes to the copy won’t sync. You can export a movie from that draft.'}
        </ThemedText>
        {!!conflicts && !copy && (
          <ThemedText accessibilityRole="alert">
            Resolve the disputed trims before copying.
          </ThemedText>
        )}
      </Page>
    );
  }
  if (selected) {
    const index = beats.findIndex((beat) => beat.id === selected);
    const back = () => setSelected(undefined);
    if (index < 0)
      return (
        <Page title="Beat unavailable" back={back}>
          <ThemedText>This beat is no longer in the shared Pulse.</ThemedText>
        </Page>
      );
    if (session.left) {
      const beat = beats[index];
      const uri = sharing.mediaUri(beat.assetId);
      return (
        <Page title={beat.title} back={back}>
          <ThemedText>Saved on this iPhone · {range(beat)}</ThemedText>
          {!!beat.caption && <ThemedText>{beat.caption}</ThemedText>}
          {uri ? (
            <Original key={uri} uri={uri} />
          ) : (
            <ThemedText>The original wasn’t downloaded.</ThemedText>
          )}
        </Page>
      );
    }
    return <BeatEditor key={selected} beats={beats} index={index} onBack={back} />;
  }
  return (
    <Page
      title={title || 'Untitled'}
      back={onBack}
      action={
        session.left
          ? undefined
          : { label: 'Sharing', icon: 'link', onPress: () => setPanel('access') }
      }
      error={op.error || error}>
      <Status session={session} />
      {session.left && (
        <ThemedText>Sharing ended. Copy this Pulse to Drafts to keep editing privately.</ThemedText>
      )}
      {!session.left && !!pending.length && (
        <ThemedText themeColor="textSecondary" type="footnote">
          {formatCount(pending.length, 'change waiting to sync', 'changes waiting to sync')}
        </ThemedText>
      )}
      <ThemedText type="headline" accessibilityRole="header">
        {formatCount(beats.length, 'beat', 'beats')}
      </ThemedText>
      {!!conflicts && (
        <ThemedText accessibilityRole="alert">
          Choose a trim for each disputed beat before making a copy.
        </ThemedText>
      )}
      {beats.map((beat, index) => (
        <Row
          key={beat.id}
          testID="sharing.beat"
          title={`${index + 1}. ${beat.title || 'Untitled'}`}
          detail={[
            formatDuration(beat.durationMs),
            beat.conflicts.length ? 'Choose trim' : '',
            beat.caption,
          ]
            .filter(Boolean)
            .join(' · ')}
          onPress={() => setSelected(beat.id)}
        />
      ))}
      {!session.left && !beats.length && <ThemedText>Add a video to start this Pulse.</ThemedText>}
      <View style={styles.space} />
      {!session.left && (
        <>
          <ButtonPair
            secondary={{
              label: 'Undo',
              icon: 'arrow.uturn.backward',
              variant: 'card',
              disabled: op.busy || !session.canUndo,
              onPress: () => void op.run(() => sharing.edit(['undo'])),
            }}
            primary={{
              label: 'Redo',
              icon: 'arrow.uturn.forward',
              variant: 'card',
              disabled: op.busy || !session.canRedo,
              onPress: () => void op.run(() => sharing.edit(['redo'])),
            }}
          />
          <Row
            testID="sharing.add"
            title="Add video"
            icon="video.badge.plus"
            disabled={op.busy}
            onPress={() => void op.run(sharing.addVideo)}
          />
          <Row
            title="Rename Pulse"
            icon="pencil"
            disabled={op.busy}
            onPress={() => setPanel('rename')}
          />
        </>
      )}
      <Row
        testID="sharing.export"
        title="Copy to drafts"
        icon="doc.on.doc"
        detail="Make a separate editable copy"
        disabled={op.busy || beats.length === 0}
        onPress={() => {
          setCopy(undefined);
          setPanel('copy');
        }}
      />
    </Page>
  );
}

function BeatEditor({
  beats,
  index,
  onBack,
}: {
  beats: readonly Beat[];
  index: number;
  onBack: () => void;
}) {
  const [panel, setPanel] = useState<'beat' | 'rename' | 'caption' | 'trim' | 'remove' | 'preview'>(
    'beat',
  );
  const op = useOperation();
  const beat = beats[index];
  const { id, title, caption, conflicts } = beat;
  const bounds = cutBounds(beat.editor, beat.sourceDurationMs);
  const back = () => setPanel('beat');
  if (panel === 'rename')
    return (
      <EditText
        title="Rename beat"
        value={title}
        onBack={back}
        save={(text) => sharing.edit(['rename', id, text])}
      />
    );
  if (panel === 'caption')
    return (
      <EditText
        title="Edit caption"
        multiline
        value={caption}
        onBack={back}
        save={(text) => sharing.edit(['setCaption', id, text])}
      />
    );
  if (panel === 'trim') return <EditTrim beat={beat} onBack={back} />;
  if (panel === 'remove')
    return (
      <Page
        title="Remove beat?"
        back={back}
        backLabel="Cancel"
        error={op.error}
        action={{
          label: 'Remove',
          disabled: op.busy,
          onPress: () =>
            void op.run(() => {
              sharing.edit(['remove', id]);
              onBack();
            }),
        }}>
        <ThemedText>“{title}” will be removed from the shared timeline for everyone.</ThemedText>
      </Page>
    );
  const uri = sharing.mediaUri(beat.assetId);
  if (panel === 'preview')
    return (
      <Page title="Original recording" back={back}>
        <ThemedText>
          {title} · {formatDuration(beat.sourceDurationMs)}
        </ThemedText>
        {uri ? (
          <Original key={uri} uri={uri} />
        ) : (
          <ThemedText>The original isn’t on this device yet.</ThemedText>
        )}
      </Page>
    );
  return (
    <Page
      title={title || 'Untitled'}
      back={onBack}
      error={op.error}
      action={{
        label: conflicts.length ? 'Choose trim' : 'Trim',
        icon: 'scissors',
        disabled: bounds.locked,
        onPress: () => setPanel('trim'),
      }}>
      <ThemedText accessibilityLiveRegion="polite">
        Beat {index + 1} of {beats.length} · {range(beat)}
      </ThemedText>
      {bounds.locked && (
        <ThemedText>This recording has a rendered edit. Trimming is unavailable.</ThemedText>
      )}
      {!!conflicts.length && (
        <ThemedText accessibilityRole="alert">
          Editors chose different trims. Choose the range to keep.
        </ThemedText>
      )}
      <Row
        title={uri ? 'Play original' : 'Waiting for original'}
        icon="play.fill"
        disabled={!uri}
        detail={
          uri
            ? formatDuration(beat.sourceDurationMs)
            : 'Keep editing while the recording downloads.'
        }
        onPress={() => setPanel('preview')}
      />
      <View style={styles.space} />
      <Row
        testID="sharing.renameBeat"
        title="Rename beat"
        icon="pencil"
        onPress={() => setPanel('rename')}
      />
      <Row
        title="Edit caption"
        icon="captions.bubble"
        detail={caption || 'Add plain text'}
        onPress={() => setPanel('caption')}
      />
      <ButtonPair
        secondary={{
          label: 'Move earlier',
          icon: 'arrow.up',
          variant: 'card',
          disabled: op.busy || index === 0,
          onPress: () =>
            void op.run(() => sharing.edit(['placeAfter', id, beats[index - 2]?.id ?? null])),
        }}
        primary={{
          label: 'Move later',
          icon: 'arrow.down',
          variant: 'card',
          disabled: op.busy || index === beats.length - 1,
          onPress: () => void op.run(() => sharing.edit(['placeAfter', id, beats[index + 1].id])),
        }}
      />
      <Row title="Remove beat" icon="trash" destructive onPress={() => setPanel('remove')} />
    </Page>
  );
}

function Original({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (p) => p.play());
  return <VideoView player={player} style={styles.video} contentFit="contain" nativeControls />;
}

function EditText({
  title,
  value,
  multiline,
  save,
  onBack,
}: {
  title: string;
  value: string;
  multiline?: boolean;
  save: (text: string) => void;
  onBack: () => void;
}) {
  const [base, setBase] = useState(value);
  const [text, setText] = useState(value);
  const op = useOperation();
  const next = multiline ? text : text.trim();
  const stale = value !== base;
  return (
    <Page
      title={title}
      back={onBack}
      backLabel="Cancel"
      error={op.error}
      action={{
        label: 'Save',
        disabled: stale || op.busy || next === base || (!multiline && !next),
        onPress: () =>
          void op.run(() => {
            save(next);
            onBack();
          }),
      }}>
      {stale && (
        <Row
          title="Load latest text"
          detail="Another editor changed this text. Loading their version replaces your unsaved input."
          onPress={() => {
            setBase(value);
            setText(value);
          }}
        />
      )}
      <View style={styles.space} />
      <Field
        label={multiline ? 'Plain caption' : 'Name'}
        value={text}
        multiline={multiline}
        onChangeText={setText}
        returnKeyType={multiline ? 'default' : 'done'}
      />
    </Page>
  );
}

/** Parse exact milliseconds. Accept either decimal separator but reject partial or rounded input. */
export function parseTime(text: string) {
  const match = /^(\d+)(?:[.,](\d{1,3}))?$/.exec(text.trim());
  if (!match) return null;
  const ms = Number(match[1]) * 1000 + Number((match[2] ?? '').padEnd(3, '0'));
  return Number.isSafeInteger(ms) ? ms : null;
}
const range = ({ startMs, endMs }: Pick<Beat, 'startMs' | 'endMs'>) =>
  `${startMs / 1000}–${endMs / 1000} s`;

function EditTrim({ beat, onBack }: { beat: Beat; onBack: () => void }) {
  const stamp = JSON.stringify([beat.startMs, beat.endMs, beat.conflicts.map((cut) => cut.id)]);
  const [base, setBase] = useState(stamp);
  const [start, setStart] = useState(String(beat.startMs / 1000));
  const [end, setEnd] = useState(String(beat.endMs / 1000));
  const op = useOperation();
  const from = parseTime(start);
  const to = parseTime(end);
  const stale = stamp !== base;
  const bounds = cutBounds(beat.editor, beat.sourceDurationMs);
  const valid =
    from !== null &&
    to !== null &&
    from < to &&
    from >= bounds.startMs &&
    to <= bounds.endMs &&
    !bounds.locked;
  const choose = (cut: Pick<Beat, 'startMs' | 'endMs'>) => {
    setBase(stamp);
    setStart(String(cut.startMs / 1000));
    setEnd(String(cut.endMs / 1000));
  };
  return (
    <Page
      title={beat.conflicts.length ? 'Choose a trim' : 'Trim beat'}
      back={onBack}
      backLabel="Cancel"
      error={op.error}
      action={{
        label: beat.conflicts.length ? 'Resolve' : 'Save',
        disabled: !valid || stale || op.busy,
        onPress: () =>
          void op.run(() => {
            if (!valid || stale) return;
            sharing.edit(['trim', beat.id, from, to]);
            onBack();
          }),
      }}>
      <ThemedText>
        {beat.title} · Editable range {range(bounds)}
      </ThemedText>
      {!!beat.conflicts.length && (
        <ThemedText>
          Choose a proposal or enter a new range. Resolving applies that range for everyone.
        </ThemedText>
      )}
      {stale && (
        <Row
          title="Reload trim"
          detail="The available ranges changed. Review the latest choices before saving."
          onPress={() => choose(beat)}
        />
      )}
      {beat.conflicts.map((cut) => (
        <Row
          key={cut.id}
          title={range(cut)}
          icon={cut.startMs === from && cut.endMs === to ? 'checkmark.circle.fill' : 'scissors'}
          onPress={() => choose(cut)}
        />
      ))}
      <View style={styles.space} />
      {!valid && (
        <ThemedText accessibilityRole="alert">
          Enter a start before the end, within the editable range.
        </ThemedText>
      )}
      <View style={styles.times}>
        <View style={styles.space}>
          <Field
            testID="sharing.from"
            label="Start (seconds)"
            keyboardType="decimal-pad"
            value={start}
            onChangeText={setStart}
          />
        </View>
        <View style={styles.space}>
          <Field
            testID="sharing.to"
            label="End (seconds)"
            keyboardType="decimal-pad"
            value={end}
            onChangeText={setEnd}
          />
        </View>
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  space: { flex: 1 },
  times: { flexDirection: 'row', gap: Spacing.two },
  video: {
    width: '100%',
    aspectRatio: 16 / 9,
    borderRadius: Radius.card,
    overflow: 'hidden',
    backgroundColor: 'black',
  },
});
