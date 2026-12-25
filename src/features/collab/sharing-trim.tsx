import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { cutBounds } from './editor-metadata';
import { sharing } from './sharing';
import { Field, Page, Row, useOperation, type Beat } from './sharing-controls';

const seconds = (ms: number) => String(ms / 1000);

/** Keep an untouched proposal exact, including sub-millisecond frame boundaries.
 * Manually entered seconds must resolve to whole milliseconds. */
export function parseTime(text: string, proposedMs?: number) {
  if (proposedMs !== undefined && text === seconds(proposedMs)) return proposedMs;
  const match = /^(\d+)(?:[.,](\d{1,3}))?$/.exec(text.trim());
  if (!match) return null;
  const ms = Number(match[1]) * 1000 + Number((match[2] ?? '').padEnd(3, '0'));
  return Number.isSafeInteger(ms) ? ms : null;
}
const range = ({ startMs, endMs }: Pick<Beat, 'startMs' | 'endMs'>) =>
  `${startMs / 1000}–${endMs / 1000} s`;

export function ResolveTrim({ beat, onBack }: { beat: Beat; onBack: () => void }) {
  const stamp = JSON.stringify([beat.startMs, beat.endMs, beat.conflicts.map((cut) => cut.id)]);
  const [base, setBase] = useState({ stamp, startMs: beat.startMs, endMs: beat.endMs });
  const [chosen, setChosen] = useState(false);
  const [start, setStart] = useState(seconds(beat.startMs));
  const [end, setEnd] = useState(seconds(beat.endMs));
  const op = useOperation();
  const from = parseTime(start, base.startMs);
  const to = parseTime(end, base.endMs);
  const stale = stamp !== base.stamp;
  const bounds = cutBounds(beat.editor, beat.sourceDurationMs);
  const valid =
    from !== null &&
    to !== null &&
    from < to &&
    from >= bounds.startMs &&
    to <= bounds.endMs &&
    !bounds.locked;
  const choose = (cut: Pick<Beat, 'startMs' | 'endMs'>) => {
    setBase({ stamp, startMs: cut.startMs, endMs: cut.endMs });
    setChosen(true);
    setStart(seconds(cut.startMs));
    setEnd(seconds(cut.endMs));
  };
  return (
    <Page
      title="Choose a trim"
      back={onBack}
      backLabel="Cancel"
      error={op.error}
      action={{
        label: 'Resolve',
        disabled: !chosen || !valid || stale || op.busy,
        onPress: () =>
          void op.run(async () => {
            if (!chosen || !valid || stale) return;
            await sharing.edit(['trim', beat.id, from, to]);
            onBack();
          }),
      }}>
      <ThemedText>
        {beat.title} · Editable range {range(bounds)}
      </ThemedText>
      <ThemedText>
        Choose a proposal or enter a new range. Resolving applies that range for everyone.
      </ThemedText>
      <View style={styles.space} />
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
          icon={
            chosen && cut.startMs === from && cut.endMs === to
              ? 'checkmark.circle.fill'
              : 'scissors'
          }
          onPress={() => choose(cut)}
        />
      ))}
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
            onChangeText={(value) => {
              setChosen(true);
              setStart(value);
            }}
          />
        </View>
        <View style={styles.space}>
          <Field
            testID="sharing.to"
            label="End (seconds)"
            keyboardType="decimal-pad"
            value={end}
            onChangeText={(value) => {
              setChosen(true);
              setEnd(value);
            }}
          />
        </View>
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  space: { flex: 1 },
  times: { flexDirection: 'row', gap: Spacing.two },
});
