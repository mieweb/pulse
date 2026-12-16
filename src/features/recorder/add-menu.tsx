import { type AddMenuProps, addMenuActions } from './add-menu-actions';
import { RecorderRoundButton } from './recorder-round-button';
import { PlusMenu } from './plus-menu';

/**
 * The recorder's "+": Screen and Mac display where offered, Videos and photos,
 * and From another Pulse while another draft has clips (the shared `PlusMenu`: the iOS system
 * menu, an Android popover).
 */
export function AddMenu({
  onImport,
  onCaptureAndNarrate,
  onRecordScreen,
  onRecordMac,
  screenAvailable,
  onFromAnotherPulse,
  disabled,
  busy,
  progress,
  progressText,
  progressCount,
}: AddMenuProps) {
  return (
    <PlusMenu
      sections={[
        addMenuActions({
          onImport,
          onCaptureAndNarrate,
          onRecordScreen,
          onRecordMac,
          screenAvailable,
          onFromAnotherPulse,
        }),
      ]}
      enabled={!disabled && !busy}
      label="Add a clip"
      renderButton={(onPress) => (
        <RecorderRoundButton
          icon="plus"
          onPress={onPress}
          disabled={disabled}
          busy={busy}
          progress={progress}
          progressText={progressText}
          progressCount={progressCount}
          label="Add a clip"
        />
      )}
    />
  );
}
