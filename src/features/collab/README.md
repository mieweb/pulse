# Pulse working documents

Follow [Edit a Pulse together](../../../docs/persistence.md#edit-a-pulse-together) for the Android,
iPhone, iPad and Mac workflow. The standalone app creates one YAML document per Pulse.
Yjs starts at first sharing. Each invited device keeps a replica. The [rollout checklist](../../../docs/collaborative-editing-plan.md)
covers the remaining performance, backup and physical-device checks.

## Saving and migrating a draft

[Working documents](working-documents.ts) run after the standalone schema migrations, independently
of Nearby. Existing editor IDs and playback paths remain valid. A UUID without hyphens names
the working folder under `drafts/`. Older opaque IDs get a deterministic folder name. The
[editor link](../../db/editor-link.ts) maps local recording paths and row IDs to their document
identities. A personal link allows offline editing and conveys no room permissions.

1. Stage each legacy draft’s live and dormant media, verify it, recheck the original rows and
   publish the document. Reopen it from disk before committing the link. Keep the original
   rows and files. If publication reports an error after the rename, use the original draft
   ID to verify the cut and Undo checkpoint before adopting the folder. This also works for
   older IDs that cannot be recovered from the folder name. Retry failed conversions on launch.
2. The [transaction adapter](../../db/document-transactions.ts) collects touched drafts using
   temporary SQLite triggers. At the outer commit it reads the provisional cut, stages new media
   and writes the private YAML or shared revision before the SQL projection commits. A failed
   publication rolls back those rows. An interrupted native save may have already renamed
   the new YAML. A rolled-back import sets aside only its own unchanged publications before
   the next scan. Upload settings and generated covers bypass publication.
   Incoming projections use the same transaction boundary with outgoing writes suppressed.
3. On restart, verify the saved document. Rebuild a missing or stale private projection and its
   playback files from the committed folder. A replay checkpoint must match the writer and the
   cut. Joining a room never grants the use of another writer’s Undo stack. When an older
   room enables history, each installation keeps its original random writer ID with its
   device-private membership before publishing a checkpoint. A rebuild can recover that
   writer’s stack after SQLite loss. Caption steps for deleted narration are skipped.
4. Collaborate verifies the original recordings, initializes Yjs and atomically publishes a
   shared revision in the same folder. The owner keeps the original document ID. The device’s
   [secure storage](private-record.ts) holds the grant. After an interruption, the original owner
   can retry enrollment without importing the journal twice. Leaving retains the old membership
   for recovery and starts an independent private document from the current cut and Undo
   checkpoint. If a private edit lands while media copies or the copy fails before publication,
   keep the SQLite draft editable and retry conversion on launch. Never rejoin the old room.

Deleting a private draft stages its folder under `pending-retirements/<id>-<revision>`
until SQLite commits. On restart, a matching draft and personal link put that exact revision
back. A conflicting destination stays untouched. If the link is gone, Pulse keeps the
interrupted deletion under `retired/` outside discovery. Normal committed deletes remove
the staged folder immediately.

See [migration and recovery regressions](working-documents.test.ts). PulseKit and the legacy
`.pulse` transfer and backup formats have separate [storage rules](../../../docs/persistence.md).

## Private YAML

[Private documents](personal-document.ts) use version 2 of the working YAML format. A private
save creates no Y.Doc or binary updates. The file holds the current cut, a checksum, a
`history` array and one current Undo/Redo cursor tied to its cut. Imported history can predate
the journal. An unchanged imported cursor refers to `priorHistory` instead of copying it.
A transaction with several activity rows stores one [inverse change](timeline-change.ts)
on its first row. Walking those changes newest first reconstructs prior private cuts beyond
the local Undo limit. The media inventory includes replaced originals and removed narration.

On launch a verified, ownerless version 1 working draft with editor history is converted once.
Pulse replays the original updates in order to recover changes, keeps the previous manifest
and binary records for recovery, then reopens the new YAML. Existing rooms stay version 1.
Older apps cannot open version 2. Update all devices before collaborating.

## Reading and committing a shared revision

[PulseDocument](document.ts) opens an app-owned working directory directly. The versioned
`pulse.yaml` includes the title, stable beat and asset IDs, order, trims, conflicting proposals,
plain caption text, owner, validated editor metadata and SHA-256 keys for the required Yjs updates
and pending deliveries. `history/<key>` holds the exact update bytes. `media/<assetId>` holds the
originals, named by SHA-256 and extension. Multiple beats can reference one file. Keep the folder
together. YAML alone cannot reconstruct concurrent edits. A transfer archive's supplemental YAML
uses a different format.

1. Open by verifying the supported format, update digests and agreement between YAML and replay.
   A single set of history IDs checks both uniqueness and membership of pending updates.
   On damage, offer a verified `pulse.yaml.previous` read-only. A private recovery draft takes
   the last agreed cut and leaves the original proposals, files and access records untouched.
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
other move to survive Undo and the winning position to return on Redo. Ordinary Undo reverses only the writer’s
own deletion. Explicit Restore reverses the observed deletions of a selected beat. Either
way, a concurrent deletion still hides it. The Mac uses the replica's
in-memory Undo manager. The [mobile editor](../editor/use-editor-history.ts) stores a persistent
replay checkpoint for each writer. [Delete clip](../../../docs/persistence.md#editor-operations-and-undo) records a local
cut even offline. Undo and Redo publish the resulting timeline through the same editor bridge.
A conflicting trim shows the last agreed range and stores both choices.

## Shared history

New shares require the owner's agreement to include saved history and deleted footage.
A document without `activity` predates this choice. The owner can opt in once from
**Share history** under **Sharing**. Choose **Manage access** first if the activity sheet
appears. A linked Mac can relay the owner's update. Update all devices
before sharing history. An older reader cannot reproduce the extended manifest from Yjs.
Existing membership keys and the owner's live draft stay in place. As editors reconnect,
their retained replay steps and deleted recordings can also become available to the room.
For a guest coming from an older room, Pulse checks each retained deletion against the
owner’s archive and later activity by beat ID. It imports the latest outstanding deletion
and recording for a beat missing from those sources, even when that guest recorded and
deleted it offline. The receipt remains available after the guest’s Undo stack rolls over.

- [Portable history](portable-history.ts) checks the owner's SQLite checkpoint, row ownership,
  recording paths and nested settings. It exports retained Undo and Redo entries and a comparison
  snapshot with document IDs and hashed media references. Credentials, callbacks, private paths
  and generated thumbnails are excluded. A stale or unreadable checkpoint blocks enrollment.
- The working `pulse.yaml` contains the readable `priorHistory`, `activity`, `undoByWriter`
  and `undoAt` fields alongside the cut. At first sharing the private journal becomes an
  immutable prefix of activity, ordered before edits made during the initial download.
  [Yjs](replica.ts) reuses unchanged Undo steps across checkpoints. Blocks are at most 64 KiB
  and new data travels in batches of up to 512 KiB after the welcome seed. Readers also accept
  earlier fixed-size blocks and show a waiting state while earlier history downloads.
  A joining editor can still use the current cut and shared edits. Imported deletions
  wait until the private journal arrives so a superseded recording cannot be restored.
  [Shared history](shared-history.ts) also accepts the older hashed JSON archive format.
  Only the original media travels as separate files for new documents.
- [Activity](shared-activity.ts) records changes in Yjs alongside their document updates.
  Each writer has its own replay stacks. The shared list survives Undo, Redo and compaction.
  A transaction can contain several changes. Standalone deletion receipts retain the removed
  beat and its neighbors even if the recording was added and removed between saves. The editor
  link tracks receipts that predate enrollment so they are not sent a second time.
- Restore resolves the selected deletion again against the current room, checks the recordings
  and commits one change. An existing hidden beat retains concurrent edits. An archived beat
  that never appeared in the shared timeline is inserted with its recorded settings. Only the
  requesting device gets the new Undo step. Before publishing, the editor checks the
  projected caption checkpoint and the reciprocal Redo against local retention limits.
  The preview uses the same placement and hidden edits as the final cut.
  Both private and shared saves publish that
  checkpoint with the restored beat. A shared Restore receipt identifies the initiating
  writer and the revision they saw, so interrupted projection can still rebase the step
  over newer edits. Restoring a beat can renumber the pieces of a separate split. The
  editor checks their relative order to preserve that split in Undo. Replaying another
  participant’s entire stack would overwrite later edits, so shared steps are for inspection and selective
  recovery. The Mac host relays history but its own editor has no Shared tab.

The [local retention policy](../../../docs/persistence.md#undo-retention) bounds the original
stacks. On an older document, the owner also checks for explicit Yjs deletions absent from
those stacks. If the hidden beat is readable and its recordings are available, the document
includes a recovery entry with the nearest surviving neighbors. Placement order does not
establish when the deletion happened. Existing updates cannot identify every earlier editor
action. Archived media consumes additional storage. The existing
transfer size checks still apply to individual updates, including a deletion's beat metadata.

## The ordinary editor

[Sharing](sharing.ts) starts once after the standalone database migrations. [RoomFamily](room-family.ts)
restores each membership and maintains a room per project. Choosing a project only selects whose
permissions to manage. Leaving the sheet, changing projects and relaunching require no new invitation.
The owner's draft keeps its ID. Each enrolled guest gets one local draft after all required media
arrives. Older independent projects stay separate from similarly named private drafts.

While the first recordings download, [Home](../drafts/drafts-screen.tsx) lists the saved
membership until its linked draft appears in the live query. The [download card](project-download.tsx)
opens Sharing and has no edit, delete or export actions. It creates no temporary draft.
The room counts distinct originals, including shared files only once. The progress bar uses the
saved offset and size of the current file. A reconnect asks the peer for that size again.
Progress notifications keep the same revision so the editor does not reapply the timeline.

- [The bridge](draft-bridge.ts) maps the editor's allowlisted fields to stable document IDs.
  Upload and callback details, derived files and jobs stay local. Originals include hidden
  footage. Incompatible legacy caption edits can block sharing.
- [Editor sync](editor-sync.ts) publishes each editor transaction independently of the network timer. It stages new media only,
  then submits a single [field delta](editor-delta.ts) against the updates the person saw.
  A submission ID makes retries safe after an interrupted local checkpoint. Newer peer edits
  merge with those changes. The bridge compares the submitted cut with the merged result.
  For example, Undo can restore a clip locally while another writer's deletion still hides it.
  Until the editor reflects the merged cut, the local checkpoint records a pending projection
  and fingerprints of stale beats. This lets a later Redo see the committed Undo and keeps
  unrelated edits from resubmitting stale rows. Applying the merged rows clears the marker
  in the same transaction. A missing recording delays publication into the open timeline.
  Let the editor finish syncing before downgrading the app. Older builds reject a local
  checkpoint with a pending projection or shared history receipt tracking.
- Before replacing rows, recheck the membership, observed revision, local rows and active writes.
  Apply the validated revision and its [local checkpoint](../../db/editor-link.ts) in one SQLite
  transaction. Save the active draft ID separately in that same write so a damaged checkpoint
  still protects its draft without blocking unrelated projects. A legacy checkpoint can only
  identify its draft if the ID is still readable. Restore discards both records.
- [Rebase private Undo and Redo](../editor/projection-history.ts) on the incoming order and
  changed fields. Undoing a speed change keeps a peer’s mute. Trims move as a pair. Crop,
  rotation and flip travel together because a crop uses the oriented frame. Older edits
  replay as recorded. Update all writers to keep new geometry changes together.
  Replacing the source retires its old transforms. A standalone deletion is checked against
  its own beat instead of cutting off older steps when another beat changes. Compound cuts
  still stop replay when their affected rows, project structure or narration would conflict.
  Undoing a move keeps a collaborator’s independent reorder. When undoing an added recording,
  keep its current title and position for Redo, even when another editor changed them.
  Live queries refresh the mounted editor. A later notification with the same fingerprint is a no-op.
- The working document uses immutable media. The editor retains its conventional playback paths.
  These copies cost disk space. Startup currently opens every enrolled history. Large-library
  startup, media storage and long-session performance still need measurement.

## Checking storage growth

Run `PULSE_INTEGRATION=1 npx jest --runInBand history-size` with Node 24. The
[storage regression](history-size.test.ts) records ten beats and saves 140 separate speed edits.
It checks the private folder, first sharing, guest reconstruction in reverse delivery order
and a second Pulse shared from its first beat. It measures file contents separately from
recordings, filesystem allocation and the previous recovery YAML. The current Undo window
holds 100 steps. The journal retains all 150 changes. Existing shared updates are kept intact,
so the smaller checkpoint format reduces future growth without rewriting peer history.

On the Node 24 fixture the private YAML measured 332 KB and required no Yjs files.
Sharing that cut produced 322 KB of Yjs data. When the owner shared after the first beat
and kept editing, the same workload generated 1.56 MB of Yjs data, down from 15.96 MB.
These are synthetic workloads. Recording size, transcript length and the mix of edits vary.

An iPhone 17 simulator running iOS 27.3 upgraded a legacy draft with a deletion and a later
speed edit. Restore, Undo, Redo and relaunch used only the private YAML and recordings.
The first share retained the Pulse ID and the previous private YAML. Reopening the shared
Pulse preserved the five history entries. A separate reader verified the actual Yjs records.
Physical device performance and a live two-phone upgrade remain unverified.

## Live editor presence

[RoomPresence](room-presence.ts) tracks foreground editors separately from connected devices.
The owner and linked hosts can relay direct samples one hop while their own editor is closed.
The authenticated link supplies the direct sender's membership. Only a host or owner can
forward identities. A project-specific alias and a sequence number merge duplicate routes.
Both ends opt in through TLS application protocol negotiation (`pulse-media-presence/1`).
Rebuild the native iOS, Android and Mac apps to enable it. A legacy route still carries
edits and media. Invitations never carry presence.

Movement samples coalesce over 200 ms. Holding a scrubber or trim handle still sends the
latest frame when the interval ends. Activity changes and departures are sent immediately.
The five-second room tick refreshes stationary editors and removes routes silent for at least
15 seconds. An editor's departure clears older samples on all routes and suppresses delayed
copies. A relay that loses a connection withdraws only its own route. A room keeps up to 20 recent
arrival, departure and editing-start events in memory for five minutes. The list describes
observed activity and can include reconnects. There are no edit receipts, playback trails,
Yjs updates, SQLite writes or changes to Undo for presence.

The [editor adapter](editor-presence.ts) maps local clip IDs and file paths to the shared
beat and recording IDs. Only those shared IDs, source time and the activity travel as focus.
An uncommitted beat or a project-level edit can report just the activity. Both the
[mobile timeline](../editor/presence.ts) and the [Mac preview](../../../scripts/nearby-mac/Window.swift)
resolve the source frame against their own order, trims and speed. A tap rechecks the peer
and recording before seeking. Missing, replaced or trimmed-away frames have no jump target.
Opening Sharing in the editor keeps the person visible without broadcasting a frame.
See the [simulator and Mac checks](../../../docs/one-handed-navigation.md#live-editor-presence).

## Nearby connections

The owner's phone or tablet admits each new device. The [room](room.ts) advertises opaque channel IDs
over DNS-SD (`_pulse-edit._tcp`). The [Apple transport](../../../modules/pulse-nearby/ios/NearbyTransport.swift)
and [Android transport](../../../modules/pulse-nearby/android/src/main/java/expo/modules/pulsenearby/NearbyTransport.kt)
use the same TLS 1.2 profile with a 256-bit pre-shared secret and AES-128-GCM. Android uses the
Bouncy Castle lightweight TLS API and Android network service discovery. The code grants access
to whoever redeems it first. Share it privately. Display names are chosen by participants, without
account verification. The owner identity in the document is fixed. Permissions are per device.

- **[My Devices](../../../docs/persistence.md#link-your-own-devices)** uses a distinct
  local-network offer (TXT version 2, separate key derivation context and invitation format).
  Project offers keep version 1. Only project offers use the unversioned Wi-Fi Aware directory.
  After both users confirm the six digits, [device links](device-links.ts) exchange installation
  IDs over a dedicated authenticated Nearby channel. Both apps must support the `device/2`
  handshake. Each side stages the peer ID, display name, listener role and pair credentials in
  a separate [device-private record](private-record.ts). After exchanging `ready`, each side
  saves the key durably before sending `committed`. Only the peer’s `committed` receipt lets
  Pulse show the link and report success.
  On restart, an unfinished link repeats the handshake with the same peer. The original offer
  deadline applies until the local commit. A committed key survives a lost receipt because the
  peer may have completed the link. A fresh pairing can replace an unfinished attempt after
  both devices accept the retry. Completed links check the peer ID again on every reconnect.
  Once that ID matches, unlinking notifies the peer even while the apps are exchanging
  receipts. Before verification or while offline, unlinking removes only the local link.
  A brief interruption such as Control Center keeps the handshake running. Backgrounding
  cancels a pending attempt. If private storage is locked during cancellation, Pulse drops
  the staged key from memory and retries its removal before reconnecting. Until a write
  succeeds, a process restart can still recover the stage within the original offer deadline.
  [Channel ownership](nearby-scope.ts) keeps device channels separate from project channels.
- **Device introductions.** New personal links enable browsing in both directions. A preexisting
  link retains its prior permission. **Connect my devices** opts older links into introductions
  and preserves explicit stops. Once both endpoints participate, the introducing device sends
  each one the other’s installation ID, name and public key over the authenticated link.
  Every trusted device can introduce another device. This trust extends to new personal devices,
  never to an editor invited to just one project.
  [iOS](../../../modules/pulse-nearby/ios/NearbyOffers.swift) and
  [Android](../../../modules/pulse-nearby/android/src/main/java/expo/modules/pulsenearby/OfferWire.kt)
  use X25519 and HKDF-SHA256 bound to both installation IDs and public keys. Each endpoint derives
  a separate channel ID and TLS secret for that pair. The introducer receives neither secret.
  The private key and verified contacts stay in device-private storage. The lower installation ID
  listens. Both endpoints must complete the normal authenticated identity and receipt exchange
  before the new link can browse. Missing introductions retry on reconnect. Uncommitted referrals
  expire after a day or when their sponsor loses access. After a durable receipt, the link recovers
  independently. Unlinking blocks introductions for that peer ID until a new in-person pairing.
  Removing one pair leaves other pairs and existing project memberships intact.
- **[Browse devices](linked-library.ts)** checks the directional grant for each list, cover
  and pull request. Update all participants before browsing. Older callers can still request a
  title-only list, but old servers do not understand card requests. Only explicit pairing
  advertises the chosen name. Library data stays out of public discovery, logs, navigation
  parameters and the clipboard.
  [The catalog](owned-pulses.ts) returns the document ID, title, date, clip count, effective
  duration and cover availability of eligible local drafts. The [shared Home list](../drafts/draft-list.tsx)
  asks for visible covers individually. Only bounded, current JPEGs from that draft’s own
  segments directory can be sent. The screen uses the video icon if a cover is missing and
  does not cache remote images on disk. Disconnects and permission changes clear the list
  and cancel pending cover requests.
- **[Pulling a draft](sharing.ts)** rechecks ownership and access before enrolling a private
  document and issuing an editor-only invitation over the device channel. The owner keeps their
  current room selected. A pending handoff lasts at most one minute. Cancellation, unlink,
  disconnect and loss of permission retire unclaimed invitations. [Room](room.ts) checks
  permission again before admission. The receiver verifies the selected project ID, editor
  role and linked owner ID before saving access. History and recordings use ordinary project
  connections. Once the owner saves membership, closing the screen or disabling browsing does
  not remove it, even if a receipt is lost. Revoke existing editors in Sharing.
- **Nearby project offers** are optional on iOS and Android. The [offer screen](sharing-nearby.tsx) and
  [session](use-nearby-offer.ts) use a separate [Bonjour service](../../../modules/pulse-nearby/ios/NearbyOffers.swift)
  (`_pulse-offer._tcp`). It announces a random ID, version and the owner's chosen public label.
  [Sharing](sharing-access.tsx) starts the two-minute announcement only when the hosting owner
  taps **Offer nearby**. The owner can edit the public name before tapping. Stopping the offer
  returns to the same screen and preserves the private link and its original expiry.
  Browsing runs only in the invitation chooser without a link. Either session ends on dismissal,
  backgrounding or after two minutes. The owner stops advertising while reviewing one request.
- **Compare codes in person.** The guest commits to an ephemeral public key before receiving the
  owner's key. Both devices derive separate encryption and six-digit comparison values from X25519
  using HKDF-SHA256 with both public keys, offer ID and label. AES-GCM protects the guest name,
  reply and receipt. Names alone cannot establish identity. Only an explicit match issues a fresh
  editor invitation for the selected project. The guest redeems it through the ordinary room
  connection. A failed delivery retires the unclaimed invitation. Closing discovery leaves
  established memberships and private links alone. Link a Mac privately.
- **Private links and nearby offers** both identify the project over the authenticated channel
  before the guest requests membership. A saved membership leaves the invitation unclaimed.
  A nearby offer requires an editor role. A private link can grant editor or host access.
  The welcome must match the identified project and role. An owner refuses a direct claim
  from an older guest that skips identification. Update both apps before enrolling.
- The remembered collaborator name is a device preference. On phones and tablets it lives in `local_settings`,
  outside library backup and restore. The Mac uses UserDefaults after a successful join. Changing it
  has no effect on previous memberships or document authorship.
- A [pairing code](access.ts) is a ten-minute, single-use bearer credential. The owner creates a
  separate key for each admitted device and a separate key for each linked Mac and editor pair.
  Only the owner can issue invitations or revoke access. A Mac cannot admit new editors. Renewal
  of alternate connections requires contact with the owner. Alternate host routes last up to 24 hours and
  refresh every six hours while connected. Direct membership persists until revoked or left.
  Save access changes before notifying peers or closing links. If storage rejects a revocation
  or departure, the existing membership stays connected and the user can retry.
  If the first permission save fails after the device saves the project, use a fresh invitation.
  All platforms can reopen the verified initial revision only when it matches the new invitation's
  seed, project and owner exactly and the device has no membership. If the first publication
  failed before either manifest existed, retry only with a complete, matching staged seed.
  Edited projects, incomplete files and recovery copies stay untouched.
- [SecureStore](local-access.ts) keeps credentials in the iOS Keychain or encrypted with the
  Android Keystore. The Mac stores them in private files under
  `~/Library/Application Support/Pulse Nearby/Access`, alongside the separate `drafts` folder.
  Neither credentials nor routing information enter YAML or the catalog. Retain the owner's
  installation. There is no ownership recovery, transfer or automatic re-enrollment after leaving.
  An offline device may learn only that its old connection no longer works.
- On connection, devices exchange committed record IDs. Check each incoming digest and publish
  the batch at the last missing record, 1,024 records or 1 MiB of decoded updates, whichever
  comes first. The last record can carry the batch over the byte threshold. Verify the previous
  history once per publication. Send individual receipts only after the commit succeeds.
  On disconnect, request uncommitted updates again. A peer's next inventory also proves receipt
  if the connection dropped. Pending IDs track the first durable peer receipt.
  Other peers independently request any records they lack. For long histories, each peer fetches
  missing records from one [inventory page](inventory.ts) before requesting the next. A page
  offset controls the transfer only. It cannot clear pending edits. New records append to the
  same stream until disconnection. Reconnecting starts at the first page. Both devices need
  a build that supports paging once either history exceeds 24,000 records.
  Keep downloads and saved edits when a device leaves. Access control cannot withdraw copies
  already made by another editor.
- [Protocol](protocol.ts) limits include 2 MiB control frames, 24,000 history IDs per page and
  1,400,000 bytes of initial edit data per invitation. A single update can contain at most
  1,425,000 bytes before base64 encoding. Check this before publishing even when offline.
  An oversized editor change stays in the local draft. Undo it or reduce it to resume sync.
  These limits apply to edit history. Original recordings transfer separately.

### Connection priority

The same order applies to nearby offers, private invitation redemption, reconnects, edits
and original recordings. The connecting device picks a route. A working session stays on
its current route until disconnection. Discovery starts from the first choice on reconnect.
Keep Wi-Fi enabled. There is no cellular relay or Bluetooth file transfer.

1. **Existing local network.** Start with DNS-SD on the local network. Android checks for
   a direct Wi-Fi or Ethernet route and binds the socket to that network. This route works
   between platforms, including iOS and Android.
2. **Apple peer-to-peer Wi-Fi.** On Apple platforms, [the route selector](../../../modules/pulse-nearby/ios/NearbyRoutes.swift)
   gives LAN discovery 1.5 seconds alone, then enables Apple's peer-to-peer interfaces.
   It keeps watching for LAN services and tries a matching LAN result first. One passive
   Bonjour registration serves both paths. macOS stops at this tier.
3. **Wi-Fi Aware.** [Setup](wifi-aware.tsx) appears on capable phones and tablets. It
   requires an explicit tap for pairing or permissions. It does not grant project access.
   - On iOS and iPadOS 26 or later, [DeviceDiscoveryUI](https://developer.apple.com/documentation/devicediscoveryui)
     pairs the devices. After four seconds, [Pulse](../../../modules/pulse-nearby/ios/NearbyAwareDevice.swift)
     can search devices already paired with this app. Apple permits one publication per
     service. A [directory](../../../modules/pulse-nearby/ios/NearbyAware.swift) on the paired
     path carries opaque channel IDs and public offer labels. Selecting an ID connects
     the encrypted byte stream to the existing per-channel protocol over a bounded,
     loopback-only bridge. Pulse stores no system pairing IDs.
   - On compatible Android devices running Android 10 or later, [discovery](../../../modules/pulse-nearby/android/src/main/java/expo/modules/pulsenearby/NearbyDiscovery.kt)
     allows two seconds for LAN, or falls back immediately if no LAN is available.
     The [Android adapter](../../../modules/pulse-nearby/android/src/main/java/expo/modules/pulsenearby/NearbyAware.kt)
     uses a shared publisher and subscriber, an ephemeral encrypted data path and an
     OS-provided link-local IPv6 address. [Android permissions](https://developer.android.com/develop/connectivity/wifi/wifi-aware)
     require Nearby devices on Android 13 or later and precise location on earlier releases.
     Pulse does not derive location. Declining leaves LAN available.
   - The two Wi-Fi Aware setups use different pairing and discovery protocols. For an
     Android device and an Apple device, use a shared LAN. Hardware support for Wi-Fi
     Aware alone does not provide mixed-platform pairing in Pulse.

### Recording transfers

On a membership connection, updated peers offer `pulse-media-presence/1` first and
`pulse-media/1` second through TLS ALPN. Both support binary recording transfers.
Invitations and edits keep their existing JSON format and authentication. Rebuild both native apps to enable streaming. If either
peer lacks support, the link uses the original Base64 request and reply for each chunk.
An existing membership needs no new invitation.

1. [Room](room.ts) requests the size of one missing original with `streamInfo`. The peer
   answers with `streamSize` or `absent`. [Originals](originals.ts) checks free space and
   reuses the same `.part` file across reconnects and both protocol versions. A complete
   partial goes straight to verification, even after an interrupted final write.
2. The receiver registers the partial with the native transport, then sends one `streamRead`
   with the asset ID, a random transfer ID and the saved byte offset. Each side resolves
   its own private file path. The sender rechecks membership and the current revision's
   asset list before streaming. An edit can arrive before its recording.
3. [Swift](../../../modules/pulse-nearby/ios/NearbyTransport.swift) and
   [Kotlin](../../../modules/pulse-nearby/android/src/main/java/expo/modules/pulsenearby/NearbyTransport.kt)
   stream directly between files and the encrypted socket. The high bit of the big-endian
   32-bit length marks a binary frame. Its body contains the 16-byte transfer ID, a big-endian
   64-bit absolute offset and 128 KiB of data or the remaining tail. The receiver checks the
   ID, position and length before appending, and waits for the write before reading again.
   Control messages have priority over new media writes. Swift queues up to eight media frames.
   Kotlin writes one and prefetches one. The transport reports progress at most four times
   a second per stream and signals completion. Recording bytes stay off the app bridge.
4. The receiver checks the full SHA-256, moves the verified file into place and commits
   it before announcing availability. A bad digest discards the partial. Disconnect,
   revocation, expiry or removal of the asset stops the stream. After 60 seconds without
   network progress the room retires the link and can resume from another authorized peer.
   Local verification is exempt from this timer.

## Build and verify

Use Node 24.3 or later in the Node 24 series and the root lockfile. Rebuild the native app after
adding PulseNearby. For Android, use the project's JDK 17 and Android SDK setup.

```sh
npm ci
npx expo prebuild --platform android --no-install
(cd android && ./gradlew :pulse-nearby:testDebugUnitTest :pulse-nearby:testReleaseUnitTest :pulse-nearby:compileReleaseKotlin :pulse-nearby:assembleDebugAndroidTest)
```

The Android tests replace DNS-SD with a loopback directory. They exercise actual TCP, TLS-PSK,
invitation approval and dismissal, framing limits, disconnection and reconnect. Test discovery,
file hashing and SecureStore on a device. Use a shared Wi-Fi network that allows multicast and
traffic between clients. Offer and join in each direction, transfer a recording, relaunch each app
and verify that offline edits sync. Repeat with a private link and verify revocation.

The Android instrumented test checks app-private file access, an unaligned resume and
symlink rejection. With a verified disposable emulator serial in `ANDROID_SERIAL`, run

```sh
adb -s "$ANDROID_SERIAL" install -r modules/pulse-nearby/android/build/outputs/apk/androidTest/debug/pulse-nearby-debug-androidTest.apk
adb -s "$ANDROID_SERIAL" shell am instrument -w -r -e class expo.modules.pulsenearby.NearbyMediaFileTest expo.modules.pulsenearby.test/androidx.test.runner.AndroidJUnitRunner
```

For Apple builds use Xcode on macOS. Regenerate the native project and rebuild the app.
The signing profile must include the [Wi-Fi Aware entitlement](https://developer.apple.com/documentation/wifiaware/adopting-wi-fi-aware)
with Publish and Subscribe. The Expo configuration declares both roles for
`_pulse-nearby._tcp` in `WiFiAwareServices`. The simulator requires ad hoc
signing for Keychain access. Its listener accepts connections only through the local Mac's
loopback interface. Device builds restrict incoming connections to the local link.

```sh
npm ci
npx expo prebuild --platform ios
npm run ios
node scripts/nearby-mac/build.mjs
open "tmp/Pulse Nearby.app"
```

The [Mac builder](../../../scripts/nearby-mac/build.mjs) targets macOS 14 or later on the build
machine's architecture. It bundles Node, a SwiftUI window and local transport and commit helpers.
Use the official Node distribution with its LICENSE file. The app is ad hoc signed for development.
The process runs with the app. It requires no daemon, remote server or PulseVault deployment.
The Mac measures imported movies by the video track so a longer audio track cannot extend a
beat beyond its last frame. The service checks the initiating project for every edit, hosting
change and leave request. It checks movie imports both before copying and before inserting the
movie. Save also checks the document revision and identifies the request. The edit sheet keeps
the input until that request commits. If another edit wins the
race, review the latest version and retry.

The Mac preview includes only the trimmed interval. Mute removes the audio track, and speed
changes apply to picture and sound together. Use iPhone or iPad to preview crops, rotations,
flips, stabilization, stills, held frames, callouts, burned captions and narration mixes.
The Mac explains which effect prevents preview and keeps editing available.

```sh
npm test -- --runInBand src/features/collab src/features/library-catalog src/core/commit-pulse-revision.test.ts src/utils/file-store.test.ts
modules/pulse-revision/tests/check.sh
node scripts/collab-runtime/run.mjs
python3 modules/pulse-nearby/tests/smoke.py
swiftc modules/pulse-nearby/ios/NearbyRoutes.swift modules/pulse-nearby/tests/RouteCheck.swift -o "$TMPDIR/pulse-route-check"
"$TMPDIR/pulse-route-check"
swiftc modules/pulse-nearby/ios/{NearbyRoutes,NearbyAware,NearbyMedia,NearbyTransport}.swift modules/pulse-nearby/tests/AwareCheck.swift -o "$TMPDIR/pulse-aware-check"
"$TMPDIR/pulse-aware-check"
swiftc modules/pulse-nearby/ios/{NearbyRoutes,NearbyOffers}.swift modules/pulse-nearby/tests/OfferCheck.swift -o "$TMPDIR/pulse-offer-check"
"$TMPDIR/pulse-offer-check"
node scripts/nearby-mac/check.mjs
node scripts/nearby-mac/benchmark.mjs --mib=1024
```

The [route check](../../../modules/pulse-nearby/tests/RouteCheck.swift) checks route order,
fallback and cancellation. The [Aware check](../../../modules/pulse-nearby/tests/AwareCheck.swift)
substitutes a local Bonjour service for the paired radio. It checks the directory, separation
of offers from membership channels and simultaneous transfers over real TLS. Neither
check exercises radio hardware. On physical devices, repeat joining and reconnecting with
a shared LAN, then without one. Check permission denial and revoked pairing, interrupt a
large transfer and confirm the verified original resumes. Verify Apple peer-to-peer and
Wi-Fi Aware separately by observing the selected path on the devices.

The [offer test](../../../modules/pulse-nearby/tests/OfferCheck.swift) checks real discovery,
matching codes, decline, cancellation and delivery on macOS. It runs project and personal offers
together and rejects credentials for the wrong purpose. The [device tests](device-links.test.ts)
cover persistence, reconnects, duplicate identities, failed writes, cancellation and channel
isolation. See the [simulator checks](../../../docs/one-handed-navigation.md#my-devices).
The [transport test](../../../modules/pulse-nearby/tests/smoke.py) covers incorrect keys, framing,
mixed versions, interrupted and bidirectional streams, restart and sending a final notice
immediately before closing 12 connections. A stopped link
detaches callbacks immediately and allows up to two seconds for queued writes to finish.
The [three-process test](../../../scripts/nearby-mac/check.mjs) uses isolated folders
and real Bonjour and TLS. It checks media bytes, a Mac taking over after the owner disconnects,
offline restart, convergence and revocation. It also checks the picture duration of a movie with
longer audio, a failed save and retry, stale save replies, remote mute and speed changes,
and the edited composition's track durations. Fixture commands are excluded from production builds.
The [runtime instructions](../../../scripts/collab-runtime/README.md) also include an isolated
reproduction of the yorm 0.1.0 persistence failure. This transport uses the local writer for receipts.

### Shared Pulses in Pulse Desktop

For the unified macOS 14+ test app, use a matching
[Pulse Desktop](https://github.com/mieweb/pulse-desktop) checkout alongside this one. Install
dependencies in both with Node 24 and `npm ci`. From the desktop checkout, run
`npm run build:mac -- ../pulse` and `node scripts/check-mac.mjs ../pulse`, substituting the
path to this checkout. The desktop packager calls the [Mac builder](../../../scripts/nearby-mac/build.mjs)
with `--desktop` and a staged app bundle. It signs the SwiftUI editor (`PulseShared.dylib`),
the service helpers and the app under the existing Pulse Desktop identity.

Quit Pulse Nearby first. **Shared Pulses** opens one editor window in Pulse Desktop, using the
existing projects and access records in `~/Library/Application Support/Pulse Nearby`. Both new
builds use an exclusive `.writer.lock` in that library. The service acquires the lock before
opening projects and shares it with the revision writer and media transport. If the window
process or service crashes, the library stays busy until the last writer exits. Reopen the
app after shutdown completes. Pulse Desktop also checks for older running copies of Pulse
Nearby. Closing the editor leaves hosting active until Pulse Desktop quits.

Choose **Join a Pulse** for an editor or host invitation. Recorder projects remain separate.
The people button beside a recording lets you select a shared project and confirm **Add Recording**.
The app checks the original file and selected project again before copying the video. Other
editors can receive the full recording. The recorder original stays in place. A recording
remote pairing grants no project access.

**[My Devices](../../../docs/persistence.md#record-a-linked-mac-display)** shares that service and
writer lock. The Mac keeps its installation ID, personal links and per-peer recording settings in
the private `Devices.json` file alongside the library. Pulse Desktop starts the service at launch
when that file exists. Closing a window cancels an outstanding offer and leaves confirmed links
available. Project invitations never enter the personal device handshake.

After a committed device reconnects, [MacDisplayHost](mac-display.ts) announces availability
over `library/1/display/1/`. [LinkedCapture](linked-capture.ts) waits for the user to open
the remote, then requests access for the selected link. The native pipe carries that request
to the recorder and returns a fresh pinned endpoint only to the requesting device. Pause,
disconnect and unlink withdraw access. A late reply cannot reopen a withdrawn session.
Run `node scripts/nearby-mac/device-check.mjs` on a Mac with local network access to exercise
the six-digit handshake, trusted introductions, pause, restart, transport failure and unlink.

## Evidence and remaining work

The [Mac benchmark](../../../scripts/nearby-mac/benchmark.mjs) transfers a random fixture
between two fresh local libraries and checks the resulting size and SHA-256. It times the
first media request through verified publication separately from joining. On an M4 Pro
with macOS 27.2.1 and Node 24.18.0, a 1 GiB run took 21.481 s with legacy transfers and
1.264 s with native streaming (17.0× throughput). Join through ready took 23.612 s and
3.722 s respectively. A separate Node TLS file copy including a hash took 1.274 s.
These are single-machine loopback results. They do not measure Wi-Fi or phone performance.

In a temporary loopback test, the Swift transport on macOS and on iOS 17.5 and 27.3
simulators exchanged files with the Android Kotlin transport on the JVM. Both server roles
passed, including a resume at byte 127 and mixed-version fallback. The Android 16 emulator
passed the private file test. Physical iOS and Android discovery, sustained throughput,
edit latency during transfer and recovery after suspension still need testing together.

The [catch-up regression](room.test.ts) delivers 1,026 small edits to a replica with one seed.
It observes two publications and 2,052 file reads, including checks of every staged update and
of the previous history before each commit. This measures file operations in a fixture. Large
projects and slow storage still need timing on a phone.

On an iOS 27.3 iPhone 17 simulator, a shared three-clip timeline with no peer connected kept
a speed change on the first clip through Delete, Undo and Redo of the second. Undo after
relaunch restored the same document beats, editor rows and source file hashes.

An iOS 27.3 iPhone 17 simulator joined a temporary Mac peer through an invitation. Mac edits
renamed a beat, shortened the cut from ten to six seconds and added a second beat, all while the
regular editor stayed open. The Mac received the simulator's project rename. After an iOS relaunch
without pairing, further changes arrived. A reorder retained the exact paused frame and the
compact camera returned to that position. With the Mac disconnected, the normal export wrote
a two-clip MP4 with a measured duration of 14.000 seconds. [Screenshots and limits](../../../docs/one-handed-navigation.md#nearby-editing)
include the owner sharing and ending access on the same local draft.

In the earlier separate editor, two iOS 27.3 simulators (17 Pro and 16e) and the Mac service connected with a two-beat synthetic
recording. With the owner in the background, the editor renamed a beat and the Mac trimmed it.
After the Mac stopped hosting, a local caption survived an editor restart. Reconnecting the owner
produced identical beats and revision digests, four verified records and one identical original on
each replica, with no pending IDs. After revocation the editor made a private draft. A selection
export with unrelated `endpoint_grants` and `endpoints` tables had both beats, the caption, one
unchanged recording and no grants. See the [phone flow evidence](../../../docs/one-handed-navigation.md#nearby-editing).

A separate SwiftUI harness drove the Mac service through Undo, Redo, adding a movie, saving and
relaunching, and rendered the library offscreen. On macOS 27.2.1, the project view for a beat with
a callout [previously offered the source player](../../../docs/images/nearby/timeline/mac-before.png).
It [now explains the preview limitation](../../../docs/images/nearby/timeline/mac-after.png).
These offscreen SwiftUI renders use a test snapshot. The video layer is absent from the capture.
A separate H.264 test trimmed the first 0.4 seconds and played the clip at twice its original
speed. The preview frame at 0.2 seconds matched the source at 0.8 seconds. Track inspection
verified mute and audio timing. Audible playback, visible Mac interaction, physical device
networking, background suspension on hardware and battery impact remain unverified.

On the iPhone 17 Pro simulator with iOS 27.3 a temporary entry point ran the actual native writer
against a synthetic recording. It saved a Unicode title and trim, refused a stale edit, then
reopened after process termination with identical YAML state and two pending IDs. Rebuilding after
removing only the cache produced identical rows for three projects, four beats and ten files.
All ten files had the same SHA-256 digests before and after. The host interruption tests and this
simulator run leave phone power loss and native Android runtime behavior unverified.

The [host engine tests](../../../scripts/collab-runtime/suite.mjs) cover Hermes and JavaScriptCore,
including a project transferred between engines. Full editor and rendered movie parity on multiple devices and the 1 GB performance
comparison on physical devices remain unverified. Before switching ownership,
protect all legacy write, recovery, retention and backup paths and prove lossless migration of the
fields below. The legacy folder deletion guard retains recognizable document and recovery files.

## Proposed field ownership

The [storage guide](../../../docs/persistence.md) describes migration. This map groups the
[current fields](../../db/schema.ts) by their intended destination.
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
  Migration must preserve local `undoHistory`, dormant rows and held media. The migration converts retained legacy steps into portable history.
- **Derived values.** Recompute thumbnails, merged exports, signatures, measured layout, transcript
  processing status and preview durations. Preserve measured timing for legacy baked edits.
- **Outside the shared document.** Keep library `settings`, upload destinations and credentials,
  draft upload and host context, callback permissions, Send timestamps, `upload_jobs`,
  `upload_receipts` and `local_settings` separate from the disposable catalog.
