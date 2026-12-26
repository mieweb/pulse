# Edit one Pulse together on iPhones and Macs

**Implementation in review for [#177](https://github.com/mieweb/pulse/issues/177).** [Try nearby editing](persistence.md#edit-a-pulse-together) or review the [implementation and evidence](../src/features/collab/README.md#evidence-and-remaining-work).

**What works today.** Share a draft once by [nearby offer or private link](persistence.md#edit-a-pulse-together) and keep using the same camera, timeline and export controls. The owner's phone or tablet coordinates nearby edits. A linked Mac can keep hosting for authorized editors. Each installation remembers its memberships and reconnects while the app is open. No Vault server is required.

[My Devices](persistence.md#link-your-own-devices) now remembers personal device links separately from project invitations. The [plan](my-devices-plan.md) covers per-device project sync, desktop roles and guest expiration.

**History and recovery.** New collaborations include the owner's saved edits and deleted
footage. For an older collaboration, the owner can opt in from **Sharing → Share history**.
The [shared history](../src/features/collab/README.md#shared-history) records subsequent
document changes. Restoring one deleted beat makes a new edit while each device’s Undo and
Redo arrows remain local. A published video contains the finished cut.

**Storage rollout.** [Working documents](../src/features/collab/working-documents.ts) now
start at creation in the standalone app. SQLite transactions prepare edits, publish the
private YAML or shared revision, then commit the editor’s local view. The original rollout kept SQLite in charge of
personal drafts and created a separate collaboration snapshot. That left earlier Undo outside
the room. The [migration tests](../src/features/collab/working-documents.test.ts) cover
interruption, folder-only recovery and same-document enrollment. The release checklist below
still includes large-library performance, end-to-end export, physical peers and full-document
backups. Keep `pulse.db` for local data and any draft awaiting conversion.

One person records on an iPhone while another rearranges beats on a Mac. A third edits on a second phone without a connection. When that phone reconnects, everyone sees the same cut, captions and narration. Nobody has to keep a particular Mac running or check out the project.

## Decisions for review

**The Pulse document is the single source of truth for each project, personal or shared.** If the entire SQLite catalog disappears, you can still open a document directly, edit it offline, play and export it with its media, and sync pending edits after reconnecting.

| Decision                        | Proposed behavior                                                                                                                                                                             |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What does SQLite do?            | It caches a library-wide view of every project, every beat and every file on disk. Rebuild it from the Pulse documents and their folders.                                                     |
| Can I take my work elsewhere?   | Yes. A readable `pulse.yaml` and its media rebuild the editable project on a clean machine. Opening a copy starts an independent project. An authorized invitation rejoins the original.      |
| What happens if edits disagree? | Merge independent changes. Preserve incompatible cuts for an editor to resolve. Undo affects only the local editor's own operations.                                                          |
| What do we prove first?         | Test Yjs, the proposed library for merging edits, with three simulated devices. A lost or duplicated beat blocks adoption. Bring the failing example back for review before changing engines. |

The target is the full editable project. All collaborators can edit directly. Trust each invited device with the original recordings, including footage outside the selected trims. Only the owner admits new devices or revokes access. Changing the host preserves ownership.

## One document per Pulse

The [live library](persistence.md) uses a document per Pulse and creates separate `.pulse` transfer snapshots on demand. From the first recording, each project lives in its own document. Private drafts store the cut and all subsequent changes in `pulse.yaml`. Choosing **Collaborate** initializes Yjs from that file and adds its update records to the same folder. Devices keep the same Pulse ID and the history from before sharing.

For example, renaming a Pulse changes its document first. The library can refresh the displayed name later. If the catalog says “Untitled” and the document says “Arrival”, the app shows “Arrival” and repairs the catalog. A stale entry can never change or delete a document.

```mermaid
flowchart LR
    Command["Phone or Mac edit"] --> Doc["Pulse document on this device"]
    Doc -->|"Projects and beats"| Catalog["Rebuildable SQLite catalog"]
    Folders["Library folders and subfolders"] -->|"Files on disk"| Catalog
    Catalog --> Browse["Browse all beats and files"]
    Doc --> View["Editor, playback and export"]
    Doc --> Copy["Independent copy with media"]
    Doc <-->|"Edits and missing media"| Host["Owner’s phone, tablet or linked Mac"]
    Host <--> Peers["Other document replicas"]
```

### What lives where

- **Pulse document.** Use a working folder or package with a readable, versioned `pulse.yaml`. It defines the committed revision, stable IDs, title, ordered beats, edits, captions, narration and media references. Its contents must suffice to reconstruct the editable cut with the referenced media. Today's [beat summary](../src/features/draft-transfer/beat-yaml.ts) covers only part of that state.
- **Collaboration data inside that document.** After first sharing, the YAML points to the matching Yjs history, unresolved edits and updates awaiting delivery. Yjs uses these records to merge edits. Playback and export always read the committed document revision. If the history disagrees with the manifest, preserve both for recovery and offer the last verified revision read-only. Never pick a winner by file date.
- **SQLite catalog.** Cache the project list, beats across projects and local files for fast browsing. Opening a Pulse directly bypasses the cache. Edits always go to the document first.

### Browse all beats and files

The catalog answers two questions without opening every project each time. Scope it to the current user's library on this device.

| Library view                                                 | How to rebuild it                                                                                                                                                                                                                         |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **All beats** — which beats are in which Pulses?             | Read each document's ID, location, title and revision. Index every current beat by project ID and beat ID, including its title, duration and asset references. Keep beats visible even when their media is missing locally.               |
| **On disk** — which files do I have and where are they used? | Scan every file in the current library's folders and subfolders. Cache the root, relative path, type, size and modification time. Match files to document references so the list includes both shared files and files with no known beat. |

If two Pulses each reference the same file once, **All beats** shows two beats and **On disk** shows one file linked to both. Drop a new recording into a subfolder and it appears in **On disk** after the next scan. Only adding it to a Pulse creates a beat. Discovery alone never uploads it.

Refresh affected entries after saves and file changes. Check for outside changes in the background on launch and resume, with a full rescan available on demand. Keep startup independent of scanning. If a folder is inaccessible, mark its status unknown. Never relink by filename alone or use a missing cache entry to justify [media deletion](persistence.md#media).

### One way to save

Share one TypeScript model for edits, validation and reading a revision between Pulse and [Pulse Desktop](https://github.com/mieweb/pulse-desktop). UI actions, automated edits and remote changes all use the same document writer. Build the timeline in memory from the document. Use the same field definitions for YAML and export coverage.

1. Stage new local media and, for a shared Pulse, immutable Yjs updates inside the document. Reuse unchanged media.
2. Durably write the new files, then atomically replace `pulse.yaml` to commit the revision. Retain the previous verified revision through recovery. Only committed changes can be marked saved or sent to peers.
3. Refresh the optional catalog independently. If the refresh fails, the save still stands and export still works.

**Copy or rejoin.** A [`.pulse` transfer](persistence.md#pulse-files) freezes a cut with the retained Undo and Redo steps and their media. It omits the full activity log, credentials, device paths and room access. Independent imports validate references, paths and integrity and apply the [ID remapping rules](../src/db/project.ts). To resume collaboration, authorize access to the original document and exchange missing updates with its identity intact.

## What merges

Start with beats keyed by stable ID in a Yjs map. Keep their positions separate. Prototype an ordered list of immutable placement records and one active placement ID per beat. A move inserts a placement and changes that pointer in one transaction. Render only the winning placement of each live beat. This lets a trim follow a moved beat. Derive order and unique display numbers deterministically in memory. Titles and numbers never identify beats.

| Concurrent actions                                              | Observable result to test                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two inserts at one gap, or two moves of one beat                | Both inserts survive in the same order everywhere. A moved beat appears exactly once, including after another insert at that position.                                                                                                                                    |
| Rename, trim and move                                           | Each field survives independently. Concurrent renames use the same deterministic winner on every device.                                                                                                                                                                  |
| Different trims of one beat, or a split against a changed range | Store whole proposals under distinct operation IDs with their common base. Preview the last uncontested cut, keep both choices through restart and require a resolution before final export. Resolve only the named alternatives. A late, concurrent proposal stays open. |
| Delete against edit or move                                     | Hide the beat everywhere. Retain the losing work and its media for explicit recovery. A late update cannot silently restore it.                                                                                                                                           |
| Two people edit captions                                        | Follow [#426](https://github.com/mieweb/pulse/issues/426) in this room. Keep collaborative text per beat with stable timed source references. Editing text alone leaves footage intact.                                                                                   |
| Undo or Redo after remote work                                  | Track local command origins. Undoing my trim preserves your rename. Skip an obsolete inverse safely and explain why. Never restore an old project over teammates' work.                                                                                                   |

## Three-device merge proof

The [replica tests](../src/features/collab/replica.test.ts) reproduce this scenario with in-memory Yjs documents and synthetic media IDs. Run `npm test -- --runInBand src/features/collab`.

1. Seed **A B C D E** once. Clone its encoded state into two phone replicas and one Mac replica. Give each its own writer identity.
2. Disconnect all three. Phone 1 moves E before A, then trims B from 0–10 s to 2–8 s. Keep these as separate [Undo steps](https://docs.yjs.dev/api/undo-manager) with `stopCapturing()` between commands. Phone 2 names B “Arrival” and inserts F after C. The Mac corrects C's caption.
3. Exchange [updates](https://docs.yjs.dev/api/document-updates) in different orders with duplicates. Deliver Phone 1's trim to the Mac before its move. Save the received bytes and restart the Mac before delivering the move. Do not resend the trim in this case.
4. Assert **E A B C F D** on all three, B named “Arrival” at 2–8 s, and C's corrected caption. Undo the trim on Phone 1 and sync again. On all three, only B's range returns to 0–10 s.
5. Add the two-move, same-gap insert, delete versus move and competing trim cases above. Save and reopen each replica in memory using only its YAML and referenced history. Check that the replicas agree on the cut and conflicts and that each retains its pending changes without SQLite.

The [concurrent Undo tests](../src/features/collab/concurrent-undo.test.ts) cover a failure where undoing the winning move hid the beat entirely. See [field ownership](../src/features/collab/README.md#proposed-field-ownership) and the [earlier design review](https://github.com/mieweb/pulse/issues/177#issuecomment-5369362708) for migration scope.

## From proof to release

The [runtime checks](../scripts/collab-runtime/README.md) exercise the phone's JavaScript engine (Hermes) and JavaScriptCore. The [Mac companion test](../scripts/nearby-mac/check.mjs) runs three local processes using Node and the native transport. An unchecked item below may have partial coverage. It stays open until the whole scenario is verified.

### 1. Save and recover on one device

- [ ] **Prove the catalog is disposable.** In an isolated fixture, create personal and shared documents, edit offline, then remove only the new catalog. Restart without a network. Open both documents directly, edit, play and export with local media. Rebuild the catalog and compare beat IDs, file listings and links with the documents and folders. Repair stale entries from their sources. Reconnect and retry pending changes, verifying each takes effect once.
- [ ] **Test library discovery.** Use two projects sharing one file, a beat awaiting download and an unreferenced recording. While Pulse is closed, add same-named files in different subfolders, rename one and remove another. Verify a refresh matches a clean rebuild. Interrupt a scan and disconnect a folder. Confirm that no timeline changes, uploads or file deletions result from scanning.
- [ ] Save received bytes in the document before acknowledging them. Kill the app at each save boundary, including before the catalog refresh. Recover every saved edit and unresolved choice offline. Test a full disk, mismatched history and compaction with missing predecessors, a long-offline peer and pending deletions.
- [ ] Migrate [existing drafts](../src/db/drafts.ts) one at a time. Prevent concurrent legacy writes during conversion. Reopen the staged document and verify IDs, edits, Undo, Redo and retained media. Switch ownership in one atomic step. From then on only the document accepts edits. Interrupt conversion on both sides of that step and retry without duplicates or reverting to old rows. Keep legacy data for recovery. Today's `pulse.db` contains user work and must never be treated as a disposable catalog.
- [ ] Keep [v1 and v2 imports and legacy backups](persistence.md#pulse-files) readable. For new backups, restore the documents themselves. Repeat the offline [recovery](persistence.md#launch-and-recovery) test with unsent changes. Block media cleanup until all references are known. Keep private jobs, host context, credentials and settings separate. Restore without inheriting access or impersonating a replica. Refuse unsafe writes to newer formats. Verify that unrelated tables cannot block export and unknown project fields cannot disappear silently.

### 2. Join and reconnect

- [ ] Follow [#434](https://github.com/mieweb/pulse/issues/434) for **… → Collaborate**. Exchange an expiring link or QR invitation for renewable project access over TLS. Distinguish participants from their devices. Test leaving and revocation. Playback links remain read-only. Deny unauthorized room and media access, including on an existing connection. Offer a private recovery copy for unsent work after access ends.
- [ ] Verify [owner and linked Mac hosting](../src/features/collab/README.md#nearby-connections) on physical devices. Test dropped acknowledgments, host restart, iOS suspension, permission expiry and reconnect. Clear pending changes only after durable confirmation. The [yorm persistence experiment](../scripts/collab-runtime/README.md#reproduce-the-yorm-010-persistence-gap) explains why the prototype uses local document commits for receipts.

### 3. Transfer media and prove portability

- [ ] Assign asset IDs during offline capture. Reuse [resumable uploads](../src/features/upload/core/upload-manager.ts), verify downloads and deduplicate immutable originals. Represent a remote asset by ID until its file arrives. Test thumbnail-first loading, retries and full disks. A metadata edit transfers no video. Respect [media holds](../src/core/media-holds.ts) through Undo, deletion and export.
- [ ] Pin the revision during export. Identify missing assets or unresolved cuts and offer recovery before producing a final movie or complete copy. Reopen the YAML and media on a clean machine without the original database. Compare IDs after remapping, order, timing, captions, narration and rendered output. Exercise legacy imports, backups and PulseKit separately.

### 4. Demonstrate the whole workflow

- [ ] On two iPhones and a Mac, repeat the opening scenario with real media. Include split, crop, speed, stills, stabilization, overlays and anchored voiceovers. Compare preview frames, audio timing and export duration. Test edits during export and verify the next export includes them.
- [ ] Measure cold launch, first editable frame, reconnect and bytes transferred on a small project and a 1 GB fixture. Compare against the same devices on `main`. No startup scan that hashes every video or archive rewrite per edit. The [earlier device report](https://github.com/mieweb/pulse/pull/296#issuecomment-6928664443) attributed the prototype's 651-second upgrade to hashing and copying media. It measured 15 ms to serialize YAML.
- [ ] Record runtime and device coverage, failures, the [phone accessibility and reach review](one-handed-navigation.md), and results of the [repository checks](../AGENTS.md#verification). Before release, document retention and recovery limits for deleted media, old replicas and ended rooms.
