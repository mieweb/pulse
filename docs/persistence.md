# Persistence

In the standalone app each new Pulse has a [working document](../src/features/collab/README.md)
from creation. A private Pulse needs only `pulse.yaml` and the originals in `media/`. The YAML
contains the timeline, transcript timings, narration, edit history and current Undo and Redo
steps. The history starts with the first edit. For example, changing a beat’s speed keeps its
previous speed even after the change leaves Undo. `pulse.yaml.previous` is a recovery copy.

Starting [collaboration](#edit-a-pulse-together) creates a Yjs document in the same folder.
The Pulse keeps its ID, earlier edits and deleted footage. Once shared, keep the whole folder
together, including the Yjs updates in `history/`. Those updates are required to merge edits
made on different devices.

**Keep `pulse.db`.** The editor and recorder use SQLite rows to work with the current cut.
The app can rebuild these rows from a verified document. SQLite also holds device-specific
settings, upload jobs and legacy drafts that couldn’t be converted. Pulse converts those drafts
one at a time on launch and leaves the originals in place. Conversion can take time and requires
space for verified copies of the media. A failed conversion retains the draft for a later retry.

A `.pulse` transfer is still a snapshot. It carries the selected drafts’ retained Undo and Redo
stacks in `project.json` and the recordings those steps need. Its supplemental YAML describes
stabilization. Transfers and library backups omit the full activity log, delivery receipts and
room permissions. Restoring a library backup sets the previous private working documents
aside in `previous-libraries/` so they cannot overwrite the restored drafts. A published movie
contains only the finished cut.

PulseKit, Pulse inside another app, continues to store drafts and replay history in its own
SQLite library per signed-in person. Its upload outbox, delivery receipts and installation
settings stay on the phone. See [Namespaces](#namespaces-pulsekit).

## Browse the library

On Home, open **About** and scroll to **Backups & logs**. Tap **Browse library**.
**Close** returns to Home. See the [phone layouts](one-handed-navigation.md#browse-library).
**All beats** searches beat and project titles across the active library, including beats with
missing media. Tap an existing draft's beat to open it.
**On disk** lists every file under `drafts/` and its subfolders. Search by path or owner. Two beats
can use the same file. A dropped recording stays unassigned until someone adds it to a project.

The [catalog](../src/features/library-catalog/catalog.ts) lives in `pulse-library-catalog-v1.db` in
this library's cache directory. It contains project pointers and summaries, beat IDs and media
references, file metadata and inaccessible paths. It can be rebuilt. Keep the separate `pulse.db`,
which stores private settings and any drafts awaiting conversion. A verified [working document](../src/features/collab/README.md)
supplies its own listing. Tap a shared beat to open it when this device has a local membership
record. Files discovered without that record stay visible in the catalog.

The scanner checks the active library after launch, on resume, when opening the browser and
after relevant database or root folder changes. Use **Rescan** for outside changes deep inside
a subfolder. An inaccessible folder keeps its last known listing with an unavailable status.
If a document fails verification, the scanner marks that document unavailable and continues
checking other projects and files. It keeps the last verified listing or, without a cached listing,
uses a verified recovery revision when available. If `pulse.yaml` is missing or truncated,
the scanner can still find the project through `pulse.yaml.previous`. If the local link to
the editor is unreadable, both listings may appear until the link is repaired. You can still
export, share or delete unrelated private drafts. A successful rescan clears the warning.
Scanning never adds beats, uploads files, relinks by basename or authorizes deletion.

The search field, view switches, Rescan and Close are at the bottom.
The original iPhone 17 Pro simulator check on iOS 27.3 covered
[All beats](images/library-catalog/beats.png), [On disk](images/library-catalog/files.png)
and [search with extra-large accessibility text](images/library-catalog/search.png).
The earlier [Home comparison](images/library-catalog/before.png) and
[folder shortcut](images/library-catalog/after.png) predate the move to About.

## Edit a Pulse together
<!-- The in-app “Learn more about syncing” link points to this heading. -->

- **My Devices.** [Link your own devices](#link-your-own-devices) so they reconnect
  when you open Pulse. [Browse a draft](#browse-a-linked-device) or
  [record your Mac display](#record-a-linked-mac-display) without another invitation.
- **Collaboration.** Invite someone else to edit the same draft. When either of you adds a recording
  or changes a trim, the other sees that change on the shared timeline after syncing.
- **Replying.** In **Watch**, tap **Reply** to start a new draft from the current frame of a
  published video. Your reply stays on your device until you [share it](../README.md#publish--pairing).
  The original video stays unchanged.

### Link your own devices

**Use this only for devices you own and trust.** Linking lets your devices introduce one
another, browse your current and future drafts and open them as editors. Editors can keep
original recordings, text and saved history, including deleted or trimmed footage. To share
just one Pulse, use [Collaborate](#set-up-a-shared-draft).

1. Update Pulse and turn on Wi-Fi and local network access. Keep Pulse open. With Android,
   use the same network. Nearby iPhones and iPads can try a direct connection with Wi-Fi on
   even without a router or internet.
2. Open **Home → + → Browse devices → Link device** on both. Choose **Show this device** on
   one and **Find device** on the other. The name you show is visible nearby for two minutes.
3. Tap the name and compare all six digits in person. Only tap **Codes match** on both
   devices if they match. Between phones and tablets, tap **Browse Pulses** to start.

**Adding a third device?** Link it to any one of yours. Keep Pulse open on the others while
they connect. Each pair has a separate key. After your two phones connect, for example,
they can exchange Pulses even when the iPad that introduced them is off.

**Already linked on a previous build?** On each device, open **+ → Browse devices** and tap
**Connect my devices** if shown. This enables browsing and introductions for earlier links.
It preserves any explicit **Stop browsing** choice. If you only want to allow one older
device to browse, choose it and use **Manage access → Allow browsing** instead.

### Record a linked Mac display

1. Keep both apps open on the same private IPv4 subnet. In the unified Pulse Desktop build
   on macOS 14 or later, choose **My Devices → Show this Mac**. On your phone or tablet,
   open **+ → Browse devices → Link device → Find device**. Select the Mac. Compare all six
   digits and choose **Codes match** on both devices. Skip this step if the Mac already
   appears in My Devices, including through an introduction from another trusted device.
2. Select a **9:16** frame in Pulse Desktop and allow Screen Recording in macOS. In a Pulse
   project, choose **+ → Mac display**. You can also open the Mac in **Browse devices** or
   use **New project → Desktop remote**. If several options are available, choose a Mac.
3. Check the preview. Hold and release the shutter, or tap **Start recording** and then
   **Stop recording**. The clip goes into the selected project. The Mac keeps the original.
   Once **Saving clip…** clears, hold again for another clip. If you opened **Mac display**
   from the editor or recorder, tap **Back to project** when you're done.

Linking enables access automatically. Opening the remote starts the preview. Only pressing
the shutter starts a recording. All linked phones and tablets can use the selected frame and
Mac audio, one controller at a time. In **My Devices** on the Mac, turn off **Remote recording**
for a device to stop its session and keep the link. **Unlink** removes this pair. If you also
paired by QR, use **Forget iPhone** on the Mac to revoke that independent pairing.

### Browse a linked device

On your iPad, choose **+ → Browse devices →** your iPhone. Scroll or search the same draft
cards you see on Home, with covers, titles, clip counts, duration and dates. Tap **Refresh**
for new or renamed drafts. The list includes personal drafts with clips and hosted projects
owned on the phone. Guest projects, paused rooms and recovery copies stay private.

Tap a Pulse to open it. Only the drafts you open begin syncing. **Sharing** shows download
progress, then opens the editor. Or tap **Done** and come back from Home. Edits and new
recordings sync both ways. Opening the same Pulse again reuses the draft.

**Stop access.** On the source device, choose a linked device and open **Manage access**.
**Stop browsing** blocks new pulls in that direction and stops introductions over that link.
**Unlink device** removes this pair. If the other device is offline, remove the link there too.
A third device can’t recreate a removed link. You can pair again by comparing codes.

Other pairs remain linked. To remove a lost device, unlink it on each remaining device.
Also open **Sharing** on each draft it joined, select the editor under **Manage access** and
tap **Revoke access**, even if a download is unfinished. An existing editor can keep what
it already received.

**Sharing → Link my Mac** lets a Mac host one shared draft. A project invitation grants
no remote recording or model access. Browsing a desktop library and automatic project sync
are still [planned](my-devices-plan.md).

### Can I sync my edits later?

**Yes, if you stay joined.** If you see **Leave this Pulse?**, tap **Cancel**, then **Done**.
You can keep editing offline or close Pulse. Your unsent edits stay on this device.

When you’re ready, bring this device near a host with Wi-Fi enabled on both. Use a shared network
with Android. The host is usually the device that first shared the draft. Keep Pulse open on both
devices. They’ll reconnect and exchange saved edits and recordings automatically. You don’t need another invitation.
Open **Sharing** to check progress.

**Leave Pulse** permanently stops syncing this project on this device. Your draft becomes a private
copy, including any unsent edits. Reconnecting won’t send them. If you leave before the first
download finishes, you won’t have a draft to edit.

### Set up a shared draft

For a guest or a single draft, use an editor invitation. For your own phone or tablet you can
also [browse a linked device](#browse-a-linked-device).
Sending a `.pulse` file gives the recipient an independent copy. Later edits won’t sync between copies.

1. On Android, iPhone or iPad, choose **… → Collaborate** on a Home draft or **Collaborate** in the
   editor's tools. Enter your name, review the recording access and tap **Invite editor**.
   Everyone edits this draft in place. Use **Duplicate** first if you want a separate private
   starting copy. Collaborators can keep all saved edits, text and original recordings,
   including deleted footage and footage outside your trims. Publishing a finished video
   does not give viewers this access. Upload credentials and callbacks stay on your device.
2. Keep both apps open, turn on Wi-Fi and allow local network access if prompted. Pulse
   [tries the shared network first](../src/features/collab/README.md#connection-priority).
   For transfers between Android and iPhone or iPad, use the same local network. Two
   Apple devices can connect directly without joining the same network.
   - **Wi-Fi Aware** is an optional fallback on supported devices. On two compatible Android
     devices, tap **Enable Wi-Fi Aware** if shown and grant the requested access. On supported
     iPhones and iPads, the owner taps **Pair as host** and the editor taps **Pair with host**.
     Follow the system prompts. Pairing alone never gives someone access to your project.
     Choose an invitation method after setup.
   - **In person on Android, iPhone or iPad**, check the public name on **Invite editor** or **Sharing**.
     Tap **Offer nearby** once to start announcing. **Stop offering** ends the announcement early.
     The other person taps **+ → Collaborate**, enters their name and taps the offer.
     Compare all six digits on both screens in person. Tap **Codes match** only for the intended
     person with the same code. Otherwise tap **Decline**. Anyone nearby may see the name you
     announce. The offer closes after two minutes, when you leave or when someone requests it.
   - **By private link**, tap **Share privately** and send the invitation to one person. They can
     open it directly or paste it in **+ → Collaborate** or
     [**Browse library**](#browse-the-library) **→ Shared Pulses → Join**,
     enter their name and tap **Join**.
     A device with this project already in its library leaves the invitation available for
     someone else. The first new participant to join claims it. Unused links expire after ten
     minutes. Update both devices before joining so they can check membership first.
3. Once you join, **Sharing** shows the project title, owner and download progress. The
   percentage is for the current file. It starts again when the next file begins. Keep Pulse
   open on both devices. Stay in Sharing to open the editor automatically, or tap **Done** to
   [follow the download on Home](one-handed-navigation.md#joining-while-recordings-download).
   If the connection drops, reopen Pulse on both devices to resume without another invitation.
   Update both apps for [faster recording transfers](../src/features/collab/README.md#recording-transfers).
   A download can resume from the saved copy even if you update partway through.
   When the recordings are ready, the same project appears as a regular draft.
4. From then on, open the project from Home like any other video. Record more footage with the
   normal camera, edit on the timeline and export there. **Sharing** manages access. It can be
   under **More** on a narrow screen. Export from the camera or editor checks the latest saved
   edits first. If trims conflict or recordings are still arriving, **Sharing** opens instead.
   Use **Choose trim** at the bottom to review each conflict. Selecting a proposal keeps its
   exact timing, even between milliseconds. Once conflicts are resolved and recordings have
   arrived, return and tap **Export** again. If an upload is already running, you can still see
   its progress, cancel it or close to Home. After the upload releases the draft, use **Try again**
   if prompted to check the latest edits before sharing or saving another copy.
5. All enrolled projects reconnect while Pulse is open, even when you view another project.
   If nobody is hosting nearby, continue editing offline. The next connection exchanges saved
   edits and recordings. Incoming edits appear in place when the recordings are available.
6. In **Sharing**, choose **Manage access** if the activity sheet appears. The owner can invite
   another editor, revoke a device or choose **Link my Mac**.
   On a [Mac](../src/features/collab/README.md#build-and-verify), open **Join a Pulse** and paste the
   private invitation. Leave the Mac app running to host existing participants while the phone is away.

**Who’s editing.** While you have a shared project open in the foreground, other editors can see
your display name, activity and playhead position. Their initials appear beside the title.
Look for the matching marker on the Tracks ruler or a dot on a beat in Cards. A quiet hint
appears when someone is trimming or editing captions on your beat. You can keep editing.

Open **Sharing** in the lower tools or tap the initials to see **Here now** and recent activity.
Tap **Go to** to pause at that person’s current frame once. Your playheads stay independent.
On Mac, click the initials and look for the time within the selected beat. If the recording is
unavailable or the frame falls outside your cut, the jump is unavailable. A device can keep
syncing without anyone in the editor. Closing the editor removes your marker. Recent arrivals,
departures and editing activity disappear after five minutes and stay out of the project history.

**Edit history.** Tap the clock between the two arrows. **Timeline** lists edits in a private
Pulse, including edits that have left the replay stacks. After enrollment, **Shared**
shows the latest shared changes first, then the owner’s saved history from before history
sharing began. A joining device can open this list even with empty Undo and Redo stacks.
While earlier history downloads, the current cut can still open. A **Restore** button beside
a deleted beat brings it back for everyone without rewinding later work. The device that
restored it gets a new Undo step. A newer deletion of that beat supersedes the older button.

New collaborations include this history with the owner’s consent. For an existing collaboration,
update all devices. The owner opens **Sharing**, taps **Manage access** if the activity sheet
appears, then selects **Share history** and confirms. Existing and future collaborators can
receive history still saved on each editor’s device as it reconnects. The [local retention limits](#undo-retention)
apply to the older stacks available for conversion. Even if Undo no longer has a deletion,
the upgrade checks for a beat and recording still saved in the older shared document.
These appear as **Earlier deletion** because the deletion time is unknown. Pulse
cannot recreate edits or footage that no longer exist in either place. Each writer’s replay
checkpoint travels with the document. Each device uses only its own checkpoint for the arrows.
Downloaded copies can remain after access ends.

**Undo and Redo.** On Android, iPhone and iPad, you can [undo a deleted clip](#editor-operations-and-undo)
even offline or after reopening the draft. The back arrow reverses your last available change. The forward arrow
reapplies a change you undid. Hold either to inspect that list. A collaborator’s edits do
not become steps on your arrows. For example, a new title on another beat preserves your
earlier deletion and the edits before it. If two people delete the same beat, ordinary Undo
reverses each person’s own deletion. Shared Restore reverses the deletions already visible
on the restoring device. A concurrent deletion can still keep that beat hidden. A title
edited while the beat was hidden returns with it.

Undoing your speed change keeps a collaborator’s mute. Crop, rotation and flip stay together
because the crop depends on how the picture was oriented. Update every device for this
behavior. A newer change to the same setting can retire your earlier step.
On Mac, **Remove Beat** can be undone in the same session. Restarting the Mac app clears
its Undo and Redo history.

If a clip is missing and another phone or tablet may still have it, keep that device offline before
opening Pulse. Choose **… → Duplicate** on Home and verify playback in the private copy before
reconnecting. A previously shared original may still appear under
[**Browse library**](#browse-the-library) **→ On disk** in the
project's `media/` folder, even with **No known references**. This view only lists files. Preserve
the app and project while checking for a recoverable copy.

**Your name.** When you pull from a linked device, Pulse uses your saved collaborator name.
With no saved name, it uses “Linked editor” and a short random suffix. The pairing label stays
out of project activity. Pulse remembers the last name you used to share or join on this device. Change
the suggestion before sharing or joining another project. Previous names and credits stay intact.
On Android and iOS, a single consistent name from your earlier projects can fill the field. Otherwise type
your name or use the keyboard's AutoFill suggestion if available. The Mac starts with your account
name. Pulse does not need Contacts access. The name you announce nearby is separately editable.

**Ownership and access.** Changing hosts keeps the same owner. Use **End sharing** to revoke
everyone and return the owner's draft to private editing. **Stop hosting** only pauses this host.
Membership survives relaunch until revocation or leaving. A disconnected Mac can serve authorized
editors until it reconnects to the owner or its 24-hour permission expires. A device that is offline at revocation may only see that
it cannot reconnect. Previously downloaded originals remain on that device. After leaving or
receiving a revocation, the last available draft becomes private. Rejoining an ended membership on
the same installation is currently unsupported. See the [connection limits](../src/features/collab/README.md#nearby-connections).

**Upgrading the early preview.** The previous build created a distinct shared project and kept
the source draft private. Both remain available. Look for the owner under the project title to
identify the shared one. Pulse never assumes two projects belong together based on their names.

**Sync errors.** Open **Sharing** for details. If a single edit is too large to send, it stays
on this device. Undo it or make a smaller change to resume syncing. Recordings transfer separately.

**Recovery.** Tap **Recovery required** on Home or select the project in
[**Browse library**](#browse-the-library) **→ Shared Pulses**.
When Pulse can verify the previous revision, it lists its beats and pauses sync.
Choose **Save private draft** to put that cut on Home. Conflicting trims use the last agreed range.
The shared files, proposals and membership stay intact. Keep all original media for recovery.

## Captured still beats

Tapping the recorder shutter keeps a temporary photo and its insertion point for review.
**Retake** discards the file without adding a beat or an Undo step. **Done** and **Record voice**
save the photo at that insertion point. If saving fails, the photo stays available for retry.
A pairing link or a normal PulseKit close waits for the save and leaves the review open
if the photo still needs a decision. An explicit [host discard](embedding/contract.md#closeoptions)
still ends the flow.
**Record voice** opens narration on the saved beat, which stays in the draft even if the user
closes narration without recording.

New camera stills and imported photos keep their source image in `segments.still_image` (migration 0032) and a silent
MP4 in `original_filename`. Its initial timeline duration is three seconds. A saved still
voiceover and the new picture duration commit together. If the picture needs a longer movie,
the replacement is written before the transaction. Shorter retakes use an earlier out-point
in the same movie. Copies, draft transfers, library backups, and durable Undo retain the source
photo as well as the clip. When narration changes a whole still’s duration, spatial edits in
the open and saved Undo stacks follow its new out-point. Explicit trim endpoints stay fixed.
A split or cut waiting in Redo was recorded against the previous still movie and its ranges.
Resizing retires that operation and any later Redo steps that relied on it. Earlier photo
imports and video clips have a null `still_image`.

Beats with a retained source photo are ineligible for stabilization because
narration can change the length of their silent movie. If an earlier build
stabilized a photo, Pulse keeps both movies and the recipe. Extending that beat
with **Narrate → This beat** holds the last frame instead of resizing the movie.

Migration 0033 adds the optional video hold length in `segments.hold_end_ms`. The source
file and its trim window stay intact. The hold and narration commit together. A take’s
picture anchor identifies the source out-point where the hold begins, so a shorter retake
or Undo can restore the previous cut. Preview and export render the same frame through
the hold. Earlier recordings that span a video and a still retain their original anchors.

A project cut that shortens a frozen ending limits the stored microphone windows at that frame.
Its Undo receipt stores the affected frozen windows. Unrelated windows stay on the take. A
later recording can extend the picture again while the words removed by the cut stay trimmed.
An edited copy associates the retained narration with the copied frame’s new identity. Split
replay recalculates the hold from the surviving narration and retains any independent picture
hold. Adding a clip with **Other Pulse** or to a **Summary** copies its visible frozen ending
as picture timing. The copied clip stores its duration and source out-point in the edit’s
`baseWindow`. Recording across that frame and removing the recording preserves the copied
duration. A later Extend take can lengthen it further. Trimming past that frame hides the
hold, and returning to its out-point restores it.

On a narration edit, older drafts can recover a missing limit from the retained picture and its
saved cut history. The Undo receipt records the changed frozen windows. A visible portion of a
hold can still bound the audio when that history has expired. If the receipt exceeds the
existing picture-history limits, the narration write rolls back and preserves the saved cut,
recording and Undo history. Older edited copies may lack ownership metadata. Before changing
narration or trimming the copy, Pulse preserves its known picture hold at the original
out-point. Removing the take or restoring the trimmed frame keeps that duration. If neither the
saved picture nor history records an earlier hold, its length cannot be recovered. For older
Other Pulse copies without a baseline, a visible freeze beyond the last surviving microphone
sample identifies picture-owned time. If surviving audio already accounts for the entire
freeze, the old row cannot distinguish copied timing from a narration-owned ending.

For a take spanning speed-edited clips, each beat’s recorded picture window identifies the
microphone samples that belong to it. The current picture sets their playback duration.
The take row retains its original audio trims and Fit to beat setting. Creating an edited
project copy can add a `pictureRate` factor to the copied anchor to preserve a speed change
already applied to that audio. Earlier anchors use a factor of 1.

## Saves

`src/db/durability.ts` sets these pragmas when the database opens:

| Pragma | Value | Why |
|---|---|---|
| `journal_mode` | `WAL` | readers don't block the writer; a crash leaves the last committed state |
| `synchronous` | `FULL` | a commit is on disk before it returns |
| `fullfsync`, `checkpoint_fullfsync` | `ON` (iOS) | Apple's `fsync` doesn't flush the drive cache; `F_FULLFSYNC` does |
| `foreign_keys` | `ON` | cascade deletes |

The app logs the values it reads back as `[db] durability`.

### iOS screen beats

Opening a Pulse project in its recorder or editor selects it for quick capture on this device.
The standalone app and its ReplayKit extension share that selection in their app group.
Choosing **New project → Blank project** clears the previous selection and reserves the new
recorder’s project so its first beat can come from another app. Closing an empty recorder uses
the usual empty-project cleanup. Opening the library leaves the last project selected. A shortcut checks that the project can still accept beats.

A broadcast started from Control Center snapshots the selected project at the start of recording.
Starting from the project's **+ → Screen** also supplies its insertion point. After the broadcast
finishes, the extension publishes each movie to its own folder in the app group with its captured
destination. Pulse checks for completed movies when it opens or returns to the foreground.
Recordings waiting from the same day can therefore belong to different projects. If the project
is missing, deleted, or locked for upload when the clip is imported, Pulse creates a new one.

Each broadcast ID supplies a stable segment ID. Before conversion, Pulse records the ID and
destination in this phone’s `local_settings`. A library backup carries beats already saved in
projects. A pending broadcast and its import receipt stay on the recording phone. Restoring a
library keeps that phone’s pending import. For receipts from an earlier build, Pulse resumes
the import or cleanup when the broadcast ID matches a movie in this phone’s inbox.

A retry checks for the committed segment before importing again. Once the
segment is saved, Pulse acknowledges just that movie and proceeds to the next recording. A failed
conversion keeps the source available for Retry or Discard. Older builds’ pending recordings remain
recoverable through the screen recorder's existing shared-file location.

### Paired Mac recordings on iOS and Android

A linked Mac supplies fresh connection credentials over its authenticated device channel.
On the phone, the private `mac-displays` record remembers which links advertise a display.
Only an unfinished take and its destination and link go into `pulse.desktop.linked.pending.v1`
in SecureStore. Reconnecting requires the original link. QR pairing keeps its separate
`pulse.desktop.remote.v1` record. **Discard transfer** abandons a linked take and any phone
narration while keeping the devices linked.

The phone commits the take ID to `local_settings` under `desktopRemote.lastImportedTake`
in the same SQLite transaction as the clip, any split and the Undo checkpoint. If that
transaction fails, Retry can still import the take. If it succeeds but the app exits before
updating SecureStore, Retry uses the local receipt to finish acknowledgement. Undo or deletion
cannot cause a second import. A live segment with the take ID also identifies a delivery
from an older build that did not write a receipt.

Only one Mac take can be pending. The next committed Mac take replaces the ID. This receipt
stays on the recording phone across library restores and contains no media or credentials.

With **Phone mic**, Android writes mono 48 kHz PCM and the Mac start offset into a
per-take folder under the app’s private, backup-excluded storage. A retry can read the
completed samples after a process exit. The app treats a missing offset as zero. The
download and mixed MP4 are temporary. Pulse removes the saved narration after a
successful import or when you discard the pending take with **Forget Mac**.
[Desktop remote setup and recovery](../modules/pulse-desktop-remote/README.md)

### Lock Screen recording sessions on iOS

While the phone is locked, the capture extension writes each beat into its system-managed
recording session on the device. Its strip shows only beats from that session. After unlock,
Pulse imports the session into a new local project. The regular recorder keeps using its
selected project when launched on an unlocked phone.

Pulse checks for sessions when the app opens or returns to the foreground and listens for
delivery after launch. Sessions from earlier builds use the same import path.
[Apple’s capture session documentation](https://developer.apple.com/documentation/lockedcameracapture/lockedcameracapturemanager/sessioncontenturls)

Pulse checks each movie against the recorder's media contract, copies the playable takes in
recording order, then commits the draft, clip rows and a receipt in `local_settings` together.
Pulse asks iOS to delete the session only after all its takes have been saved. If that request
fails, the receipt lets Pulse retry even if the user has edited or deleted the draft.
An interrupted take in the session's `Recording/` folder can be recovered if it contains
playable video. If it becomes readable on a later attempt, Pulse puts it in a separate draft.

### Project descriptions

Migration `0029` adds `drafts.description` and `description_generated`. An old or new draft
with a null description can acquire one from its audible transcript. Pulse prefers voiceover
and uses clip speech when the narration has no audible words. It selects up to two sentences
from the transcript, with a 180-character budget. A generated description can change as audio
is edited. An incomplete transcript keeps the previous wording available.

The editor’s **Project details** sheet saves the project name, description and changed beat titles
together. It leaves untouched fields alone, including a description regenerated while the sheet
is open. A changed name withdraws a waiting Send because it supplies the uploaded video title.
Changing the description or a beat title also withdraws a waiting Send that captured those
fields, even if its current destination uses separate files. A replacement destination can
request a single MP4. Jobs created by older builds without a publication snapshot can still
send their original parts after a description or beat-title edit.

A description supplied at creation or edited by the author takes precedence over later audio edits.
**Keep this wording when the audio changes** pins a generated description as written. Clearing the field stores an
empty string. **Keep description blank** also allows the author to leave it empty before Pulse
has generated a description.
Automatic writes check authorship and upload state in SQLite and preserve the draft's library
sort position. Whole-project copies, `.pulse` files and library backups carry the text and
its authorship. The upload's video title continues to come from the project name.

### Beat titles

An optional title on each segment is independent of its stable badge number. Migration
`0034` leaves existing beats untitled. Libraries and backups from the beat-title preview
keep their titles while receiving the still-image and narration-hold columns. The editor trims
surrounding whitespace on save and stores a blank title as null. Renaming updates the project
timestamp and leaves the media, captions, and cached export intact.

Reordering, duplicating a project, copying beats into a project or summary, and transferring
a `.pulse` file carry authored titles. Splitting a titled beat gives both pieces its title.
Undoing a split keeps the current title of the first piece on the rejoined beat. Redo restores
the other piece's own title. Each Redo also saves the rejoined beat's latest title in the same
transaction as its cut. A later Undo can recover that title even when the whole beat was cut
or its first surviving piece has since been deleted.

### Title cards

Migration `0039` adds an optional `drafts.title_card`. Existing projects start with no selection.
The first title-card preview used `0038` for the same column. When upgrading that library or
restoring its backup, Pulse keeps the selection and adds any missing Pulse Tutor columns.
Choosing, replacing or clearing a card saves the choice and its Undo step in one transaction.
**Title card** pauses playback and holds the tapped position while any pending source
frame-rate probes finish. The same tap saves the frame’s time without rendering the video.
Home loads the saved preview for mounted rows, keeping JPEGs out of
the list query. **Card options** shows a larger preview and lets you import a photo or clear
the card. Both previews read the saved photo or decode one frame with the current crop,
rotation and flip. If a frame is cut or unavailable, Home falls back to the first clip.
On iOS, frame requests retain microsecond precision through the end of the video track,
even when the final frame has been shortened.
Save, Share and Publish extract the JPEG from the finished cut. The card
leaves the original opening and cached video render unchanged.

A frame choice records the source time and clip lineage. Split pieces share that lineage.
Pasting or duplicating a beat starts a new lineage, even when both copies use the same
source file. The card follows the selected copy and its edits.
Pulse maps the moment back into the final render after trimming, changing speed or reordering.
The editor refreshes native clip boundaries after edits, including for projects with only
a frame card. The source clock starts at the snapped trim and runs at the authored speed.
When a speed change shortens the final frame by a fraction of a millisecond, the card
keeps that frame and uses the last available time inside the clip for export.
Saved layouts may include source frame durations. Earlier layouts without them remain readable.
Before the next preview rebuild, Home and Export can reuse a measured length for an unchanged
clip window in a new position. For a new trim or an imported project without measurements,
they use the source frame rate to estimate the snapped boundaries, including the explicit
end of a whole clip. The estimate follows the local engine’s rounding at half-frame
boundaries and at the end of a file. It never replaces the native measurements used
for narration.
Audio padding can extend the file duration without moving the selected video frame.
A frame in a narration hold also records the source boundary and time within the hold. If the
cut removes the chosen moment, restore it with Undo, choose another frame or clear the card
before publishing. The published picture comes from the finished video, including visible edits.

An imported image is stored inline as a re-encoded JPEG of at most 512 KiB with camera metadata
removed. Import checks baseline JPEG tables, component references and scan parameters.
Pulse keeps no reference to the original photo. Project copies, working documents,
collaborators, `.pulse` transfers and library backups can retain the image, including earlier
choices in edit history. The published MP4 carries only the current selection as
[cover artwork](../pages/mp4-format.html).

## Editor operations and Undo

**Hook** moves the whole beat at the playhead to the front and replaces the previous hook
designation, even for beats over 10 seconds. The pre-export picker can also lift an excerpt
of up to 10 seconds, measured after trims and speed changes. Structural splits keep the
other ranges in their original order. A held final frame stays attached to the end of its
source. One transaction saves the move, the new designation and the Undo receipt. Undo restores
the earlier order and hook together, including after closing the editor. Redo reapplies the cut.
Before moving or splitting a beat, Pulse attaches matching hand-edited captions from older
merged videos to their source beats. A failed hook selection leaves the original captions intact.

Migration 0038 adds nullable `drafts.tutorFormat`, `segments.isHook`, `segments.sourceDraftId`
and `segments.sourceSegmentId`. Existing projects default to General Pulse with no designated
hook. Reordering a designated beat keeps its marker. With coaching on, Export prompts for
a hook only if the cut exceeds 20 seconds and the first playable beat has no marker.
A split keeps the marker on the first piece. The working document and `.pulse` snapshots
carry the selection and source IDs. The IDs allow a stand-up
to open an available local original without making its copied footage depend on that project.
Importing a stand-up together with its source pulses redirects those links to the imported copies.

**Delete clip** in the editor and dropping a clip on the recorder’s trash both record one
Undo step. Undo restores the same clip between its neighbors, including its trim, speed, title,
captions and transcript. Redo removes it again. The step survives closing the project and
restarting Pulse, even when you delete the last clip. To keep later work, open **Edit history**,
find the deletion in **Timeline**, **Undo history** or **Shared** and tap **Restore** next to the clip name.
Pulse uses the surviving neighbors to place the clip. Restore is a new edit, so it clears Redo.
Undo immediately afterward removes just that clip. A split or compound cut still needs ordinary
Undo. A deletion that was never recorded has no saved step to restore.

Choosing a media action in the editor’s **+** menu captures the insertion target for the current
view. Opening the picker directly from the video track in **Tracks** captures the same target.

- **Cards** uses the nearest clip boundary without splitting. A playhead in the first
  half of a clip inserts before it; the second half inserts after it. An exact midpoint inserts
  after the clip.
- **Tracks** uses the exact playhead position. Inside clip A, a successful addition of X commits
  **A-left → X → A-right** in one SQLite transaction.

To repeat a beat immediately after itself, select it and tap **Duplicate** between Speed and Reset.
To repeat it elsewhere, select it and tap **Copy** beside **Duplicate**. Move the playhead, then
choose **+ → Paste**. For example, paste at the start to open with the closing beat.
The editor keeps the copied trims, speed, picture and sound settings, captions and callouts
until the clipboard changes or you leave the editor. In the standalone app, **Paste** also imports
a copied image or video at the playhead. The menu hides Paste for unsupported clipboard contents. Each paste creates an independently editable
beat that shares the original media. Paste uses the same placement and Undo rules as other additions.

At an existing boundary, either view inserts there; at the end it appends a new clip/beat to the
existing Pulse. In Tracks, A stays unsplit until the first new clip commits, so canceling or
rejecting media before that leaves it unchanged. If A's source or edits change before that commit,
the insertion is rejected instead of moving to another position. A canceled batch keeps clips
already committed. The recorder retains its explicit insert cursor; opening it from the editor
passes the chosen position through.

Splitting changes rows and edit settings, with no source-video rewrite or re-encode. The halves
share the effective source file and retain their trim, speed, transforms, crop, mute and captions.
Their `editState` includes a `baseWindow` source interval: trim handles and Reset stay inside that
half. Reset clears transforms and speed while preserving this interval. Splitting a legacy baked
clip uses its effective baked file as the halves' source; the original row is retained for Undo.

**Cut speech** in Captions uses the same transaction and history receipt to remove one selected
word's source interval. Previous/Next word buttons provide a native accessible selection path.
The kept ranges share the unchanged media file, retain effects and caption corrections, and have
separate `baseWindow` bounds so Reset cannot reveal the removed speech. Source word timing is
converted from centiseconds to milliseconds and snapped to the probed source frame rate. This
quick action requires at least one frame on each side of the cut; use **Transcript** for larger
selections, edge cuts and whole-beat removal.
Caption **Edit** and **Hide word** continue to change captions only. Preview and export consume
the saved kept ranges, and one Undo/Redo restores/reapplies the cut across reopening and transfer.
Narration follows the retained picture. A cut before a take moves it earlier. A cut through it
removes the matching audio and captions from the mix. The original recording stays in the draft.

**Transcript** opens in **Captions**. Select one word and tap **Edit word** to correct its
spelling or replace it with a phrase over the same time interval. **Hide words** removes the
selected words from preview, caption burn-in and timed captions. **Delete transcript**
clears every caption word for the reviewed beat after confirmation. In multi-beat projects,
**Tools → Whole Pulse** extends the review to all beats. Narration takes have their own
[transcript editor](voiceover.md).

Each caption action saves one undoable edit against the reviewed source and keeps the
sheet open for the next correction. The audio and video keep their timing. An empty caption
edit stays empty after reopening the project or switching speech models.

**Cut video** starts a fresh selection. It shows the recording’s original timed recognition
when available, including words hidden from captions. A beat without a matching recognition
row uses the caption words available when the review opened. Select individual words or use
**Tools → Range** to select a passage. **Clean up → Analyze** proposes
conservative transcript fillers and actual low-energy audio pauses, with adjustable minimum pause
length and retained breathing space. Transcription models may omit fillers; meaningful words such
as “like” and “so” are not selected by default. Muted/no-audio beats are skipped, and entirely quiet
sources require explicit review. Each candidate can be excluded or auditioned before applying.
Pause duration and retained breathing space are checked inside each beat's played source window,
including trims and speed changes. Beats sharing a source reuse its raw audio-energy scan;
they do not reuse already-qualified/padded cuts from another beat.

Dragging from one transcript word to another selects the continuous span in reading order,
including wrapped lines and beat boundaries. Starting on a selected word deselects that span;
reversing or shrinking the gesture restores the pre-drag selection outside its current endpoints.
Each contiguous highlighted run is a passage, so pauses and intervening untimed beats are included
without cutting unchecked gaps. Holding at the viewport edges scrolls while selecting; drags
starting in blank margins scroll normally. Taps, two-endpoint Range and the lower Previous/Next
controls remain available in **Tools**. **Review cuts** shows how much picture and sound
will be removed. Confirm with **Cut video** to apply the edits.

Applying unions overlapping, frame-snapped source cuts and stores every retained range in one
SQLite transaction and one persistent Undo step. Source/render, caption-edit and model-transcript
snapshots are checked before any write. A changed review input rejects the whole operation.
Original rows and media remain retained even when every live clip is removed, so Undo still works
after reopening or `.pulse` transfer. Reset cannot expand a retained range through a removed gap.
Both the applied Undo checkpoint and its prospective Redo form must fit the retention limits;
otherwise the cut rolls back without changing the timeline. Queued derived covers yield to newer
clip edits, so thumbnail work cannot invalidate a pending trim, speed or crop save.
Generated range covers are regenerated on Redo rather than duplicated in its receipt. If later
transcript results enlarge the replay beyond retention limits, the actual Undo/Redo transaction
also refuses without changing the timeline or discarding its recovery history.
Receipts distinguish intentional whole-beat removal from later deletion of the applied ranges.
Only an explicitly fully removed beat can restore its original with no surviving applied rows;
missing ordinary split ranges are skipped. Bulk receipts track every generated range, so a later
surviving fragment still identifies its operation. Older unmarked entries with no surviving rows
report a recovery error and keep their history/media rather than guessing which intent occurred.
Narration follows the surviving beat ranges as above. Quiet-audio detection is not a semantic speech
classifier; review very quiet speech and music-backed recordings before applying its proposals.

One Undo step owns a split in Tracks and insertion together. Undo takes the inserted clips and
halves out and restores the unsplit original in one transaction; Redo restores the applied rows,
including their edits, captions and transcripts. Media needed by either form stays held while a
live clip or retained Undo/Redo step references it. A batch uses one split and keeps its additions
in order. Removing the last added clips through Undo keeps the editor open for Redo, with video
export disabled while empty. Draft transfer still carries an empty draft when its Redo stack
retains an addition.

The main toolbar's **Split** tool commits just the two halves at the exact playhead in either
view, without inserting media or entering Edit. It is also available in the selected clip's toolbar.
It is unavailable at existing clip boundaries or the end. This uses
the same metadata transaction and retained original as split-and-insert: one Undo rejoins the
original and one Redo restores the halves, including their captions, transcripts and settings.
Before committing a split, Pulse checks that both the applied edit and its Redo data
fit the [history limits](#undo-retention). Both halves retain the full stabilization
recipe, so a long crop path can exceed the JSON budget on Undo. Pulse also checks
each addition to a batch that started with a split. If the latest addition cannot
fit, earlier additions stay in place.

Split availability, captured insertion anchors and storage share a 1 ms timeline tolerance at
both clip edges, after applying speed. Positions within that tolerance use the existing boundary;
direct storage splits reject them. This prevents floating-point reconstruction of a fractional
boundary from producing a fragment whose stored duration rounds to zero.

The editor widens that tolerance by one source frame of the clip (its probed rate), also after
speed, for Split's enabled state and for both Split's and the exact +'s anchors. Until a clip's
probe answers, the editor cuts nothing in it, as trimming waits for the probe: Split is off there
and an exact + goes to the nearer clip edge. A guessed grid would cut a lower-rate clip off its
frames (30 fps in a 10 fps clip), and Android pads such a half to a whole frame. Both native engines cut a trimmed window on whole source frames and report clip starts
in whole milliseconds, and the editor positions its playhead against those reports. Right after
a cut, the preview's boundary can sit up to a frame from the exact playhead that made it, so the
unchanged playhead maps back to up to a frame inside a half. Without the frame, a repeat Split
there cut a sub-frame fragment, which the engine then padded to a whole frame. Storage keeps only
the 1 ms guard, since it doesn't know frame rates.

So that the stored cut and the preview's boundary are the same point, the editor converts
between timeline and source as the preview plays a clip (its slot starts at the window start
snapped to a whole frame), and Split and the exact + store the cut on a whole source frame. After
a Split, and when Undo/Redo or a speed change keeps the playhead on its source moment, the
playhead is placed on the clips' lengths and then again on the starts the rebuilt preview
reports. Both matter: the lengths and the reported starts can differ by more than a frame (three
517 ms trims at 30 fps are 1551 ms long, but the preview's slots add up to 1599 ms), so a playhead
left where the old preview had the cut can sit inside the new right half until the rebuild
reports. A Split waits for its halves' rows, which can come before or after its commit returns.
A moment at a split's cut is the right half's first frame, so Redo of a split puts the
playhead on the boundary rather than a frame into the left half. Undo of a split takes out the
right half's id; a moment kept in it moves to the rejoined clip of the same file, so Redo gets the
cut back rather than the moment under the unchanged timeline position.

A playhead placed on a clip's end (after an end trim, or a kept moment past the clip's slot) goes
to the clip's last output frame (`lastFrameAt`), the frame that playing to the end and the export
end on. The preview and the export sample a clip once per canvas frame from its slot's start, so
that is the source frame under the last canvas frame starting inside the slot, and the playhead goes
to that canvas frame. At the canvas rate it is where the last source frame starts; sped up (a 30 fps
clip at 1.1× or 1.25×) or a little slower than the canvas (29.97 fps), the last source frame can
fall after that sample and never show. The slot is counted in whole frames from the first frame of
the preview's window, not from the stored end, since a trim grip stores its end in whole ms (19733
for the frame at 19733.333). (The export renders each clip on its own grid; the iOS preview plays on
the whole timeline's, so for a later clip whose slot doesn't start on a canvas frame, playing to its
end can show a frame either side of the export's.) The time is rounded up to a whole microsecond:
the iOS preview seeks to the nearest µs and shows the frame at or before that time, so a frame start
rounded down would show the frame before.

A selection of videos and photos creates one history step when the first clip commits. Later clips
extend that step beneath any intervening edits. Undo and Redo remain unavailable until the batch
finishes or is canceled. A canceled partial batch keeps one history step for the clips already committed. The
active step stays retained even if intervening edits exceed the normal 100-step history limit;
the limit applies again when the batch closes. Addition Undo checks every recorded clip ID against
storage, so a delayed live-query update cannot discard or partly undo the operation.

Migration 0031 stores callouts in `segments.callouts`. Positions are fractions of the composed
picture. Moving-picture times use the clip’s source clock. A callout that continues onto a
frozen ending also stores the source out-point as `holdAtMs`. Times beyond it count elapsed
milliseconds on that frame, so a speed edit moves the start of the hold and keeps the callout
at the same offset within it. Trimming to another final frame hides the frozen portion.
Splits and edited copies keep only the visible portion of the callout on each retained beat.
Placement saves the source frame duration
so trims use the same frame as the native picture. For older callouts on trimmed clips, preview,
export, Send and the host catalog recover that frame duration from the source file. The catalog
checks the resolved times before offering a saved movie. Splitting a beat or saving an AI-edited
copy clips each overlay to its surviving source window. Copied beats receive independent
callout IDs. Duplicate, project transfer and library recovery carry the overlays and the
draft’s `burn_captions` export choice. Caption burn-in defaults to off.

On an upgrade from main, 0031 also adopts the original prototype’s installation-local arrows.
Build 5 of the side-by-side iPhone preview already had the overlay columns and a different 0030
migration, timestamped `1796441323813`. It was missing main’s `captions_off` column. When
upgrading that schema, 0031 runs main’s original caption-choice SQL and preserves the beta’s
overlays, timing, edited captions, preferences and Undo history. Live databases and staged
library-backup verification use the same [migration plan](../src/db/migrate-schema.ts).

New callouts also store the picture lineage used at placement. A legacy baked clip and its
restored original use different source clocks. Reset keeps callouts and their history in the
project and hides baked-clock overlays on the original in preview and export. The legacy
baked-file Reset itself has no Undo step. Undoing a structural edit that restores that
picture also restores its matching callouts. Project duplication and `.pulse` transfer
preserve picture lineages when files move. A copied beat or AI-edited copy binds the active
callouts to its independent picture lineage.

Earlier callouts without a lineage display on the initial picture. An already-reset legacy
clip has no reliable timing conversion or record of which picture was visible at placement,
so an unbound callout stays dormant on its restored original. The legacy cleanup retains every
baked clip in a draft with a saved Undo checkpoint. Changing a sibling clip’s source would
invalidate the whole stack, including callouts held in removed or split clip snapshots. In
drafts without a checkpoint, cleanup still preserves clips with callouts or anchored narration.

Placement and its automatically detected end share one Undo step. A manual timing, position,
shape, text or removal edit records its own before/after value. The overlay and its history
commit in the same SQLite transaction. Undo or a later manual edit prevents a pending detector
result from replacing the stored timing.

A callout with **Follow target** also stores its analyzed source window, reference time and
upright source point, video dimensions and rotation, and a timestamped path. Each sample
holds until the next source presentation timestamp. A lost sample retains the last reliable
position and records its confidence. Identical consecutive states share a record. Split
clips keep the state on screen at the cut, including a frame held across it. Preview and
export project these coordinates through the current crop, rotation, mirror, trim and speed.
An automatic spotlight has two end times. The track records how far Pulse looked for the
target. The callout ends at the first lost source timestamp if no later frame regains lock.
During a temporary loss, the spotlight holds its last reliable position for one second of
edited playback, then disappears until the target returns. When a trim or split starts
inside that loss, the timer still runs from the first lost frame. The optional per-spotlight
`keepLoss` boolean keeps that position visible throughout a temporary loss. A missing
value uses the one-second default. Changing the preference preserves the saved analysis.
The timeline bar and export use the callout end. The longer analyzed window
keeps confidence, **Review loss** and **Retarget** available after that end. Reopening an
older spotlight computes its automatic end from the saved track without running the
detector again. **End here** keeps a manually chosen boundary.

**Add Spotlight** analyzes from the tapped frame through the beat end. Its temporary
preview enters the document with the completed path as one undoable placement.
A static callout records whether its end came from placement or departure detection
(`endMode: automatic`) or from **End here** (`manual`). **Follow target** uses the existing
mark on its first visible frame. For an automatic callout, it scans to the current beat end
and saves the end it detects.
For older records, retained placement history can confirm an automatic end. A manually
edited or untraceable static end keeps its stored time. **Retarget** can change the detected
end of an automatic spotlight and preserves an explicit manual end.

A manual **Start here** or **End here** edit within the analyzed window reuses the saved path.
Extending beyond it tracks the requested source interval using the original reference picture
and target point. Split copies can read that reference from elsewhere in the same source file.
The new timing and trajectory commit together as one Undo step after analysis succeeds.
Cancelling an extension or a read failure preserves the previous timing and path. For an older
draft whose callout already extends past its saved path, setting that boundary again also
analyzes the uncovered interval.

The optional `follow` field fits the existing segment JSON. Each changed frame takes 14
bytes before base64 encoding. A 36,000-frame request has at most 672,000 characters of
sample data. The saved-history size limit still applies across the project. A shape change
can therefore keep both sides of a maximum-length path in one Undo step. Tracking completes
as one edit. Cancelling leaves the previous callout available. [Spotlight verification](testing/spotlights.md)

Migration 0022 adds `drafts.undo_history`: version 1 JSON containing both stacks and a checkpoint
of the current clip order, sources, edits, edited captions and draft caption position. A draft
without the column's value starts with empty stacks. The checkpoint excludes regenerable covers
and background transcript results, which can finish without changing the edited state. The format
and retention rules live in [`src/db/persisted-history.ts`](../src/db/persisted-history.ts), the
checkpoint in [`src/db/undo-history.ts`](../src/db/undo-history.ts), and the per-draft session in
[`src/features/editor/persistent-editor-history.ts`](../src/features/editor/persistent-editor-history.ts).

- **Close and reopen:** completed stacks survive editor close and app restart. An editor reopened
  while its writes, a media import or an addition Undo/Redo are still running reuses the same
  per-draft store. Closing the screen does not abandon a partly committed media import’s Undo step.
  PulseKit waits for pending Undo/Redo checkpoints before returning a file-mode project or closing
  its namespace's database. A failed shutdown checkpoint leaves the library open for a retry.
  Automatic close or failure cleanup keeps an empty draft with a retained Redo addition and names
  it in the host result. Explicitly discarding a draft made by the current flow still deletes it.
  The recorder and editor share the draft's history. Either screen can redo the addition that
  emptied a draft. On the recorder, Redo appears beside Undo and **More → Edit** remains
  available. Video export requires live clips.
- **Clip deletion** uses the same whole-beat cut as removing every range of a transcript.
  The clip, its transcript rows and the original order are saved with the deletion in one
  transaction. This uses the existing version 1 history. The recording stays in place while
  history needs it. Pulse checks that both Undo and Redo fit the [retention limits](#undo-retention)
  before committing. If the recording cannot be retained or the write fails, the clip stays
  on the timeline. A queued Send is withdrawn only when the cut commits. Explicitly deleting a
  draft still discards its history.
- **Addition Undo/Redo:** the clip rows, their transcripts and the resulting stacks commit in the
  same SQLite transaction. A failed transaction leaves both at the previous state. Dormant Redo
  rows retain their edits, labels, captions and transcripts; split receipts also retain the
  original rows needed to reverse the compound insertion. If another optimistic edit is still
  queued, the row transaction clears the older checkpoint instead of binding the new stacks to
  uncommitted changes; the session saves the resulting stacks once all queued writes settle.
- **Creating additions:** inserting clips or splitting a clip also records its Undo step in the
  row transaction, including recording into an existing draft while its editor is closed. Earlier
  Undo steps survive and the new addition clears Redo. An open editor adopts the committed stacks
  before its UI journal arrives; that journal groups recorder/image additions without recording
  them twice. The database-side writer is in
  [`src/db/addition-history.ts`](../src/db/addition-history.ts).
  Creating a summary establishes its collected clips as the initial baseline with empty stacks;
  subsequent additions and edits use the same durable history as other drafts.
- A narration word edit from the Captions toolbar saves the take’s previous and new caption text
  with its editor Undo step in the same transaction. Undo and Redo check the current take and its
  expected text before applying the correction. This keeps later changes made in the separate
  Voiceover transcript intact. A transferred draft remaps the saved caption edits to its own take
  and recording file. Whole-take Undo in the narration panel holds the removed audio for Redo while that
  draft editor is open. Redo restores the same row and any correction trim in one transaction.
  After a new recording or editor exit, the normal media ownership checks reclaim released
  audio. The held-file journal covers cleanup after an interrupted session. A rejected narration
  recording, rename, or whole-take Undo/Redo preserves earlier video Undo and Redo entries.
- **Ordinary edits:** edits, reorder and caption writes finish before the stacks are checkpointed.
  A failed queued write invalidates that draft's optimistic stacks. If Pulse is interrupted after a row
  changes but before the checkpoint commits, the stored checkpoint no longer matches the draft:
  the next open discards that stack and keeps the current rows. It never replays a stack against
  different stored edits. This interruption can lose Undo/Redo, but does not roll back saved edits.
- **Transfer:** `.pulse` draft files and library backups carry the saved stacks and every source
  file they require. Export waits for editor checkpoints. A copied/imported draft gets fresh IDs
  throughout the live rows, snapshots, dormant rows and split receipts, and new media references,
  then gets a checkpoint of those new rows in the import transaction. Its Undo/Redo affects only
  the copy. Older files without history remain importable.

The parser rejects unsupported history versions, malformed steps, unsafe paths and dormant rows
owned by another draft. History references are also checked against the owners of live and dormant
clip IDs, so a valid checkpoint for one draft cannot authorize Undo against another draft's clips.
An addition's dormant replay rows must belong to its recorded additions or split receipts;
unrelated rows cannot be replayed under another clip's identity. Recorded additions may already
have been deleted, so a valid replay can contain fewer rows than its original ID list.
A draft transfer with history but missing required video, caption or
transcript source media is refused. Optional thumbnails may be regenerated. When loading or saving
local history, a missing required source removes its step and the farther steps on that stack,
leaving a contiguous usable chain closest to the current draft.

### Undo retention

These limits govern the two replay stacks. The working document records activity separately.
Removing an entry from Undo or clearing Redo leaves that activity and its original media in
the Pulse folder. An earlier whole-beat deletion can still offer **Restore**.
Before changing the timeline, Restore checks the full cut with the beat back in place and
the Redo step that would retain its recordings and transcripts after Undo. If either step
cannot fit, the timeline and existing history stay unchanged.

Each device retains at most **100 local steps across both stacks** for a draft, **256 MiB of
unique media referenced only by history**, and **2 MiB of UTF-8 JSON including its checkpoint**.
Shared media is counted
once, and a file still used by live rows does not consume the history-only media budget. Eviction
removes the oldest Undo step first, then the farthest Redo step, until all limits hold. An open
media import can temporarily exceed the step limit in memory; saved checkpoints still enforce all
limits, and the in-memory limit applies again when the batch closes. A single addition that
exceeds the media budget can therefore lose its Redo.

The replacement checkpoint commits before evicted or invalidated history releases its files.
It records eviction candidates in the cleanup list in that same transaction, so a kill before
file deletion leaves a cleanup retry for the next launch.
`referencedMediaPaths` includes the saved stacks, and explicit file deletion checks retained
history as well as live rows and active holds. The launch cleanup list also checks these durable
references, so closing the editor or restarting cannot delete a file that Redo still needs.
History eviction only cleans up files explicitly retained for history; there is no general sweep
of unreferenced library files.

## Summary projects

Home’s **+ → Summary** collects beats from checked projects, an inclusive **From / Through**
calendar date range, or **Since last summary**. The screen previews the included projects
with the same first-clip cover thumbnails as Home, plus their beat count and duration.
With no earlier summary, choose projects or dates first. The last
summary reminder opens that existing project in the editor; a new summary opens in the recorder,
ready to record more beats or export as one update. Blank project creation opens the usual
recorder immediately when **Blank project** is tapped, without another submit step.

The source query excludes every summary project, including duplicates of summaries. Beats
are grouped by source project and keep that project’s timeline order. Files, edit settings,
clip captions and transcripts are copied under fresh IDs and paths; edits and deletion in
either project do not affect the other’s copies. A summary is a collection of existing beats,
with an editable name; this first pass does not generate a written or AI summary.

`segments.addedAt` records when a beat was added. Renaming, editing, reordering, splitting
and Undo/Redo preserve this timestamp; copying a beat into an ordinary project is a new
addition. Date boundaries use the device’s native time zone, including daylight saving
changes. Migration `0021` approximates older beats’ addition dates using their project’s
last-modified timestamp at upgrade, because earlier versions did not record beat timestamps.
Legacy draft imports use the available saved draft date. Exact historical dates cannot be
reconstructed.

`drafts.isSummary` identifies collected projects. A successful collection also stores
`summaryCutoffAt`, frozen when collection starts. **Since last summary** uses the greatest
saved cutoff and includes beat additions in `[previous cutoff, new cutoff)`, so a beat added
in the cutoff’s millisecond waits for the next summary. All collection modes stop at the new
cutoff; their selected project/date restrictions still apply. Creating a summary from only
some projects advances the same checkpoint. Editing that summary does not advance it.
A duplicate keeps the summary marker without a new cutoff. Deleting the most recent summary
falls back to the latest remaining checkpoint; there is no separate hidden checkpoint.

`src/db/summaries.ts` stages all selected media using the recorder’s clip-copy routine, then
commits the new draft, beats, transcripts and cutoff in one SQLite transaction. Missing source
videos, a failed copy or a failed transaction reject the entire collection and clean up the
copies; the previous checkpoint remains. Killing the app while staging may leave unreferenced
files, but cannot leave a partial summary or advance its checkpoint. As with other media,
unreferenced files are preserved for recovery rather than removed by a general sweep.

These schema columns travel automatically in `.pulse` project transfers and library backups.
Imported summary checkpoints participate in the restored library’s next collection.
The first-pass request is tracked in [#331](https://github.com/mieweb/pulse/issues/331);
native UI checks and screenshots are in the [Summary verification record](../screenshots/validation/summary/README.md).

### Stand-up projects

Use **+ → Choose a tutor → Stand-up** to collect opening hooks. Choose projects or
dates for the first collection. Preview the edited hooks, select them and use the
arrow buttons to order them. **Create stand-up** opens the collected draft in the
recorder so you can add a blocker or request for help. If no hooks match, choose
**Record a stand-up instead**. This starts an empty draft without advancing either
collection cutoff. A stand-up is never a source for another stand-up.

A project contributes at most one hook. Check its opening before filtering by date.
A single beat up to 10 seconds qualifies automatically. For a multi-beat project, explicitly
designate the opening beat. Stand-ups still require a hook of at most 10 seconds after edits
and frame holds. Trim or split a longer beat before marking it for a stand-up.

Stand-ups store `isSummary` and `tutorFormat = 'stand-up'`. **Since last stand-up**
uses the latest saved cutoff for that format. **Since last summary** ignores stand-ups.
Both use the beat’s original addition date, so designating an older beat later keeps
its date. Choose the project directly to include an older hook.

Copy the reviewed footage, edits, captions and narration into the new draft. Apply each
project’s source audio mute to its copied hook, leaving narration and other hooks independent. Place
each copied narration window on its own hook so it follows later moves. The copied
beat’s `sourceDraftId` and `sourceSegmentId` identify the original on this device.
Opening it depends on that project still being available. Playback uses the copy
even after the original disappears.

## AI timeline edits

**Apply to this project** stores all the kept ranges in the active draft and records one persistent editor Undo step. A stale source or an edit too large to undo fails before committing. **Create edited copy** saves a separate draft with its own media and timeline. [AI edit workflow](ai-editing.md) · [Project cut writer](../src/db/project-cut.ts) · [Undo and Redo tests](../src/features/ai-edit/apply-project-cut.test.ts) · [Undo retention](#undo-retention)

## Voiceover takes

The editor’s **+ → Narrate** action stores narration as independent draft-level audio takes with source
trims. Migration `0023`, whole-take Undo, full-draft transfer
and recovery behavior are described in [voiceover.md](voiceover.md). Migration `0027` binds whole recordings, including any source hidden by a
later correction, to the original beats’ picture windows. Split descendants share their beat’s
identity. Copies of selected video clips start independently, while full-draft duplication and
transfer preserve the narration attachments.

Migration `0036` adds a `muted` flag to each narration take. Video mutes live in each clip’s
edit settings. [The conversion](../src/db/individual-mutes.ts) applies old track mutes to
existing items, including recoverable Undo and Redo media and recordings hidden by corrections.
It clears the old switches in the same transaction. Launch retries any pending conversion.
Importing an older project or restoring a backup runs the same conversion. New recordings and
ordinary imports start unmuted.

Migration `0037` adds a nullable `recording_id` to narration takes. Edited copies preserve
the link between pieces of one recording through subsequent cuts, duplication and transfer.
Muting a piece updates its siblings in the same draft, including pieces hidden by corrections.
Redo picks up the current mute from any surviving sibling. Existing rows stay independent
because separate recordings can share a filename. Projects omit unset recording IDs. A project
carrying linked pieces or a new library backup needs a reader with migration `0037`.

Migration `0025` gives older takes their original 1× playback speed. A take keeps its recognized
words and caption edits in source time. Speed and trim affect where those words land in the draft.
A correction writes the new take and the older take’s shorter source window in one transaction.
The new row records the older take’s draft-local sequence and prior trim end. Replacing from the
start can hide the whole older take; its row, words and original audio remain available to Undo,
duplication and transfer.

Undo can also remove a recording from the middle of a series of corrections. If A was corrected
by B and B by C, undoing B restores A up to C’s correction point, provided A reaches that point.
C keeps its own audio, words and timeline position. Redo restores B and the original correction
links and trims. These changes commit together.

Migration `0026` adds a nullable take name. Existing recordings use their stored recording
sequence for the default label. Saving a name only updates the label. It travels with
the recording through whole-take Undo and Redo, full-draft copies, and project transfer.

## Launch and recovery

`openLibrary` (`src/db/snapshots.ts`) runs as `src/db/client.ts` loads, before migrations. Nothing
in it may stop the app from starting: every step that can fail is caught, and an unexpected
failure shows the recovery screen over an in-memory database without touching the files.

```mermaid
flowchart TD
  open[Open pulse.db] --> staged{Staged restore?}
  staged -- yes --> apply[Copy the staged database in, then move its deferred files into place]
  apply -- fails --> keep[Keep the library as it was; set the staged database aside; say so]
  staged -- no --> check
  apply --> check
  keep --> check{Passes quick_check, and has a schema or no usable snapshot exists?}
  check -- yes --> snap{Schema changed or newest snapshot older than a day?}
  check -- no --> usable{A snapshot passes quick_check and has a schema?}
  usable -- no --> fail[Recovery screen: nothing migrated or deleted]
  usable -- yes --> aside[Move damaged files to SQLite/backups/damaged-time-pulse.db] --> restore[Restore the snapshot into a fresh database] --> snap
  snap -- yes --> take[Snapshot to SQLite/backups/pulse-time.db, keep the newest three; a failure is only logged] --> migrate[Drizzle migrations, data migrations]
  snap -- no --> migrate
```

- **Snapshots** use expo-sqlite's `backupDatabaseSync` (SQLite's online backup API). Each is written
  as `pulse-<time>.db.part` and renamed when complete.
- **An empty database** passes `quick_check`. That's what an interrupted recovery leaves, so an
  empty database counts as damaged while a usable snapshot exists. A new install has none.

## Media

`referencedMediaPaths` (`src/db/media-refs.ts`) is the one list of files the library needs: stored
paths, derived ones (thumbnails, edited thumbnails, covers, `export.mp4`; see
`src/utils/media-paths.ts`), and the clip files that transcripts and caption edits were timed against.
It decides what goes into a `.pulse` file, and protects referenced files from the RNVT leftover
sweep. Explicit clip edits/deletions and discarded Undo/Redo steps remove obsolete media only
after checking the live rows, saved Undo/Redo stacks and active history holds; split siblings can
share a file. Files explicitly retained for history are recorded for cleanup on a later launch,
which preserves those still referenced by a saved stack. Draft deletion and, in PulseKit,
[retirement](#retirement-receipt-driven-deletion) remove only unreferenced files in that draft's
folder: another draft can still use its sources in live rows or saved Redo. Active Undo operations
and archives also hold their captured paths. A named deletion journals protected files for a
precise cleanup retry after their last owner releases them. There is
no general deletion sweep for files lacking a row: a damaged, empty or restored database must not
cause videos to be deleted.

## `.pulse` files

| | Draft transfer | Library backup |
|---|---|---|
| Contents | `project.json`: every row and column of the chosen drafts, built from `schema.ts` (`src/db/project.ts`), plus their media, each listed with its archive entry, size and MD5 | `pulse.db` (via the backup API), `manifest.json` (each file's library path, archive entry, size and MD5), and exactly the files the database references, except each draft's `export.mp4` |
| Import | copy with new ids (`unpack-project.ts`); a file two copies share is moved once and copied for the other; v1 bundles still go to the v1 importer | exact restore, staged for the next launch, then migrated (`library-backup.ts`) |
| Zip | native both ways (`react-native-zip-archive`; `native-zip.ts` writes): flat, each file under its base name; a second file with a taken name (a duplicated draft keeps a shared original's) goes in as a renamed copy. Import unzips beside `drafts/`, checks sizes and MD5s, then moves each file into place. Draft files from before entry names (`media/<path>`) still import | (same) |
| Out | the share sheet; on Android also **Save to device** (`save-to-device.ts`): the system folder picker first, then a new `application/octet-stream` document in that folder (so the provider keeps the `.pulse` name), copied from the cache in 4 MiB pieces. A partial copy is deleted, and the cache copy is deleted either way | (same) |

**Export coverage.** A selected-draft export checks the columns of drafts, segments, draft and
clip transcripts, and voiceover takes. It also stops if an unrecognized table has a foreign key
to one of these tables or one of them references it. This protects project data that the exporter
doesn't yet know how to carry. Unrelated tables, library settings, upload destinations and
[device-local tables](#local-tables) stay outside the selection. The same rule applies to a
PulseKit file-mode project.

Selected drafts also export from libraries opened by the endpoint-manager preview. The preview’s
Vault registrations, grants and pending disconnects stay outside the draft file. Its later build
used migration number 0035 for those tables. On launch, Pulse checks the migration history and
adds any missing beat stabilization columns from main’s 0035, including after an intervening
build applied 0036 or 0037.

The whole-library `project.json` check still covers every application table and column. Library
backups use the separate SQLite copy and manifest path described above.

In a v2 `project.json`, `tables.segments[].spotlights` holds the ordered overlay array as JSON
text. A fixed Spotlight stores its shape, position and source-time interval. A followed Spotlight
also carries its `follow` path, confidence samples and analyzed interval. New documents omit an
unset overlay field. Portable Undo and Redo use the receipt kind `spotlight` and
the same `spotlights` field on captured segment rows. The file-mode PulseKit project uses this
format too.

Import also reads the earlier `callouts` field and `callout` receipts. If a row contains both
fields, import keeps `spotlights` order followed by IDs found only in `callouts`. It accepts
identical definitions of an ID once and rejects conflicting definitions before copying any
draft. Shape data, IDs, timing and packed paths carry through unchanged. Builds that only know
the legacy names cannot open a document carrying the new field or receipt. Full-library backups
carry the SQLite database with its existing `callouts` column and Undo format.

**Integrity and safety**, checked before anything in the library is touched:
- Each file's MD5 is computed natively (`File.info({ md5: true })`) and checked on import.
- A draft file's child rows must have their parent in the file.
- A backup's manifest paths must stay under `drafts/` and be unique, and each entry must be a plain, unique name in the archive.
- The restored database's draft and clip ids and its stored paths must stay under `drafts/` too
  (`assertSafeLibrary`).
- A throwaway copy of the restored database is migrated, and must then hold this build's whole
  schema (`assertCurrentSchema`).
- Upload destinations are never restored: their tokens stay in this phone's secure store, keyed by
  id, so a backup must not pair one with another server.
- Migration 0028 binds a standalone project's native return address to its draft. The claimed upload's
  `upload_ref`, server and completion status determine whether Export offers the native return.
  Draft copies, draft transfers and library backups clear this device-local permission. See
  [native return registration](native-return.md).
- A draft's captions-off choice (the embed's Captions switch) is on its row, `drafts.captions_off`
  (migration 0030 moved it there from the `captions.off:<id>` setting, which is still written for
  an older PulseKit but no longer read). Duplicate, a `.pulse` copy and the embed's file-mode
  project carry it, and write the setting beside it. A document names `captionsOff` only for a draft whose captions are off, so a
  Pulse from before 0030 still imports drafts with captions on, and refuses one with them off as
  newer instead of turning its captions back on. A draft row without it imports with captions on.
- The `settings` row `editor.playbackRate` stores the shared preview speed as a decimal from
  0.5 to 3 with up to two fractional digits. Missing or invalid values default to 1×.
  This preference travels with a library backup. It leaves individual drafts, clip speed
  edits and export signatures unchanged. The temporary full-screen hold never writes it.
- Recorder stabilization preferences travel with the `settings` table. New choices use
  `camera.stabilization.v2`. When there is no valid choice under that key, Pulse can read enabled
  modes from the older `camera.stabilization` row. Older versions saved `off` even on first open,
  so Pulse uses the new default for those rows, including when restoring a backup.
- Only one restore waits at a time.

**Exports:** a draft's `export.mp4` is the one file rewritten in place, so:
- library backups leave it out and clear the copy's export signatures, so a restored draft merges
  its export again;
- going back to a snapshot also clears the signatures, since a newer export may be on disk.

Draft and library archives hold their exact captured source set before hashing yields to the UI,
through completion of native ZIP creation. Concurrent history eviction or draft deletion cannot
remove those files. Cover generation, including Reset, writes a fresh revision rather than
overwriting a thumbnail already captured by an archive. Deferred explicit deletion candidates
are retried by the launch cleanup journal; unrelated recovery files are never swept.

**Restore order**
1. The current library is snapshotted. From the recovery screen, where there's no sound library,
   it isn't; the damaged database is set aside at the next launch instead.
2. Files new to the phone move into place.
3. Files that differ from one already here wait in `Documents/.pulse-pending-media/`.
4. On the next launch, they are applied together with the database (only once a marker shows the
   database went in), so old rows never point at a restored file.
5. If a file can't be moved after the database went in, the library is held behind a message until
   a later launch finishes the move. The restore is never half undone.
6. After the media moves, Pulse renames the restore marker to `.pulse-pending-documents`,
   even when the backup needs no replacement files. Before scanning drafts, the standalone
   app moves the previous private documents to `previous-libraries/`. If neither revision
   can be verified, the entire folder moves there with its media and any room updates.
   A verified shared revision, including a read-only recovery copy, keeps its folder and ID.
   Pulse clears the marker after the moves finish. An interrupted launch resumes this step
   before it can rediscover drafts excluded from the backup.

**Free space and versions:**
- Export, import and restore check `Paths.availableDiskSpace` and refuse before writing anything.
- Each export builds its file in its own folder under `Caches/pulse-exports/`
  (`workspace.ts`), so a backup and a draft export never clear each other's files.
- Pulse refuses backups from a newer schema. For backups that predate `local_settings`
  (migration 0020), it stages the validated, migrated database so the receiving phone can
  keep its pending receipts during the swap. Other older backups migrate after the swap.

## Namespaces (PulseKit)

Each signed-in person in a host app gets a namespace: `<hostId>-<16 hex>`, where the hex is the
start of SHA-256 over the server origin and the user id (`PulseKitAccounts.swift`; Node computes the
same values in `embed/native/ios/namespace-vectors.json`). The host's `setAccount` picks it; the
facade creates the folders before Pulse's JavaScript starts, and hands their paths to
`setStorageRoots` (`src/utils/storage-root.ts`) as the runtime's initial props.

```
Library/PulseKit/<ns>/            documents root: SQLite/pulse.db, drafts/, results/,
                                  catalog.json, account.json, logs/pulse.log
Library/Caches/PulseKit/<ns>/     caches root
Library/PulseKit/.shared/models/  captions models, shared by every namespace
```

- **One namespace per runtime.** The storage roots and the open database are fixed for the life of
  Pulse's React Native runtime. `setAccount` for another person after the runtime started answers
  `restart_required`; the facade's own reads switch to the new namespace at once, so a shared phone
  never shows the last person's drafts.
- **Backups and file protection.** `Library/PulseKit` is excluded from iCloud and device backups.
  Every folder and file in it is `NSFileProtectionCompleteUntilFirstUserAuthentication`, whatever
  the host's default, so a background upload can read a video with the phone locked.
- **The facade never opens SQLite.** It reads `catalog.json`, `results/` and `account.json`, which
  Pulse's JavaScript writes, and `npm run check:embed` fails on `sqlite3_open` in native code.
- **Purge** (`purge({ namespace })`) deletes a namespace's two folders. If the runtime has that
  library open, the facade first asks Pulse's JavaScript to close it (`releaseLibrary`) and starts a
  fresh runtime for whatever comes next. Release pauses uploads, waits for every upload pass
  (including one awaiting a host reply), then flushes edits and Undo checkpoints before closing
  SQLite. A failed checkpoint leaves the library open for retry. The shared models go only with
  the last namespace.
- **PR1's `<hostId>-local`** (the single namespace before accounts) is never adopted into an
  account. It is deleted when empty, and otherwise listed by `listNamespaces` for the host to purge.

### `catalog.json`

The facade answers `listDrafts`, `getDraft`, `countDrafts` and `usage` from `catalog.json`, without
starting Pulse. Pulse's embedded runtime writes it (`src/features/drafts/catalog-writer.ts`) at boot
and 250 ms after a change to a table it is projected from: drafts, clips, transcripts, jobs,
receipts and the settings that decide `ready` and `hasCaptions`. Only the embedded runtime writes
it; the Pulse app has none.

Each write goes to `catalog.json.part` and is then moved over `catalog.json`. expo-file-system's
move deletes the target first, so in that gap, or after a kill inside it, the `.part` is the only
whole catalog: the reader takes `catalog.json`, else the `.part`, and the next write moves a whole
`.part` back into place before it starts. The rule is `readCatalogFile` in
`src/features/drafts/catalog-filter.ts`, and the Swift reader passes the same vectors
(`src/features/drafts/__vectors__/catalog.json`).

## Host context on drafts

Migration 0020 gives each draft the host place it was recorded for: `context_key` (indexed),
`context_label`, `context_json` and `upload_type_json`, plus `created_via` (`app` or `host`),
`host_confirmed_at` and `sent_at`. `src/db/host-context.ts` checks a context before it is stored:
the key at most 128 characters, the label at most 120, each JSON column at most 8 KB.

- A `.pulse` draft file carries `created_via` but not the place, the confirm or the Send time:
  a draft opened on another phone, or duplicated, is a plain draft again.
- A draft whose Send was confirmed by the host (a clock type, `host_confirmed_at` set) can't be
  moved to another place: `setDraftContext` answers `draft.locked` with reason `clock_bound`.

## Local tables

`upload_jobs`, `upload_receipts` and `local_settings` belong to this phone (`LOCAL_TABLES` in
`src/db/project.ts`):

| Table             | Holds                                                                                                                              | Restore                        |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `upload_jobs`     | One row per sent draft that hasn't retired: the outbox. Cascades with its draft.                                                   | Goes with the replaced drafts. |
| `upload_receipts` | A retired draft's name, place, outcome and dates, for 7 days. No media.                                                            | Kept.                          |
| `local_settings`  | Installation ID, collaborator name, Wi-Fi-only uploads, camera, screen and Mac take receipts, publish reservations, playback link slot and local reply index. | Kept.                          |

- No `.pulse` file or library backup carries them, and an import that names one is refused as
  damaged. A backup restored on another phone must not give two phones one installation id, or
  send the first phone's uploads again.
- The whole-library schema check covers their columns. Selected drafts skip these tables even
  when a local row references a draft, as an outbox job does.

## Standalone publishing

Before reserving an anonymous upload, Pulse prepares the files for the selected Vault. A Vault that advertises `singleFileMp4` receives the self-contained published MP4. Other Vaults receive the rendered video, beat manifest, captions when available and poster frame. For the public Vault, Pulse checks the total bytes it will send against 10 MiB. The draft stays locked to those files during transfer. If the renderer returned a temporary file, Pulse copies that exact render into the draft’s send directory.

If the selected pairing changes during preparation, Pulse unlocks the draft and asks for a fresh link. If the Keychain is locked, Pulse keeps the unclaimed journal until a later launch can remove the credential and journal together. The abandoned upload never starts.

The device keeps the selected Vault, artifact IDs, part paths, byte counts, completed parts and TUS resource URLs in `local_settings`. The upload token lives in SecureStore. Before saving a new TUS address, Pulse checks the Vault origin and rejects embedded credentials. An opaque token can legitimately match the configured server address or the fixed `/upload/` route. After an interruption, Pulse reconciles the reservation with the draft and asks the same server for its byte offset. A successful TUS create whose response was lost may need the Vault’s idle reclaim interval before the same artifact can restart. A retry after the video landed can finish by requesting only the read-only playback link.

If a Vault stops accepting the saved format, HTTP 415 ends the attempt. Pulse clears the transfer and unlocks the draft, including when resuming after a restart. The user can publish to another Vault. Pulse never changes formats or destinations on its own.

Pulse saves each completed delivery’s playback URL and Huddle return in SecureStore when available. On republish, it writes the receipt to a second slot and selects that slot in the SQLite transaction that marks the upload complete. A failed or cancelled attempt leaves the previous playback link available after relaunch.

A token-protected legacy Vault can accept the video without offering playback links. A newer paired Vault can also keep the video private by returning HTTP 403 on the view-link request. Pulse records the private delivery as complete, clears the previous playback action from Home and Export, and offers the return to the originating Huddle when supplied. If secure storage is unavailable when a legacy upload finishes, the video stays delivered and the prior playback link stays cleared after relaunch. On launch, Pulse also discards a saved artifact URL from an older build if the completed delivery names a different Vault or artifact. A temporary view-link failure keeps the transfer available for Retry without sending the video again.

Cancel releases the local draft and records its pending TUS deletions in the same transaction. If a create request is still in flight, Pulse keeps the cleanup record and owner credential until the request settles. It records any late TUS Location before requesting deletion. After a network interruption or a temporarily locked Keychain, a later launch uses the saved credential to finish cleanup. If the create response never reaches the phone, removal depends on the Vault’s retention policy for abandoned uploads. A Vault can still count a cancelled upload once its first artifact has started. Publishing never retires the editable source. The project and library transfer formats exclude these device-local credentials and reservations.

### Published playback links

**Player** uses the saved Vault URL. The native player streams the video and separately reads up to the first 1 MiB for the published MP4’s XMP beat markers. An unreadable or incomplete chapter list leaves the normal player controls available. The bundled [format example](../pages/mp4-format.html) uses the same player with its own local chapter list. Both reuse the [editor’s full-screen controls](../src/features/editor/full-screen-controls.tsx). The [movie transport](../src/shell/standalone/movie-transport.ts) maps streaming playback to the editor’s playhead, gestures and beat jumps.

**Reply** pauses the original and [decodes one frame](../src/shell/standalone/create-frame-reply.ts) at the selected time. The existing photo importer creates a new personal draft with a still that can grow with narration. The player retains its place beneath the editor. The original video is never imported into the draft. The decoder can request media ranges from the server.

The thread overlay combines the source beats, this device’s drafts and shared replies from the public Vault. Creating a reply records `watchReply.<draftId>` in `local_settings` in the same transaction as the new draft. The player keeps this storage key so existing reply drafts remain accessible. The value holds the Vault origin and artifact path, or a fixed name for the example, followed by the original playhead in milliseconds. It excludes the query, fragment and credentials. A refreshed link to the same artifact finds the same drafts. Empty drafts are hidden and deleting a draft removes its index entry. Project transfers and backups include the ordinary reply media and edits. The index stays on the device. The public [thread client](../src/features/upload/core/video-replies.ts) keeps an authorized original’s view credential in memory while the player remains mounted under the editor. Closing the player releases that credential. Reopen the original link and play the local draft from its thread to continue a reply.

**Post reply** requires the matching original in the player, the public anonymous destination and the Vault’s `videoReplies` capability. The app sends the original view token in an Authorization header only to that video’s reply endpoint. It verifies that the new reservation names the same parent and timestamp before uploading. The existing journal and SecureStore resume only the new video’s upload. The server keeps the association across retries and lists the video when its owner requests a playback link after upload. **Publish separately** uses the normal reservation without any parent credentials or association. The example, private destinations and paired tickets keep the existing publishing flow.

The server lists direct replies in pages of up to 50. Each child has its own access scope. Opening it streams that video and leaves the previous player paused at the reply’s timestamp. If loading an earlier page times out or the service is temporarily unavailable, **Retry loading earlier replies** requests that same page. Already loaded replies stay in memory. A refresh or return to the player reloads the thread from the beginning. A matching uploaded draft appears once while its shared copy is available. Denied access or a disabled thread clears shared replies and stops new reply reservations. Existing media links remain subject to their normal expiry, and local reply drafts are still available.

When a Vault returns a valid `Pulse-Preview` header with a view link, Pulse saves the preview ID alongside the playback URL in SecureStore. Share and Copy use the issuing Vault’s HTTPS page at `/previews/{previewId}#id=…&token=…`. The initial page and its Open Graph JPEG are accessible to anyone with the preview path. The playback token stays in the fragment. A messaging service can cache the image after the link expires. Player continues to use the direct video URL.

Without a preview ID, for a public PulseVault view link the app checks the bare `https://mieweb.github.io/pulse/watch` page before sharing or copying a link. It caches a successful HTML response for the session. If the page is unavailable or the check times out, the app shares the original Vault URL. Other Vaults always keep their own URLs and skip the check.

A public playback link carries the artifact UUID and read-only token in `#id=…&token=…`. The fragment stays out of the Pages request. The [browser player](../pages/player.html) and [native handler](../src/features/upload/pairing/player-link.ts) accept only that format and construct playback URLs on the public Vault. When delivered to Pulse, both HTTPS paths (`/pulse/watch` and `/pulse/player`) and both app links (`pulsecam:///watch` and `pulsecam:///player`) open the same `/player` route. The app passes a temporary request number to the player so navigation history contains no token. Opening the link neither pairs a Vault nor imports a draft.

Use `/pulse/watch` when the recipient’s app version is unknown. Pulse shares this path for compatibility. On Android, `/pulse/player` requires an updated Pulse app. Older versions already claim the entire `/pulse/` prefix for verified App Links, so they can intercept the new link without playing the video or opening the browser.

On iOS, the [host’s association file](https://mieweb.github.io/.well-known/apple-app-site-association) covers `/pulse/watch*` for playback. Tapping `https://mieweb.github.io/pulse/player` opens the browser even when Pulse is installed. The new URL returns HTTP 404 until the [updated Pages site](../.github/workflows/deploy-pages.yml) is deployed. After deployment, both paths serve the same browser player. Viewers can play the video there or tap **Open in Pulse Camera**, which passes the same fragment to `pulsecam:///watch`.

## Upload outbox (PulseKit)

An embedded draft's upload state is its `upload_jobs` row and nothing else (the Pulse app keeps
using `drafts.upload_status`). Every change is an event decided by the pure `nextJobState` and
written with the draft's `sent_at` / `host_confirmed_at` in one synchronous transaction
(`src/features/upload/core/outbox.ts`). The job loop (`runner.ts`) and the host's commands send the
events.

```mermaid
stateDiagram-v2
  direction LR
  [*] --> preparing: Send
  preparing --> queued: merged, files written (host confirmed, for confirmSend types)
  preparing --> [*]: confirm failed, or over maxBytes
  preparing --> failed: merge failed
  queued --> uploading: host gave a target
  queued --> delivering: server already has the video (a resend after a kill)
  uploading --> queued: network or server error (backoff 5 s doubling, at most 15 min)
  uploading --> delivering: video bytes landed
  queued --> needs_credentials: host silent 20 s, signed out, or token expired
  uploading --> needs_credentials: host silent 20 s, signed out, or token expired
  needs_credentials --> queued: resume
  queued --> failed: destination.gone, upload.refused, upload.too_large
  uploading --> failed: destination.gone, upload.refused, upload.too_large
  delivering --> Retired: the host's outcome (done or kept)
  queued --> [*]: cancel, rename, edit, Move to, delete
  uploading --> [*]: cancel
  needs_credentials --> [*]: cancel, rename, edit, Move to, delete
  failed --> preparing: Send again
  failed --> [*]: cancel, rename, edit, Move to, delete
```

- **Keys.** `draftKey` is `<installationId>:<draftId>`, the same for every Send of the draft.
  `clientKey` adds the first 16 hex of SHA-256 over the merged signature and the captions (clip
  caption edits, position, the switch), plus the saved description, beat titles and exact stored
  title card selection when present. Projects without a card keep their previous key.
  Changes to published fields produce a new Send identity. Renaming the project retains its cut key.
  The server cancels an older `clientKey` with the same `draftKey`.
- **The lock.** While a job is `preparing`, `uploading` or `delivering`, a rename, an edit (caption
  words and position included), Move to and Delete refuse with `draft.locked` (`cancelUpload` still works while `uploading`). On a
  `queued`, `needs_credentials` or `failed` job they first take the job out (`cancelJob`): the
  host's target is released and the job's TUS uploads are deleted.
- **What a Send freezes.** The merged signature, and the send files under `drafts/<id>/send/`
  (captions, beat manifest and thumbnail), plus the public metadata and caption cues as of Send.
  An explicit card freezes its JPEG in `thumbnail.jpg` and sets `hasTitleCard` on the video
  part in `upload_jobs.parts_json`.
  Only that flag allows the packer to embed the thumbnail as MP4 artwork. Without a card, a
  separate thumbnail may come from the final render. Pulse skips it if that fails because a
  cached source thumbnail could reveal trimmed or cropped content.
  The host supplies its endpoint after the Send is queued. Before its first TUS create, the
  runner persists the negotiated format. A single-file endpoint receives the published MP4.
  For a legacy endpoint, `publication.mode` is `cover` when an author chose a card. The MP4
  includes that same JPEG and the thumbnail also travels as a separate part. The runner records
  the packed file's path and size. Retrying the packing step removes abandoned working files and
  reuses the completed MP4 if present. A resumed transfer sends the same bytes. A fresh artifact
  or changed endpoint negotiates again. Jobs already queued by older builds retain their original parts.
- **Tokens stay in memory.** A job stores the token's expiry, never the token. After a relaunch the
  loop asks the host again (`refreshUploadToken`).
- **The launch rule** runs at boot and on `resumeOutbox`: a Send stopped while `preparing` never
  happened (its job is removed); unfinished retirements are finished; background PATCHes iOS kept
  running are waited for; then each job asks PulseVault's status route before it HEADs and resumes.
  A job whose namespace isn't the signed-in one doesn't run.

## Retirement: receipt-driven deletion

A sent draft's media is deleted only after PulseVault's status route reports the host's outcome
(`done`, or `kept` in the person's library). The draft then becomes a receipt
(`src/features/upload/core/retire.ts`):

```mermaid
flowchart TD
  outcome[Status route reports done or kept] --> tx[One transaction: insert the receipt, delete the draft; the cascade takes its clips, transcripts and job]
  tx --> folder[Delete unreferenced files in drafts/id/]
  folder -- deleted --> mark[Receipt records media_deleted_at]
  folder -- shared files remain, deletion fails or app is killed --> launch[Next launch: retry every receipt without media_deleted_at]
  launch --> folder
  mark --> expire[After 7 days the receipt is deleted]
```

- Nothing deletes a folder that no receipt names, and nothing retires a draft before the host has
  the video. A kill between the transaction and the folder is finished at the next launch.
  Shared sources and active archive/Undo holds keep cleanup pending until those references are
  gone; `media_deleted_at` is recorded only when the folder is completely removed.
- In `uploadMode: 'file'`, the host's `retireDraft` retires the draft the same way, with outcome
  `done`, as soon as it asks; in `'pulse'` mode it is only a hint, and the status route decides.
- `dismissReceipt` stops a `kept` receipt counting for attention; it doesn't shorten its 7 days.

## A library a newer PulseKit migrated

PulseKit may meet a library that a newer PulseKit already migrated (a host downgraded its
plugin). In the embed, Pulse then runs no migrations and no housekeeping on it
(`guardNewerSchema`, `src/db/client.ts`): it still lists, sends and deletes, while every write that
creates or edits a draft rejects with `storage.newer_schema`. The catalog says `readOnly`. The Pulse
app is unchanged: it refuses a newer backup and migrates an older one.

### Stabilized beats

Applying stabilization stores the rendered clip, its original input video reference, and a versioned recipe in the selected timeline slot. The replacement and its Undo receipt commit together. A full-source render shares the original media clock, so the beat retains its trim, speed and other edits. Reopening reads the recipe and restabilizes from the retained input. For earlier recipes the editor reconstructs the edited input first. Remove stabilization restores the original picture. Adding a separate beat is available under More options. The
record includes the originating draft and beat IDs, source edits, render options,
reference times, normalized tracking points, mode, strength, zoom, algorithm name
and version, and tracking statistics. Each landmark reports the number of samples
and locks and the mean and minimum confidence among locked samples. Confidence is
a matcher score. A landmark with no locks has no confidence average.

Tracking uses the beat's trim on the original media clock. The full-length render
holds the first and last crops outside the analyzed interval. Both replacement and
separate-copy covers use the beat's trimmed first frame, crop, rotation and flip.

Since version 8, recipes keep a compact `cropPath` alongside the zoom. Preview and export
use it to place Follow targets from the retained source onto the stabilized picture
before applying the beat's own edits. For a new target on a stabilized beat, Pulse
tracks the rendered video and maps the measurements back to the original source.
This keeps the original samples intact through
restabilization, removal and Undo, even without optional tracking details.
Older renders without a crop path cannot identify which picture a Follow target
was tracked against. Switch those spotlights to **Stay fixed** before changing
or removing that stabilization. Saving tracking details leaves the picture and
Follow paths intact, so it works without switching to **Stay fixed**.

**Save tracking details to beat** adds a versioned trackingDetails record to the recipe. It includes timestamped landmark positions, confidence and lock flags, matcher reference coordinates, available scene motion, crop transforms and confidence bins. The record identifies the measurement algorithm and whether the measurements were recalculated. Reference pictures are sampled from the retained source. Reopening the beat uses the saved measurements.

Before saving tracking details, Pulse checks that the 2 MiB history limit can
accommodate Undo and Redo for the current beat and its next picture replacement.
The save updates the beat and all matching copies of its recipe in Undo and Redo
in one transaction. Saving after Undo therefore survives Redo and a later Undo,
even after the editor closes.
If the details would exceed that limit, the beat and its history stay unchanged.

Project exports and library backups containing stabilized beats include a readable
`pulse.yaml`. Its `sourceVideo` names the original media entry in the archive.
The project document or backup database carries the same provenance for restore.
A stabilized beat retains its input even after the original beat is removed.
Older stabilized renders without a recorded recipe have no provenance to export.

Algorithm version 3 averages tracked positions over a centered window of up to
100 ms on either side. The window stays inside each continuous run of locked
samples. This reduces sudden crop movement from noisy matches during a pan.
