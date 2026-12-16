# Edit one Pulse together on iPhones and Macs

**Proposed for [#177](https://github.com/mieweb/pulse/issues/177).** Doug reviews and approves a specific revision in the draft PR before anyone assigns or starts implementation. Only then does this plan replace the earlier checklist. All checks below are pending.

One person records on an iPhone while another rearranges beats on a Mac. A third edits on a second phone without a connection. When that phone reconnects, everyone sees the same cut, captions and narration. Nobody has to keep a particular Mac running or check out the project.

## Decisions for review

| Decision                        | Proposed behavior                                                                                                                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What is the shared Pulse?       | One replicated document per project. Each device saves edits locally and exchanges changes when connected.                                                                               |
| Can I take my work elsewhere?   | Yes. A readable `pulse.yaml` and its media rebuild the editable project on a clean machine. Opening a copy starts an independent project. An authorized invitation rejoins the original. |
| What happens if edits disagree? | Merge independent changes. Preserve incompatible cuts for an editor to resolve. Undo affects only the local editor's own operations.                                                     |
| What do we prove first?         | Test the existing Yjs proposal with three simulated devices. A lost or duplicated beat blocks adoption. Bring the failing example back for review before changing engines.               |

The first release targets the full editable project. All collaborators can edit directly. The service is trusted with project content. End-to-end encryption, a review queue for edits and a separate server-side SQL model of the timeline are outside this proposal.

## One way to edit

The shared document holds stable project, beat and asset IDs, editable fields and the information needed to merge concurrent edits. Plain YAML describes the result of those edits. Recreating a live document from that text on every save would discard the history needed to recognize an offline collaborator's changes.

```mermaid
flowchart LR
    Command["Phone or Mac edit"] --> Doc["Local replica of the shared Pulse"]
    Doc <-->|"Save and recover"| Store["SQLite snapshot and updates"]
    Doc <-->|"Authorized changes"| Relay["Sync service"] <--> Peers["Other replicas"]
    Doc --> View["Local timeline rows"]
    Doc --> YAML["Portable pulse.yaml"]
    Files["Local media"] <-->|"Resumable transfer"| Vault["PulseVault"]
    Files --> Copy["Independent .pulse copy"]
    YAML --> Copy
```

Share one TypeScript model for edit commands, validation and reading a revision between Pulse and [Pulse Desktop](https://github.com/mieweb/pulse-desktop). Route UI and automated edits through those commands. Use the same field definitions to build the timeline, read and write YAML, and check export coverage. Keep filesystem and database code in platform adapters.

- **Live edits.** Use one Yjs document per shared project. SQLite can hold its durable snapshot, later updates and unsent changes. Only the derived timeline rows are rebuildable. Never turn writes to those rows back into edits. Personal drafts keep their [current storage](persistence.md) until the owner chooses Collaborate.
- **Portable copy.** Freeze one revision and include its referenced media. Define a versioned format with one authoritative YAML manifest. Today's [beat summary](../src/features/draft-transfer/beat-yaml.ts) is supplemental. Keep existing [v1 and v2 readers and library restore](persistence.md#pulse-files) separate. Validate IDs, references, paths and file integrity before importing. Reuse [copy planning](../src/db/project.ts) to remap IDs consistently. Exclude credentials, room membership, private history and device paths.
- **Rejoin.** Restore the saved replica or fetch the original document and missing updates with authorization. Preserve project and beat IDs. Importing even a hand-edited YAML copy never writes back to the room.

## What merges

Start with beats keyed by stable ID in a Yjs map. Keep their positions separate. Prototype an ordered list of immutable placement records and one active placement ID per beat. A move inserts a placement and changes that pointer in one transaction. Render only the winning placement of each live beat. This lets a trim follow a moved beat. Derive dense SQLite order and unique display numbers locally using deterministic tie breaks. Titles and numbers never identify beats.

| Concurrent actions                                              | Observable result to test                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two inserts at one gap, or two moves of one beat                | Both inserts survive in the same order everywhere. A moved beat appears exactly once, including after another insert at that position.                                                                                                                                    |
| Rename, trim and move                                           | Each field survives independently. Concurrent renames use the same deterministic winner on every device.                                                                                                                                                                  |
| Different trims of one beat, or a split against a changed range | Store whole proposals under distinct operation IDs with their common base. Preview the last uncontested cut, keep both choices through restart and require a resolution before final export. Resolve only the named alternatives. A late, concurrent proposal stays open. |
| Delete against edit or move                                     | Hide the beat everywhere. Retain the losing work and its media for explicit recovery. A late update cannot silently restore it.                                                                                                                                           |
| Two people edit captions                                        | Follow [#426](https://github.com/mieweb/pulse/issues/426) in this room. Keep collaborative text per beat with stable timed source references. Editing text alone leaves footage intact.                                                                                   |
| Undo or Redo after remote work                                  | Track local command origins. Undoing my trim preserves your rename. Skip an obsolete inverse safely and explain why. Never restore an old project over teammates' work.                                                                                                   |

## First assignment after approval

Build a headless Jest test in `src/features/collab/` using in-memory Yjs documents and synthetic media IDs. Limit this step to the model, fixtures and test dependencies. Leave the app, database, server and user files untouched.

1. Seed **A B C D E** once. Clone its encoded state into two phone replicas and one Mac replica. Give each its own writer identity.
2. Disconnect all three. Phone 1 moves E before A, then trims B from 0–10 s to 2–8 s. Keep these as separate [Undo steps](https://docs.yjs.dev/api/undo-manager) with `stopCapturing()` between commands. Phone 2 names B “Arrival” and inserts F after C. The Mac corrects C's caption.
3. Exchange [updates](https://docs.yjs.dev/api/document-updates) in different orders with duplicates. Deliver Phone 1's trim to the Mac before its move. Save the received bytes and restart the Mac before delivering the move. Do not resend the trim in this case.
4. Assert **E A B C F D** on all three, B named “Arrival” at 2–8 s, and C's corrected caption. Undo the trim on Phone 1 and sync again. On all three, only B's range returns to 0–10 s.
5. Add the two-move, same-gap insert, delete versus move and competing trim cases above. Compare normalized editable state and unresolved choices across all replicas, including after replay.

Return the focused test command, passing cases, smallest failing sequence if any, and a mapping from [current fields](../src/db/schema.ts) to shared, derived or private data. Check gaps against the [earlier design review](https://github.com/mieweb/pulse/issues/177#issuecomment-5369362708).

## From proof to release

Repeat the proof in Hermes and the Mac app's JavaScript runtime before integrating the editors. Open a phone fixture read-only on the Mac. Verify beat identity, timing and media references before enabling writes.

### 1. Save and recover on one device

- [ ] Opt in from a personal draft. Seed once from an allowlist and verify a lossless round trip before switching writers. Retry an interrupted conversion without duplicating the project. Preserve the source and any unsent edits on failure.
- [ ] Persist local updates and their pending status together before showing “Saved” or sending them. Save received bytes before acknowledging them. Rebuild rows in batches using [existing ordering rules](../src/db/drafts.ts). Kill the app at each write boundary, reopen offline and recover every saved edit. Test compaction with missing predecessors, a long-offline peer and pending deletions.
- [ ] Keep host context, grants, jobs and settings private. Test that an unrelated local table cannot block a selected export and an unclassified project field cannot disappear silently. Exercise [backup and recovery](persistence.md#launch-and-recovery) with unsent work. Restoring a backup must preserve work without restoring access or impersonating another replica. A newer document version opens safely read-only or requests an upgrade.

### 2. Join and reconnect

- [ ] Follow [#434](https://github.com/mieweb/pulse/issues/434) for **… → Collaborate**. Exchange an expiring link or QR invitation for renewable project access over TLS. Distinguish participants from their devices. Test leaving and revocation. Playback links remain read-only. Deny unauthorized room and media access, including on an existing connection. Offer a private recovery copy for unsent work after access ends.
- [ ] Verify the [pinned yorm proposal](https://github.com/mieweb/pulse/issues/177#issuecomment-5383684059) for a WebSocket service alongside PulseVault. Prove authorization and durable receipts against the actual adapters. Clear pending changes only after durable server confirmation. Test dropped acknowledgments, service restart, iOS suspension and reconnect. Presence expires without changing the project.

### 3. Transfer media and prove portability

- [ ] Assign asset IDs during offline capture. Reuse [resumable uploads](../src/features/upload/core/upload-manager.ts), verify downloads and deduplicate immutable originals. Support a beat without a local file even where the schema currently requires a filename. Test thumbnail-first loading, retries and full disks. A metadata edit transfers no video. Respect [media holds](../src/core/media-holds.ts) through Undo, deletion and export.
- [ ] Pin the revision during export. Identify missing assets or unresolved cuts and offer recovery before producing a final movie or complete copy. Reopen the YAML and media on a clean machine without the original database. Compare IDs after remapping, order, timing, captions, narration and rendered output. Exercise legacy imports, backups and PulseKit separately.

### 4. Demonstrate the whole workflow

- [ ] On two iPhones and a Mac, repeat the opening scenario with real media. Include split, crop, speed, stills, stabilization, overlays and anchored voiceovers. Compare preview frames, audio timing and export duration. Test edits during export and verify the next export includes them.
- [ ] Measure cold launch, first editable frame, reconnect and bytes transferred on a small project and a 1 GB fixture. Compare against the same devices on `main`. No startup scan that hashes every video or archive rewrite per edit. The [earlier device report](https://github.com/mieweb/pulse/pull/296#issuecomment-6928664443) attributed the prototype's 651-second upgrade to hashing and copying media. It measured 15 ms to serialize YAML.
- [ ] Record runtime and device coverage, failures, the [phone accessibility and reach review](one-handed-navigation.md), and results of the [repository checks](../AGENTS.md#verification). Before release, document retention and recovery limits for deleted media, old replicas and ended rooms.
