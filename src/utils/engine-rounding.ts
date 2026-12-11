/**
 * iOS (pulse-editor `Join.trimRange`) rounds a trimmed window's end to whole ms before snapping it
 * to a source frame; Android (`MergePlan.window`) snaps the ms as stored. They differ only for a
 * fractional end off the frame grid (a legacy window: 416.6 ms at 30 fps is frame 13 on iOS, 12 on
 * Android), so the editor's frame maths follow the engine of the platform it runs on. Its own
 * module so tests can load the maths as either platform.
 */
export const WHOLE_MS_BEFORE_FRAME = process.env.EXPO_OS === 'ios';
