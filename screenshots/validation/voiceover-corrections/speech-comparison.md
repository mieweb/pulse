# Narration intelligibility at 1.25×

A local English speech recognizer recovered all 23 words of a synthetic narration after Pulse's native AVFoundation export fitted the take at 1.25×. It recognized the final word “river” in both recordings. On the original it transcribed “beat” as “bead.”

| Measurement                       | [Original audio](./speech-original.m4a) | [Fitted audio](./speech-at-1.25x.m4a) |
| --------------------------------- | --------------------------------------: | ------------------------------------: |
| Recognized reference words        |                                 22 / 23 |                               23 / 23 |
| Audio file duration               |                                 8.785 s |                               7.167 s |
| Active speech span                |                                 8.575 s |                               6.865 s |
| Median voiced pitch               |                                174.4 Hz |                              174.8 Hz |
| 10th–90th percentile voiced pitch |                          126.7–202.1 Hz |                        127.4–202.0 Hz |

The active speech spans give a speed ratio of 1.2491×. File durations include padding around the speech. The median pitch rose by 4 cents, or 0.04 semitones. These results cover one synthetic English voice and passage. Listening to the samples enables direct comparison of artifacts, naturalness, and pace.

**Reference script.** Today we are recording a short demonstration. First choose the starting beat. Then listen to the original narration. The last word is river.

**Method.** The source uses the macOS Samantha speech synthesis voice. The fitted sample uses the audio from the app's native export with a silent video track. On an Apple Silicon Mac, FFmpeg decoded both files to mono 16 kHz PCM. Whisper base.en transcribed both with the same CPU settings and no reference prompt. Word errors count insertions, deletions, and substitutions after case and punctuation normalization. The speech span covers the first through last 25 ms window above a threshold of 35 dB below the loudest window. Praat estimated pitch every 10 ms using autocorrelation over 75–500 Hz. [Full transcripts, word timestamps, sample hashes, model revision, and analysis settings](./speech-comparison.json)
