# Pulse working documents

The [collaboration plan](https://github.com/mieweb/pulse/blob/20d4e23f65cafffe6ffdf5e920406ef5180ee540/docs/collaborative-editing-plan.md)
makes each Pulse document authoritative. This implementation can save and reopen a subset of the
editable cut, merge offline edits and populate the [library browser](../../../docs/persistence.md#browse-the-library).
**Existing drafts still depend on `pulse.db`.** Recording, the editor, movie export, transfers and
library backups still use their existing persistence paths. No automatic conversion runs.

## Reading and committing a revision

[PulseDocument](document.ts) opens an app-owned working directory directly. The versioned
`pulse.yaml` includes the title, stable beat and asset IDs, order, trims, conflicting proposals,
plain caption text and SHA-256 keys for the required Yjs updates and pending deliveries.
`history/<key>` holds the exact update bytes. The test format uses one original per beat under
`media/<assetId>`. Never treat a transfer archive's supplemental YAML as a working revision.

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

## Verification and open work

Use Node 24.3 or later in the Node 24 series with the root lockfile.

```sh
npm ci
npm test -- --runInBand src/features/collab src/features/library-catalog src/core/commit-pulse-revision.test.ts src/utils/file-store.test.ts
modules/pulse-revision/tests/check.sh
node scripts/collab-runtime/run.mjs
```

The [runtime instructions](../../../scripts/collab-runtime/README.md) include macOS prerequisites
and an isolated reproduction of the **yorm 0.1.0 persistence failure**. In that test the peer saw
the rename before storage started. After an injected append or snapshot failure, restart lost it.
No relay is connected. A service must verify membership, durably persist and replay accepted updates,
return idempotent receipts, and protect immutable originals before live editing is enabled.

On the iPhone 17 Pro simulator with iOS 27.3 a temporary entry point ran the actual native writer
against a synthetic recording. It saved a Unicode title and trim, refused a stale edit, then
reopened after process termination with identical YAML state and two pending IDs. Rebuilding after
removing only the cache produced identical rows for three projects, four beats and ten files.
All ten files had the same SHA-256 digests before and after. The host interruption tests and this
simulator run leave phone power loss and native Android runtime behavior unverified.

The [host engine tests](../../../scripts/collab-runtime/suite.mjs) cover Hermes and JavaScriptCore,
including a project transferred between engines. The desktop app, physical devices, live transport,
full media editing and the 1 GB performance comparison remain unverified. Before switching ownership,
protect all legacy write, recovery, retention and backup paths and prove lossless migration of the
fields below. The legacy folder deletion guard retains recognizable document and recovery files.

## Proposed field ownership

Today [SQLite holds the live drafts](../../../docs/persistence.md). This map groups the
[current fields](../../db/schema.ts) by their intended destination. The proof does not migrate rows
or change [existing transfers and backups](../../db/project.ts).

- **Project.** Keep `drafts.id`, name, description and its generated flag, dates, summary marker
  and cutoff, creation source, caption placement and switches, and both audio mutes in the document.
- **Beats.** Keep `segments.id`, project membership, addition time, title, placement, source duration,
  edits, holds, stabilization recipe, picture lineage and overlays. Reference the original, still,
  stabilization source and any baked edit by asset ID. Preserve legacy `label` and `lastClipNumber`
  during conversion. Derive dense order and resolve badge collisions without changing beat IDs.
- **Words and narration.** Retain source IDs, timings, model and words from `clip_transcripts`,
  manual `captionEdit` values and legacy `draft_transcripts.lines` and `editedLines` with the
  exact timeline they describe. Preserve `voiceover_takes` IDs, names, sequence, dates, audio,
  anchors, offsets, trims, speed, captions and replacement links, including hidden source audio.
- **Recovery.** Keep matching Yjs history, unresolved edits and pending deliveries with the document.
  Migration must preserve local `undoHistory`, dormant rows and held media. Local Undo in the proof
  does not convert legacy checkpoints.
- **Derived values.** Recompute thumbnails, merged exports, signatures, measured layout, transcript
  processing status and preview durations. Preserve measured timing for legacy baked edits.
- **Outside the shared document.** Keep library `settings`, upload destinations and credentials,
  draft upload and host context, callback permissions, Send timestamps, `upload_jobs`,
  `upload_receipts` and `local_settings` separate from the disposable catalog.
