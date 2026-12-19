# Pulse working documents

Follow [Edit a Pulse together](../../../docs/persistence.md#edit-a-pulse-together) for the iPhone
and Mac workflow. **A shared Pulse has one source of truth**, its working document. Each participant
keeps a replica. SQLite holds rebuildable library entries for these documents. The
[collaboration plan](../../../docs/collaborative-editing-plan.md)
also covers migration of personal drafts, which still depend on `pulse.db`.

## Reading and committing a revision

[PulseDocument](document.ts) opens an app-owned working directory directly. The versioned
`pulse.yaml` includes the title, stable beat and asset IDs, order, trims, conflicting proposals,
plain caption text, owner, validated editor metadata and SHA-256 keys for the required Yjs updates
and pending deliveries. `history/<key>` holds the exact update bytes. `media/<assetId>` holds the
originals, named by SHA-256 and extension. Multiple beats can reference one file. Keep the folder
together. YAML alone cannot reconstruct concurrent edits. A transfer archive's supplemental YAML
uses a different format.

1. Open by verifying the supported format, update digests and agreement between YAML and replay.
   On damage, offer a verified `pulse.yaml.previous` read-only. Keep all recovery inputs.
2. Apply a synchronous command. Stage new immutable records and pass newly added media paths to
   the [native writer](../../../modules/pulse-revision/README.md). It compares the expected
   manifest under a lock and publishes the new YAML atomically. Reopen after any failed or
   uncertain write. Only a successful commit exposes its new pending updates.
3. Refresh the separate catalog. A failed refresh cannot roll back a document. A delivery
   receipt may clear only its named updates. Compact by merging encoded updates, preserving
   both unacknowledged IDs and received edits waiting for a predecessor. Old files remain
   available until a retention policy can safely reclaim them.

[Replica](replica.ts) records competing placements and titles in Yjs order. An earlier version
overwrote the losing value in a map. Moving B to opposite ends of A B C D E, syncing and undoing
the winning move then hid B entirely. [The regression tests](concurrent-undo.test.ts) require the
other move to survive Undo and the winning position to return on Redo. A delete remains effective
until its author undoes it. A conflicting trim shows the last agreed range and stores both choices.

## Nearby connections

The owner's iPhone admits each new device. The [room](room.ts) advertises opaque channel IDs with
Bonjour and uses the [same Swift transport](../../../modules/pulse-nearby/ios/NearbyTransport.swift)
on both platforms. TLS 1.2 uses a 256-bit pre-shared secret with AES-128-GCM. The code grants access
to whoever redeems it first. Share it privately. Display names are chosen by participants, without
account verification. The owner identity in the document is fixed. Permissions are per device.

- A [pairing code](access.ts) is a ten-minute, single-use bearer credential. The owner creates a
  separate key for each admitted device and a separate key for each linked Mac and editor pair.
  Only the owner can issue invitations or revoke access. A Mac cannot admit new editors. Renewal
  of alternate connections requires contact with the owner. Permissions last up to 24 hours and
  refresh every six hours while connected. Stopping one host leaves the other hosts available.
- The iPhone stores credentials in its local Keychain. The Mac stores them in private files under
  `~/Library/Application Support/Pulse Nearby/Access`, alongside the separate `drafts` folder.
  Neither credentials nor routing information enter YAML or the catalog. Retain the owner's
  installation. There is no ownership recovery, transfer or automatic re-enrollment after leaving.
  An offline device may learn only that its old connection no longer works.
- On connection, devices exchange committed record IDs. Each requests missing records, checks the
  digest, merges, validates and publishes before sending an acknowledgment. A peer's next inventory
  also proves receipt if the connection dropped. Pending IDs track the first durable peer receipt.
  Other peers independently request any records they lack. Keep downloads and saved edits when a
  device leaves. Access control cannot withdraw copies already made by another editor.
- [Originals](originals.ts) transfer only when missing, one 128 KiB chunk at a time. A first-chunk
  probe recovers the file length, even after an interrupted final write. Verify the full digest
  before publishing or advertising availability. An edit can arrive before its recording.
  [Protocol](protocol.ts) limits include 2 MiB frames, 24,000 history IDs per inventory and
  1,400,000 bytes of initial edit data per invitation. Large histories need further work.
- [The draft bridge](draft-bridge.ts) copies a snapshot in either direction. It validates
  [editor metadata](editor-metadata.ts), verifies media and uses the existing transactional copy
  path for a private draft. Legacy Undo, jobs, settings and upload credentials stay private.
  Original media, including hidden footage, can be recovered by an invited editor. Unsupported
  cuts and incompatible legacy caption edits block copying. A shared edit never writes to the
  source draft. Record into a personal draft or add existing video to the shared timeline.

## Build and verify

Use Node 24.3 or later in the Node 24 series, the root lockfile and Xcode on macOS. Rebuild the
native iOS app with the new Expo module and Bonjour declarations. The simulator requires ad hoc
signing for Keychain access. Its listener accepts connections only through the local Mac's
loopback interface. Device builds restrict incoming connections to the local link.

```sh
npm ci
npm run ios
node scripts/nearby-mac/build.mjs
open "tmp/Pulse Nearby.app"
```

The [Mac builder](../../../scripts/nearby-mac/build.mjs) targets macOS 14 or later on the build
machine's architecture. It bundles Node, a SwiftUI window and local transport and commit helpers.
Use the official Node distribution with its LICENSE file. The app is ad hoc signed for development.
The process runs with the app. It requires no daemon, remote server or PulseVault deployment.

```sh
npm test -- --runInBand src/features/collab src/features/library-catalog src/core/commit-pulse-revision.test.ts src/utils/file-store.test.ts
modules/pulse-revision/tests/check.sh
node scripts/collab-runtime/run.mjs
python3 modules/pulse-nearby/tests/smoke.py
node scripts/nearby-mac/check.mjs
```

The [transport test](../../../modules/pulse-nearby/tests/smoke.py) covers incorrect keys, framing
and restart. The [three-process test](../../../scripts/nearby-mac/check.mjs) uses isolated folders
and real Bonjour and TLS. It checks media bytes, a Mac taking over after the owner disconnects,
offline restart, convergence and revocation. Fixture commands are excluded from production builds.
The [runtime instructions](../../../scripts/collab-runtime/README.md) also include an isolated
reproduction of the yorm 0.1.0 persistence failure. This transport uses the local writer for receipts.

## Evidence and remaining work

Two iOS 27.3 simulators (17 Pro and 16e) and the Mac service connected with a two-beat synthetic
recording. With the owner in the background, the editor renamed a beat and the Mac trimmed it.
After the Mac stopped hosting, a local caption survived an editor restart. Reconnecting the owner
produced identical beats and revision digests, four verified records and one identical original on
each replica, with no pending IDs. After revocation the editor made a private draft. A selection
export with unrelated `endpoint_grants` and `endpoints` tables had both beats, the caption, one
unchanged recording and no grants. See the [phone flow evidence](../../../docs/one-handed-navigation.md#nearby-editing).

A separate SwiftUI harness drove the Mac service through Undo, Redo, adding a movie, saving and
relaunching, and rendered the library offscreen. Visible Mac playback and interaction, physical
device networking, background suspension on hardware and battery impact remain unverified.

On the iPhone 17 Pro simulator with iOS 27.3 a temporary entry point ran the actual native writer
against a synthetic recording. It saved a Unicode title and trim, refused a stale edit, then
reopened after process termination with identical YAML state and two pending IDs. Rebuilding after
removing only the cache produced identical rows for three projects, four beats and ten files.
All ten files had the same SHA-256 digests before and after. The host interruption tests and this
simulator run leave phone power loss and native Android runtime behavior unverified.

The [host engine tests](../../../scripts/collab-runtime/suite.mjs) cover Hermes and JavaScriptCore,
including a project transferred between engines. Full editor and rendered movie parity on multiple devices and the 1 GB performance
comparison remain unverified. Before switching ownership,
protect all legacy write, recovery, retention and backup paths and prove lossless migration of the
fields below. The legacy folder deletion guard retains recognizable document and recovery files.

## Proposed field ownership

Today [SQLite holds personal drafts](../../../docs/persistence.md). This map groups the
[current fields](../../db/schema.ts) by their intended destination for future migration.
[Existing transfers and backups](../../db/project.ts) cover personal drafts.

- **Project.** Keep `drafts.id`, name, description and its generated flag, dates, summary marker
  and cutoff, creation source, caption placement and switches. Apply legacy track mutes to the
  existing recordings when converting older drafts.
- **Beats.** Keep `segments.id`, project membership, addition time, title, placement, source duration,
  edits, source audio mute, holds, stabilization recipe, picture lineage and overlays. Reference the original, still,
  stabilization source and any baked edit by asset ID. Preserve legacy `label` and `lastClipNumber`
  during conversion. Derive dense order and resolve badge collisions without changing beat IDs.
- **Words and narration.** Retain source IDs, timings, model and words from `clip_transcripts`,
  manual `captionEdit` values and legacy `draft_transcripts.lines` and `editedLines` with the
  exact timeline they describe. Preserve `voiceover_takes` IDs, names, sequence, dates, audio,
  anchors, offsets, trims, speed, recording groups, mutes, captions and replacement links,
  including hidden source audio.
- **Recovery.** Keep matching Yjs history, unresolved edits and pending deliveries with the document.
  Migration must preserve local `undoHistory`, dormant rows and held media. Local Undo in the proof
  does not convert legacy checkpoints.
- **Derived values.** Recompute thumbnails, merged exports, signatures, measured layout, transcript
  processing status and preview durations. Preserve measured timing for legacy baked edits.
- **Outside the shared document.** Keep library `settings`, upload destinations and credentials,
  draft upload and host context, callback permissions, Send timestamps, `upload_jobs`,
  `upload_receipts` and `local_settings` separate from the disposable catalog.
