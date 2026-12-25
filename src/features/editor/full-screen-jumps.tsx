import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeOut } from 'react-native-reanimated';

import { Icon } from '@/components/icon';

import {
  JUMP_FADE_MS,
  JUMP_HALF_HEIGHT,
  JUMP_ROW_HEIGHT,
  JUMP_ROWS,
  JUMP_STACK_WIDTH,
  JUMP_WINDOW_MS,
  jumpAt,
  jumpCenter,
  jumpFeedback,
  jumpTarget,
  type Jump,
  type JumpFeedback,
} from './preview-jump';
import { formatTime, type TimelineLayout } from './timeline-geometry';
import type { PreviewTransport } from './use-preview-transport';

export const jumpActions = [
  { name: 'back10', label: 'Back 10 seconds', direction: -1, step: 10 },
  { name: 'forward10', label: 'Forward 10 seconds', direction: 1, step: 10 },
  { name: 'back5', label: 'Back 5 seconds', direction: -1, step: 5 },
  { name: 'forward5', label: 'Forward 5 seconds', direction: 1, step: 5 },
  { name: 'previousBeat', label: 'Previous beat', direction: -1, step: 'beat' },
  { name: 'nextBeat', label: 'Next beat', direction: 1, step: 'beat' },
] as const;

export function useFullScreenJumps(
  enabled: boolean,
  ctl: Pick<PreviewTransport['ctl'], 'getPlayheadMs' | 'jumpPreviewTo'>,
  layout: TimelineLayout,
  bounds: { width: number; top: number; bottom: number },
) {
  const [feedback, setFeedback] = useState<JumpFeedback | null>(null);
  // A second release can arrive before React has painted the first one.
  const latest = useRef<JumpFeedback | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clear = useCallback(() => {
    clearTimeout(timer.current);
    latest.current = null;
    setFeedback(null);
  }, []);
  useEffect(() => {
    // A hold, blur or exit ends the sequence even if the second has not elapsed.
    if (enabled) return clear;
  }, [enabled, clear]);

  const jump = (command: Jump, y: number) => {
    if (!enabled) return;
    const from = ctl.getPlayheadMs();
    const target = jumpTarget(command, from, layout);
    if (target !== from && !ctl.jumpPreviewTo(target)) return;
    const next = jumpFeedback(command, Math.abs(target - from), y, Date.now(), latest.current);
    latest.current = next;
    setFeedback(next);
    clearTimeout(timer.current);
    // Keep the row hit areas alive through the exit animation. The count still expires at 1 s.
    timer.current = setTimeout(() => setFeedback(null), JUMP_WINDOW_MS);
    AccessibilityInfo.announceForAccessibility(formatTime(target));
  };

  return {
    clear,
    feedback: enabled ? feedback : null,
    tap: (x: number, y: number) => {
      const last = latest.current;
      const visible = last && Date.now() - last.at < JUMP_WINDOW_MS + JUMP_FADE_MS ? last : null;
      const command = jumpAt(x, y, bounds.width, visible);
      if (!command) {
        clear();
        return false;
      }
      // Keep the arrows still for the whole series, including repeated 5s and beat taps.
      jump(command, visible?.y ?? jumpCenter(y, bounds.top, bounds.bottom));
      return true;
    },
    onAction: (name: string) => {
      const command = jumpActions.find((action) => action.name === name);
      if (command) jump(command, bounds.bottom - JUMP_HALF_HEIGHT);
    },
  };
}

const fade = FadeOut.duration(JUMP_FADE_MS);
const numbers = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

/** The stationary picture recognizer handles these targets too, so holds and pinches still work. */
export function FullScreenJumps({ feedback }: { feedback: JumpFeedback }) {
  const { direction, step, amount, y } = feedback;
  return (
    <Animated.View
      testID="editor.jumps"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      exiting={fade}
      style={[styles.overlay, { top: y - JUMP_HALF_HEIGHT }]}>
      {([-1, 1] as const).map((side) => (
        <View key={side} style={[styles.side, side < 0 ? styles.left : styles.right]}>
          <View style={styles.stack}>
            {JUMP_ROWS.map((choice, index) => {
              const active = side === direction && step === choice;
              const color = active ? '#000' : '#fff';
              return (
                <View
                  key={choice}
                  testID={`editor.jump.${side < 0 ? 'back' : 'forward'}.${choice}`}
                  style={[styles.row, side > 0 && styles.reverse, active && styles.active]}>
                  <View style={styles.arrows}>
                    {JUMP_ROWS.slice(index).map((key, i) => (
                      <Icon
                        key={key}
                        name={side < 0 ? 'chevron.left' : 'chevron.right'}
                        size={15}
                        style={i > 0 ? styles.nextArrow : undefined}
                        weight="bold"
                        tintColor={color}
                      />
                    ))}
                  </View>
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    maxFontSizeMultiplier={1.3}
                    style={[styles.label, { color }]}>
                    {choice === 'beat' ? 'Beat' : `${numbers.format(choice)}s`}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>
      ))}
      <View style={styles.total}>
        <Text
          testID="editor.jumpTotal"
          numberOfLines={1}
          adjustsFontSizeToFit
          maxFontSizeMultiplier={1.35}
          style={styles.amount}>
          {amount < 0.05 ? (
            direction > 0 ? (
              'End'
            ) : (
              'Start'
            )
          ) : (
            <>
              {direction > 0 ? '+' : '−'}
              {numbers.format(amount)}
              <Text style={styles.unit}>
                {step === 'beat' ? (amount === 1 ? ' beat' : ' beats') : 's'}
              </Text>
            </>
          )}
        </Text>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    width: '100%',
    height: 2 * JUMP_HALF_HEIGHT,
    direction: 'ltr',
    alignItems: 'center',
    justifyContent: 'center',
  },
  side: { position: 'absolute', width: '33.333%', alignItems: 'center' },
  left: { start: 0 },
  right: { end: 0 },
  stack: {
    width: '90%',
    maxWidth: JUMP_STACK_WIDTH,
    borderRadius: 24,
    backgroundColor: 'rgba(0,0,0,0.72)',
  },
  row: {
    height: JUMP_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
    borderRadius: 24,
    gap: 5,
  },
  reverse: { flexDirection: 'row-reverse' },
  active: { backgroundColor: 'white' },
  arrows: { flexDirection: 'row', alignItems: 'center' },
  nextArrow: { marginStart: -5 },
  label: { fontSize: 14, fontWeight: '600', flexShrink: 1 },
  total: {
    maxWidth: '33%',
    borderRadius: 24,
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: 'rgba(0,0,0,0.75)',
  },
  amount: {
    color: 'white',
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    fontSize: 26,
    writingDirection: 'ltr',
  },
  unit: { fontWeight: '600', fontSize: 16 },
});
