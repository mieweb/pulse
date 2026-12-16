# Pulse replica proof

The [first assignment](https://github.com/mieweb/pulse/blob/20d4e23f65cafffe6ffdf5e920406ef5180ee540/docs/collaborative-editing-plan.md#first-assignment-after-approval)
runs entirely in Jest with synthetic media. From the repository root on Node 24, run
`npm test -- --runInBand src/features/collab` after `npm ci`.

- [Three replicas](replica.test.ts) exchange duplicate and out-of-order Yjs updates. The simulated
  Mac restarts between a trim and its missing predecessor. All three devices must end with
  **E A B C F D**, “Arrival” on B and the corrected caption on C. Undo on Phone 1 restores
  only B's range. Separate cases cover competing moves, inserts, deletion and conflicting cuts.
- [Catalog recovery](catalog.test.ts) scans two temporary Pulse folders into one in-memory SQLite
  database. Two beats share one recording, another beat awaits media, and a loose file has the
  same basename. Rebuilding must preserve both listings. A saved rename and its pending update
  also reopen from disk after losing the cache. Failed scans roll back.

The [test model](replica.fixture.ts) uses readable YAML and the exact Yjs updates it references.
It rejects inconsistent history. It keeps all updates and uses one synthetic asset per beat.
The catalog test assumes a fixed asset layout and reads only the manifest to list beats. These
fixtures leave the app and its database untouched. Crash durability, authenticated delivery,
compaction, timed caption fidelity, playback and native compatibility remain untested.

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

## Rebuildable SQLite catalog

Cache only project ID, location, title and revision, current beat IDs by project with titles,
durations and asset references, and each local file's root, relative path, type, size, modification
time and links to owners. Index missing-media beats and unreferenced files independently. A scan
cannot create edits or authorize [media deletion](../../../docs/persistence.md#media).
