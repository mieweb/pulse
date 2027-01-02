# One-handed navigation

[Issue #310](https://github.com/mieweb/pulse/issues/310) tracks the goal: complete a mobile flow
with the thumb of the hand holding the phone, including returning or dismissing each screen.
Required app-owned actions belong in the lower half, with a usable path for either hand. A bottom
row alone does not establish that its opposite edge is reachable. The development rule is in
[AGENTS.md](../AGENTS.md#one-handed-phone-use); the [PR template](../.github/pull_request_template.md)
requires applicability, flow evidence and reviewed exceptions.

## Getting Pulse on other devices

From Home, open **About → Get Pulse on other devices**. The link opens the
[downloads page](https://mieweb.github.io/pulse/download/) in the system browser. The link and
**Close** stay centered at the bottom of About while you scroll. Return from the browser to
resume About, then use **Close** to return to Home.

An iPhone 17e simulator running iOS 27.3 opened the downloads URL in Safari and returned to About,
then Home, at both text sizes. The accessibility tree identified the link by its visible label.
Its touch target measured 342 × 45 points at the default size and 342 × 89 points at
Accessibility Extra Large.

[Before](../screenshots/validation/pulse-downloads/ios/before.png) ·
[After](../screenshots/validation/pulse-downloads/ios/after.png) ·
[Large text](../screenshots/validation/pulse-downloads/ios/large.png)

On an Android 16 emulator, taps on both sides of the link opened Chrome. Back returned to About
and the bottom **Close** returned to Home. We checked this flow at 100%, 150% and 200% text size.
Chrome showed its first-run screen, so we checked the page separately in a browser.

[Before](../screenshots/validation/pulse-downloads/android/before.png) ·
[After](../screenshots/validation/pulse-downloads/android/after.png) ·
[150% text](../screenshots/validation/pulse-downloads/android/large.png)

Pulse claims only pairing and playback URLs on Android. The emulator's package manager matched
those paths and excluded the downloads page. For an existing local build, run
`npx expo prebuild --platform android --no-install` and rebuild to pick up the new intent filter.

The upper About entry on Home remains in the [library audit](#audit-baseline-and-inventory).
The browser owns its return controls. Physical reach with each hand, smaller phones, RTL,
spoken VoiceOver and TalkBack, and the browser-unavailable message remain unverified.

## Reading release notes

Open **About → Release notes**. Tap a numbered GitHub link for details about that change.
**Release history** is a full-width button below the current notes. Both sheets keep a centered
**Close** button at the bottom while scrolling. About’s upper Close scrolls with the header to
keep it clear of the text. The system handles opening links and returning from the browser.

On an iPhone 17 simulator running iOS 27.3, the links for #468 and #458 opened the corresponding
GitHub pages in Safari. Returning to Pulse kept the current sheet open. At the default text size
and Accessibility Extra Large, the Release history button scrolled into the lower half and Close
returned to About, then Home. The accessibility tree identified each link by its PR number and
GitHub destination.

[About before](../screenshots/validation/release-notes-3.2.0/about-before.png) ·
[About after](../screenshots/validation/release-notes-3.2.0/about-after.png) ·
[History before](../screenshots/validation/release-notes-3.2.0/history-before.png) ·
[History after](../screenshots/validation/release-notes-3.2.0/history-after.png) ·
[Large text navigation](../screenshots/validation/release-notes-3.2.0/about-large.png) ·
[Large text links](../screenshots/validation/release-notes-3.2.0/history-large.png)

The upper About entry on Home remains in the [library audit](#audit-baseline-and-inventory).
Physical reach with each hand, smaller phones, RTL, spoken VoiceOver and TalkBack, Android
layout and the browser-unavailable error message remain unverified for this change.

## Pulse Tutor

[Walkthrough](pulse-tutor.md) · [iOS before and after, large text and outstanding checks](../screenshots/validation/pulse-tutor/README.md)

Use **+ → Blank project** to keep the shutter one choice away. **More → Record video**
provides the hands-free alternative. The recorder’s lesson opens above the bottom controls
and closes back to the same insert point. Tap **Hook** on the lower editor or clip toolbar
to move the whole beat at the playhead to the front. **Undo** restores the previous hook
and order. With coaching on, Export opens the picker for cuts over 20 seconds without a
marked opening. Adjust Start and Length with buttons. Confirm, go back or cancel below
the scrolling preview. Play and step through lessons with buttons. A wrong answer keeps
**Try again** and **Keep helping me** below the lesson. The stand-up picker has arrow
buttons for reordering, a bottom Create action and Back. Photos and permission dialogs
belong to iOS.

Tap the warning above the shutter to queue or cancel a lesson during a take.
After a hold, release the shutter and tap the warning within 10 seconds of saving.
In Cards and Tracks, tap the warning badge to open the lesson directly. The picture
below it still selects the beat. At low zoom a narrow track limits the target, so
switch to Cards for a full-size button. The preview and editor share **Close lesson**
at the bottom of the sheet.

Earlier iPhone 17 simulator checks covered layout and accessible controls at default
text size and the export prompt and picker at Accessibility Extra Large. An iPhone SE (3rd generation)
Simulator running iOS 27.3 with the 3.4.0 (92) release bundle also showed the first
capture prompt, all six release notes in the accessibility tree, the Tutor library,
the hook lesson and all five project choices at default size.

Home’s existing About entry is high on the screen. Some lesson and source rows also begin in the upper half of a
short list. Check reach from both hands, including the first row, the end buttons on
the editor toolbar, scrolling at large sizes and the existing About shortcut. These
items remain open. No physical reach, VoiceOver speech or Android result is implied.

## Choosing a title card

In Cards or Tracks, use Play and Pause or scrub to a picture. Tap **Title card** in the lower toolbar to pause and save the displayed frame immediately. Repeat to replace the card. **Undo** restores the previous choice.

Home shows the saved card on the project. The adjacent **Card options** button in the editor opens a bottom sheet with a large preview and the saved time or photo label. The preview and actions scroll together above **Cancel**. **Choose photo** opens the system picker. Review the image and tap **Use this photo** or **Cancel**. To remove a saved card, tap **Card options → Clear card**.

**Watch lesson** opens the four-beat example in the sheet. Play, step between beats or use **Back to title card** without changing the paused position. The same lesson opens from **About → Pulse Tutor → Choose a title card**. The sheet keeps the primary action and **Cancel** below the scrollable content. Paired actions stack when their labels need more space.

The [one-tap checks](../screenshots/validation/title-cards/README.md#one-tap-editor-checks) cover the lower toolbar, Card options, Hook and Undo on an iPhone 15 Pro simulator. We checked Tracks at default text size and Cards at default and Accessibility Extra Large. The system owns the photo picker, share sheet and browser. Physical reach with each hand, smaller screens, RTL, spoken VoiceOver and TalkBack remain unverified.

## Browse library

From Home, open **About**, scroll to **Backups & logs** and tap **Browse library**.
The full-width row sits below the backup actions. **Close** in the browser returns to Home.
The [library guide](persistence.md#browse-the-library) covers search, files and rescanning.

| Platform | Home before | Home now | Backups & logs |
| --- | --- | --- | --- |
| iPhone 17 simulator, iOS 26.0 | [Folder beside +](images/library-catalog/home-before-move.png) | [New project](images/library-catalog/home.png) | [Browse library](images/library-catalog/about.png) |
| Android 16 emulator | [Folder beside +](images/library-catalog/android-home-before.png) | [New project](images/library-catalog/android-home.png) | [Browse library](images/library-catalog/android-about.png) |

On iPhone, **On disk → Shared Pulses → Library** returned to the same tab.
The [second beat](images/library-catalog/browse.png) opened in the editor at 0:05.
Closing the editor returned to Home. On Android, system Back closed the browser.
The **+** button still opened New project.

The row remained in the lower half after scrolling to the end of About at default text size,
[Accessibility Extra Large on iPhone](images/library-catalog/about-large.png) and
[200% text on Android](images/library-catalog/android-about-large.png). It measured 354 × 47
points on iPhone at default size and 354 × 65 points with larger text. Both larger-text
checks opened the browser and closed it to Home.

The existing upper About button remains part of the library actions audit below.
Physical reach with either hand, spoken VoiceOver and TalkBack, and RTL remain unverified.

## Publishing to a Vault (#434)

From Export, the full-width **Publish** button opens a bottom sheet. The sheet names the server before it sends anything. **Next destination**, **Publish** and **Cancel** sit below the scrollable server details. A transfer has a full-width **Cancel upload** button and a paused transfer adds **Retry upload**. After completion, **Player** and **Share link** are available above Back. Paired destinations with a host return have a lower **More actions** button. The final share sheet belongs to the OS.

- The iPhone 17 Pro simulator (iOS 26.0, 402 × 874 points) exercised Export before and after the change. At standard text size the main commands spanned 370 points, with a centered 44-point Back. At maximum Dynamic Type the destination controls remained above the bottom safe area. Retry and Cancel were 370 points wide at y = 660 and 724. The accessibility tree named the selected server, confirmation, retry, cancel and share actions. [Before](images/publishing/before.jpg) · [Publish](images/publishing/publish.jpg) · [Maximum text picker](images/publishing/picker-large.jpg) · [Transfer in progress](images/publishing/progress.jpg) · [Quota at maximum text](images/publishing/quota-large.jpg) · [Playback and sharing](images/publishing/finished.jpg)
- A fresh installation with synthetic media showed the public Vault and its allowance. On that destination, Pulse blocked a 14.8 MB export before reserving a slot and offered trimming or choosing another Vault. A registered loopback instance of the public-host software handled the actual upload. Terminating Pulse after 2,097,152 video bytes and relaunching it resumed the same TUS URL at that offset and spent one slot. Exhausting the allowance produced a retry time. Cancelling released the draft. The iOS share sheet offered Copy and the resulting URL played H.264 video and AAC audio without an account.
- A pairing-required Vault stayed selected after refusal. Opening a signed Huddle-format ticket on the same simulator preselected its place. Delivery used the ticket’s existing artifact ID and reference. After a second publish hit a quota limit, cancelling and relaunching Pulse still allowed sharing the first delivery’s link. Both server tests used isolated Vaults. [Paired destination](images/publishing/huddle.jpg)
- On the integrated iPhone build, a protocol 2.9 Vault advertising `singleFileMp4` received one 4,032,662-byte `mp4-v1` artifact. In that earlier build, the playback action opened Safari and Share link opened the iOS share sheet. The anonymous playback response contained the uploaded bytes. Inspection confirmed H.264 video, AAC audio, two named chapters and both fixture captions.
- On an Android API 36 emulator, the public picker showed the allowance and confirmation controls. Publishing to a registered local Vault delivered the MP4, manifest and thumbnail, opened Android’s share chooser and produced an anonymously playable URL. The same emulator published a 1,056,128-byte single-file MP4 to a Vault advertising protocol 2.9. Its decoded audio matched the original render after removing a redundant AAC preroll packet. [Android picker](images/publishing/android-picker.jpg)
- After a quota pause and an app relaunch, the iPhone library marked the affected project **Upload paused**. Tapping it opened the pause reason and three full-width controls. **Close** preserved the transfer, **Retry upload** completed it using the original reservation, and **Cancel upload** removed the remote transfer and left the clip editable. At maximum Dynamic Type all three actions remained in the lower half. [Previous library row](images/publishing/library-before.jpg) · [Paused library row](images/publishing/library-paused.jpg) · [Retry controls at maximum text](images/publishing/library-retry-large.jpg)
- On Android API 36, a background quota pause posted **Upload paused** with instructions to retry from the library. Tapping the system notification returned to Export. Opening the paused project from the library and tapping **Retry upload** completed the transfer with the same reservation. [Android retry controls](images/publishing/library-retry-android.jpg)
- On the iPhone 17 Pro simulator, a public publish offered playback and link sharing. After the same project was delivered to a token-protected legacy Vault, the previous build still offered the old link on Home and Export after relaunch. Upgrading the same installation removed those actions. Export still offered the local file Share action and Publish. [Export before the fix](images/publishing/private-legacy-before.jpg) · [Export after upgrading](images/publishing/private-legacy-after.jpg)
- The Export summary includes the finished video’s file size. On the iPhone 17 Pro simulator, a 4,030,141-byte MP4 read **2 clips · 0:04 · 4 MB** at standard and maximum Dynamic Type. The accessibility tree exposed the complete summary at both sizes. [Before](images/publishing/export-size-before.jpg) · [After](images/publishing/export-size-after.jpg) · [Maximum text](images/publishing/export-size-large.jpg)
- On the iPhone 17 Pro simulator (iOS 27.3), upgrading from build 43504 to 43505 kept the same published video. Opening it from Export launched the player in Pulse Camera. Tapping **Color check** sought to 0:02, playback advanced to **Wrap-up** at 0:04, and **Close** returned to Export. In that earlier build, at standard and Accessibility Extra Large text, the beat list sat above the full-width Play/Pause button and centered Close. [Safari before](images/publishing/player-before.jpg) · [Pulse player](images/publishing/player-after.jpg) · [Larger text](images/publishing/player-large.jpg)
- The new player handled an invalid link on cold and warm launches. A well-formed link to an unavailable video offered **Try again**, **Open in browser** and **Close** near the bottom. Chromium and WebKit played a local MP4 through the [browser fallback](images/publishing/player-web.png).
- A saved transfer that previously paused on HTTP 415 unlocked after the same Vault rejected the format on upgrade. The same draft then published a 1,272,663-byte MP4 to a second local Vault. [Retry loop](images/publishing/format-rejection-before.jpg) · [Choose another Vault](images/publishing/format-rejection-after.jpg)

### Full-screen playback and frame replies

Choose **Player** on Export or in a published draft’s [options menu](images/publishing/player-menu.png). Tap the lower-left **×** (Close video) to return from playback, a reply, a loading screen or an error. In iOS, dragging from the edge leaves the player open. VoiceOver users can also use accessibility Escape. On Android, the system Back button or gesture closes the player. Pulse does not implement its own swipe to close.

Drag the timeline to seek. Tap the beat name to show chapters and replies, then scroll the list or tap its heading to collapse it. An enabled timeline and the reply list reserve their touch areas for interaction on Android. When the timeline is disabled, it leaves the edge available for system Back. Choosing a reply pauses the original at that timestamp until you return. **Cancel reply** stops frame preparation without leaving the video.

**Layout and reach.** Elapsed time and total length appear at the right end of the timeline. The timer moves above the buttons as needed. Close stays at the lower left when buttons wrap. Physical right-thumb reach on wide phones remains an [open check](https://github.com/mieweb/pulse/issues/310). Try Close with each hand without shifting grip. Revisit its position if it is out of reach.

- On the iPhone SE simulator (iOS 26.0), an edge drag left the video open during playback and on an invalid link. Close returned from a reply to the original paused at 0:12. At default and maximum text sizes, drags from both ends of the timeline sought within the video. [Original controls](images/publishing/player-close-before.png) · [Updated controls](images/publishing/player-close-after.png) · [Maximum text](images/publishing/player-timer-after.png)
- On the iPhone SE simulator at default and maximum text sizes, Close had a 44 × 44 point target on invalid links, playback errors and the loading screen for the example. It moved from the [center](images/publishing/player-error-before.png) to the [lower left](images/publishing/player-error-after.png). **Try again** and **Open in browser** stayed in place.
- With the iOS player constrained to 240 points, half of Close was [outside the view](images/publishing/player-narrow-before.png). The controls now [wrap beside Close](images/publishing/player-narrow-after.png) with at least 44 × 44 points per button. All five buttons fit on one row at 375 points. [Right-to-left layout](images/publishing/player-close-rtl-after.png)
- On the Android 16 emulator at 240 dp, Play, Pause, Zoom, Speed, Reply and Close worked at default and 2× text. At high Back sensitivity, a drag just inside the timeline [used to dismiss the video](images/publishing/player-scrub-before.png) and [now seeks](images/publishing/player-scrub-after.png). A drag on a reply row [previously closed the video](images/publishing/player-thread-android-before.png) and [now stays in the list](images/publishing/player-thread-android-after.png).

In the earlier iPhone 17 simulator check (iOS 26.0, 402 × 874 points), a 1080 × 1920 MP4 from a local test Vault filled the available portrait video area. The simulator used the app’s existing media engine with the Vault origin pointed at the test server.

- **Reply** beside Speed opened the existing editor on the frame at 0:02. The draft contained one 1080 × 1920 still. Entering and exiting full screen in the editor retained the regular expand and collapse controls. Closing the editor returned to the paused original.
- The overlay showed one local reply under its beat. Tapping its title played the reply full screen. After seeking to the third beat, tapping the reply’s underlined timestamp returned to the original at 0:02. Reopening with a refreshed token found the same reply. Malformed and unavailable links left the library unchanged.
- At standard and Accessibility Extra Large text, the accessibility tree exposed the reply count, Play reply, the original timestamp, Close video and Reply. At the larger size, the play and timestamp targets measured 254 × 57 and 49 × 45 points respectively. Close and Reply measured at least 44 × 44 points. The smaller count label kept the entire count in its accessibility name.

[Before](images/publishing/reply-before.png) · [Full screen](images/publishing/reply-player.png) · [Editor](images/publishing/reply-editor.png) · [Thread](images/publishing/reply-thread.png) · [Larger thread](images/publishing/reply-thread-large.png)

**Accessibility follow-up for [#434](https://github.com/mieweb/pulse/issues/434).** In build 43505 the iOS accessibility tree grouped the menu trigger into the draft card. The updated library renders separate targets. Retest **Draft options → Player** with VoiceOver. The accessible **Player** button on Export provides another route to the video.

Physical thumb reach with either hand and spoken VoiceOver and TalkBack navigation remain unverified. No production quota was consumed.

### Shared video replies

Two iPhone 17 simulators on iOS 26.0 used independent libraries and the same portrait video from an isolated public Vault replica. The app bundles used a loopback test origin. The new controls appear in the existing lower thread overlay and publish sheet.

- Before posting, the second phone saw [beats only](images/publishing/shared-before.png). The author froze the second beat at 0:02, added an arrow, then opened [Publish](images/publishing/shared-post.png). The sheet identifies who can see the reply and offers full-width **Post reply**, **Publish separately** and **Cancel**.
- The second phone opened the [shared reply](images/publishing/shared-thread.png) without creating a draft. It added another arrow at 0:01.1 and posted a reply to that video. The first phone used **Refresh replies** and played the [nested reply](images/publishing/shared-nested.png). Back returned to the first reply at 0:01.1 and then to the original at 0:02.
- At [Accessibility Extra Large](images/publishing/shared-large.png), Play reply, the original timestamp, Close, Collapse, Refresh and Reply remained available. With [sharing disabled](images/publishing/shared-disabled.png), the original and the local draft still played. The sheet offered ordinary Publish and Cancel.
- On an iPhone 17 simulator, a temporary HTTP 503 while loading an earlier page [previously hid the loaded reply](images/publishing/paging-before.png). The [updated thread](images/publishing/paging-retry.png) kept that reply and offered **Retry loading earlier replies** in the same lower button. At [Accessibility Extra Large](images/publishing/paging-large.png) the button reads **Retry** and retains its full accessibility label. Tapping it requested the same page and [showed both replies](images/publishing/paging-complete.png). The loopback fixture also confirmed that denied, disabled and malformed responses clear shared rows.
- The Android 16 ARM64 emulator used the same loopback video. An empty initial network chunk [hid the source beats](images/publishing/android-thread-before.png). The [corrected thread](images/publishing/android-thread-after.png) showed all three beats beside the reply. Retry added the earlier reply, and system Back after playing the retained reply returned to the [paused second beat](images/publishing/android-thread-back.png) at 0:02. Tapping Wrap-up sought to 0:04. At 160% text size, **Retry** remained visible. In that earlier build, system Back collapsed the expanded thread.

One frame took about 50 seconds to prepare under heavy simulator load. It completed without a retry. Physical reach with either hand, smaller phones, RTL, Android posting and spoken screen-reader navigation remain unverified for shared replies.

## Nearby editing

An iPhone 17 simulator running iOS 27.3 at default text size exercised the change from
[the separate editor](images/nearby/timeline/before.png) to the regular video timeline.
The test used an isolated Pulse Nearby installation and a temporary Mac peer on the same machine.
The owner screenshots use silent portrait clips derived from the [development fixture](../assets/dev/README.md).
Those clips opened on a black preview in both builds. The Mac test video rendered on the
simulator, including during the frame comparison and offline export.

The older consent and invitation screenshots below predate sharing saved edit history. The
[current owner checkbox](images/undo-delete/consent.png) includes earlier edits, text and
original recordings, including deleted and trimmed footage. An iPhone 17 simulator running
iOS 27.3 required this checkbox before enabling **Invite editor**. At Accessibility Medium,
scrolling revealed the complete checkbox text above the fixed action buttons. The existing-project
**Share history** confirmation, physical thumb reach and spoken VoiceOver need device checks.

| Operation | Simulator evidence |
| --- | --- |
| Share the draft already being edited | [Private editor](images/nearby/timeline/owner-private-editor.png) → [Recording consent](images/nearby/timeline/collaborate.png) → [Private invitation](images/nearby/timeline/invite.png) → [Same editor](images/nearby/timeline/owner-editor.png). The original draft ID and all three beats stayed in place. |
| Join from a link | [Join](images/nearby/timeline/final-join-prompt.png) asks for a display name without showing a secret or requesting a second paste. |
| Return later | [Home](images/nearby/timeline/owner-home.png) shows ownership and sync status on the normal cards. The guest reconnected after quitting and reopening the app without a second invitation. |
| Follow a remote edit | The iPhone paused [1.9 seconds into the first clip](images/nearby/timeline/final-01-paused.png). The Mac moved the eight-second clip ahead of it. [At 9.9 seconds](images/nearby/timeline/final-02-reordered.png) the preview pixels matched and the editor stayed paused. |
| Add a recording | [The compact camera](images/nearby/timeline/final-camera.png) showed the current beats and insertion point. Close [returned to the paused editor](images/nearby/timeline/final-camera-return.png) at 9.9 seconds. The simulator had no capture device. |
| Export while offline | With the Mac disconnected, [the normal export](images/nearby/timeline/export-complete.png) produced a 14.000-second MP4 from both clips. The test stopped before sharing or saving to Photos. |
| Reopen Export during an upload | A pending shared rename and the upload lock [previously hid progress and Cancel](images/nearby/timeline/upload-before.png). [Progress and Cancel](images/nearby/timeline/upload-progress.png) stayed visible at default text and [Accessibility Medium](images/nearby/timeline/upload-large.png). Close returned to Home with the upload active. Cancel followed by **Try again** [restored Share and Save to Photos](images/nearby/timeline/upload-ready.png). |
| Resolve competing trims before export | On a three-clip test pattern with two pending trims, Camera → More → Export [previously offered the old 12-second movie](images/nearby/timeline/conflict-before.png). [Sharing now opens](images/nearby/timeline/conflict-after.png) from both the camera and editor. The bottom **Choose trim** button opens [the proposals](images/nearby/timeline/choose-trim.png). Resolving to 1.2005–2.8005 seconds preserved both endpoints in the document. [The next export](images/nearby/timeline/conflict-resolved.png) measured 8.600 seconds. |
| Recover after a damaged save | [Save private draft](images/nearby/timeline/recovery.png) copied the verified previous cut to [Home](images/nearby/timeline/recovered-home.png). The [private copy](images/nearby/timeline/recovered-editor.png) opened with three covers and matching media. The original opened recovery from its card and menu. All seven shared files stayed intact. |
| End access | [Sharing](images/nearby/timeline/owner-sharing.png) → [End sharing confirmation](images/nearby/timeline/end-confirm.png) → [Private draft](images/nearby/timeline/end-private.png). The owner's original ID and three clips remained. |

The upload check used three silent test clips, a real draft lock and a simulated upload at 42%.
No movie was sent. The simulator exercised the bottom Close and the **Cancel upload** button
at the right of the progress row. Physical reach with either hand, especially across to Cancel,
spoken VoiceOver feedback and an actual network transfer remain unverified.

**Collaborate** and **Sharing** are in the regular tool row. **More** pages through controls
when space is tight. At Accessibility Medium, [Show more tools](images/nearby/timeline/large-type-more.png)
led to [Sharing and Done](images/nearby/timeline/large-type-sharing.png).
For a conflict, [Choose trim and Done](images/nearby/timeline/conflict-large.png) stack above the bottom
safe area at this size. The test used the labeled buttons to select the fractional proposal at both sizes.
Close, history and Export keep their regular positions. Cancel, Done and
confirmation buttons stay at the bottom. The OS owns the Paste control and share sheet.
Draft options and the first device rows can sit above the lower half. Use the editor's lower
tools to open Sharing. Individual device rows still need physical reach review with each hand.
Small screens, the full range of text sizes, keyboard focus, spoken VoiceOver and RTL remain open for this flow.
The earlier [browser](images/nearby/browser.png) and [joining](images/nearby/join-final.png)
screenshots predate this change.

### Live editor presence

The [previous editor](images/nearby/timeline/final-01-paused.png) showed sync status.
On an iPhone 17 simulator with iOS 27.3, a connected Mac service with no active editor left
[the timeline clear](images/nearby/presence/alone.png). Opening an editor added an initial,
a [dot in Cards](images/nearby/presence/cards.png) and a [position on the Tracks ruler](images/nearby/presence/tracks.png).
The indicators leave editing gestures available. The header initial is an optional shortcut.
The lower **Sharing** tool opens the same [activity sheet](images/nearby/presence/room.png).
At Accessibility Medium, **More → Sharing** exposed [Go to, Manage access and Done](images/nearby/presence/large.png).
The labeled buttons also returned from access management through **Here now**. Longer lists
provide **Next editor** or **More editors**.

The Mac service sent focus samples over loopback for a synthetic two-beat project. A jump
paused at 2.85 s. Further samples left the local playhead alone. Moving the other ten-second
beat ahead of it preserved the frame at 12.85 s. Trimming away the target removed **Go to**.
With a five-second trim, the source frame at 6.13 s landed at 1.13 s. The service observed
playback, the phone leaving on background or editor close and its return on foreground.

On macOS 27.2.1, offscreen SwiftUI renders with synthetic peers show the project
[before](images/nearby/presence/mac-before.png) and [with initials and dots](images/nearby/presence/mac-after.png).
Physical reach with either hand, spoken VoiceOver, RTL, small screens, device-to-device Wi-Fi
and live Mac window interaction remain unverified.

### My Devices

On the iPhone 17e and 11-inch iPad Pro (M5) simulators running iOS 27.3, open **About** and scroll to
**My Devices** ([before](images/nearby/devices/before.png) · [after](images/nearby/devices/after.png)).
The [device list](images/nearby/devices/list.png) keeps **Link device** and **Close** at the bottom.
[Show this device and Find device](images/nearby/devices/choose.png) sit above **Cancel**.
Check the public name before announcing. Scroll the form if the keyboard covers a choice.

Both the [iPhone](images/nearby/devices/phone.png) and [iPad](images/nearby/devices/tablet.png)
showed the same six digits. After the first confirmation, the iPhone waited for the iPad to confirm.
Closing the iPad app changed the iPhone status to [Offline](images/nearby/devices/offline.png).
Both showed [Connected](images/nearby/devices/reconnected.png) after relaunch without another code.
Cancelling **Unlink** kept the connection. Confirming removed it from both lists.

At maximum iPhone text size, the [setup form](images/nearby/devices/large-choose.png) showed the
full privacy notice and both choices. The [comparison](images/nearby/devices/large-code.png) and
[unlink confirmation](images/nearby/devices/large-unlink.png) kept both actions visible at the
bottom. The list and setup form scroll. Declining a second request on iPad returned a decline
message to the iPhone. Physical reach with either hand, spoken VoiceOver or TalkBack, RTL and
linking between physical iOS and Android devices remain unverified.

On the Android 16 ARM64 emulator at default text size, **About** opened
[My Devices](images/nearby/devices/android-list.png). The
[setup form](images/nearby/devices/android-choose.png) allowed changing the public name,
showing the device, cancelling and searching for another device. The Android build used for
these screen checks predates the interrupted-link recovery change. Both Apple simulators found
the Android offer, but neither request reached code comparison. The Android emulator, on its
own private subnet, did not find the iPhone offer. Repeat on a shared LAN before signing off
on cross-platform linking.

### Browse a linked device

Start at **Home → + → Browse devices**. Choosing a device opens the same scrolling draft
cards used on Home. Search at the bottom to bring a match within reach. **Refresh**, **Back**
and **Manage access** stay below the list. **Back** or **Cancel** remains available through
loading, failure and opening. The keyboard and Local Network permission prompt are OS-owned.

| Platform | Evidence |
| --- | --- |
| iPhone 17e simulator, iOS 27.3 | Home + [before](images/nearby/browse/before.png) · [after](images/nearby/browse/after.png) · [AX5 text](images/nearby/browse/large.png) |
| Same iPhone, seven remote drafts | [Paged list before](images/nearby/browse/directory-before.png) · [Shared Home list](images/nearby/browse/directory-after.png) · [AX5 text](images/nearby/browse/directory-large.png) |
| My Devices | [Older links](images/nearby/browse/connect-existing.png) · [Browse after pairing](images/nearby/browse/link-success.png) |
| iPad Pro 11-inch (M5) simulator, iPadOS 27.3 | [Remote directory](images/nearby/browse/directory-ipad.png) · [Pulled draft in the editor](images/nearby/browse/editor.png) |
| Android 16 ARM64 emulator, earlier layout | [Home +](images/nearby/browse/android-menu.png) · [My Devices](images/nearby/browse/android-devices.png) · [200% text](images/nearby/browse/android-large.png) |

**Apple simulators.** Upgraded a pair with browsing enabled in one direction. **Connect my
devices** enabled browsing both ways. Pairing a second iPhone with the iPad made the two
iPhones connect automatically. With Pulse closed on the iPad, both phones browsed each other’s
drafts. Search and Refresh worked. Opening a three-clip draft once brought it into the editor
with the same document ID, durations and three matching recording hashes. Stopping browsing
removed all titles from the other phone’s accessibility tree. Re-enabling it restored the
cards. After unlinking the phones and restarting all three apps, the phones stayed unlinked.
Both iPad links and the already joined draft survived.

Earlier checks on the same pull flow covered playback, reopening without duplication, an
offline speed change, an owner rename after reconnect and excluding guest projects.

**Android emulator.** With the updated JavaScript in a compatible Pulse Test shell, the menu,
device list, link controls, Back and Close worked at default and 200% text. On the 1080 × 2340
display, all five menu rows fit below the midpoint at default size. At 200%, Blank project sits
above the midpoint and Summary crosses it. Browse devices and Cancel stay below it. The iPhone
simulator found the Android offer but its request failed before confirmation. The emulator did
not find the iPhone offer on its private subnet. Repeat on a shared LAN with physical devices.

**Reach and accessibility.** At default size on the 390 × 844 point iPhone, all five menu
rows fit below the midpoint. Blank project starts at y=450. Browse devices and Cancel are
centered at y=713 and y=784. At AX5, the menu scrolls so text can wrap. Browse devices and
Cancel remain low, but Blank project and Summary sit above mid-screen. Recheck these earlier
actions and long device lists on small phones before accepting the reach exception. The Apple
checks used accessibility identifiers, labels and scrolling, including menu and device navigation
at AX5. Both-hand reach, spoken VoiceOver and TalkBack, RTL layout and direct Wi-Fi on physical
hardware remain unverified. These screenshots establish layout only.

### Record a linked Mac display

On an iPhone 17 simulator with iOS 27.3, the [earlier linking screen](images/nearby/browse/link-success.png)
offered browsing and [Desktop remote](../screenshots/validation/desktop-remote/scan-mac.png) required
a QR code. Linking a Mac now offers [Mac display](images/nearby/mac-display/device-linked.png).
The [device list](images/nearby/mac-display/devices.png) also opens it after relaunch.

With a private test library and generated color bars, the simulator linked once, previewed
without scanning, imported a two-second take, then reopened the remote from a project.
In the earlier build, using **Start recording** and **Stop recording** in the [project preview](images/nearby/mac-display/project-preview.png)
returned to the [two-clip editor](images/nearby/mac-display/inserted.png). [Pausing on the Mac](images/nearby/mac-display/paused.png)
removed the preview and shutter. Unlinking restored the QR option.

At default size, the device, shutter and Back or Close controls sit in the lower half.
With maximum text, the [Mac chooser](images/nearby/mac-display/chooser-large.png) keeps the current
device and QR option above Back. The [remote](images/nearby/mac-display/remote-large.png) keeps
the tap alternative and Close below the preview. Scroll for settings and **Choose a Mac**.
Checks used accessibility labels and identifiers. Real capture and audio, iPad and Android
layouts for this flow, RTL, VoiceOver, TalkBack and physical reach with either hand remain unverified.

### Record consecutive Mac clips

The [repeat recording check](../screenshots/validation/desktop-remote/README.md#record-consecutive-mac-clips)
used an iPhone 17 simulator on iOS 27.3. At default and maximum text size, **Hold to record**,
the **Start recording** / **Stop recording** tap alternative and **Back to project** stayed in
the lower half between clips. At maximum text size, scroll the upper panel to inspect the preview.

**Back to project** stays disabled during capture and transfer to protect the pending clip.
Release or tap **Stop recording** to end a take. While **Saving clip…** is visible, wait for
the shutter or the transfer recovery controls to return before leaving. The simulator checks used
accessibility labels. Physical reach with either hand, spoken VoiceOver and TalkBack, RTL, small
phones, iPad and Android remain unverified for this change.

### Syncing help and leaving a Pulse

On an iPhone 17e simulator running iOS 27.3, **Learn more about syncing** appeared near the bottom
of Sharing ([before](images/nearby/syncing/sharing-before.png) · [after](images/nearby/syncing/sharing-after.png)).
On the longer owner screen, scroll to the end of the list to reach it. The [previous warning](images/nearby/syncing/before.png)
described what stays on the device. The [updated confirmation](images/nearby/syncing/after.png)
explains how to sync later and warns separately when [the first download is incomplete](images/nearby/syncing/during-download.png).

With a simulated editor membership, the accessibility tree exposed the link, **Cancel** and
**Leave Pulse** at default and [maximum text size](images/nearby/syncing/large.png). Opening the
link in Safari and returning kept the confirmation open. **Cancel** returned to Sharing.
The test used the real screens with a simulated leave action. Live transfers, physical reach
with either hand, spoken VoiceOver, RTL and Android remain unverified for this change.

### Joining while recordings download

On an iPhone 17 simulator running iOS 27.3, a temporary Mac owner sent three test recordings
over loopback. The sender paused at known offsets. Previously [Sharing omitted the title](images/nearby/download/before-sharing.png)
and [Home said “No drafts yet”](images/nearby/download/before.png) during the transfer.

After joining, [Sharing](images/nearby/download/joining.png) and [Home](images/nearby/download/home.png)
both showed Interview, its owner and 31% of file 1 of 3. The percentage advanced to 77%
before the next file began. At Accessibility Medium, tapping the [incoming card](images/nearby/download/large-home.png)
opened [details with Done at the bottom](images/nearby/download/large-details.png). Returning to
Home kept the download running. The card became [one editable draft](images/nearby/download/completed.png)
with three clips. Tapping it opened the regular timeline.

The first Home card can sit above thumb reach. Reopening details is optional. After joining,
you can stay on Sharing until the editor opens or use the bottom **Done** button and watch
progress on Home. The test used accessibility controls at default text and Accessibility Medium.
Physical reach with either hand, spoken VoiceOver, RTL and Wi-Fi between devices remain unverified.

### Nearby offers

After recording consent, **Invite editor** shows **Done**, **Share privately** and
**Offer nearby** in the bottom row. The buttons stack at large text sizes. Review or edit the name
visible to anyone nearby or on the local network. Tapping **Offer nearby** here or in **Sharing** starts the two-minute
announcement immediately. **Stop offering** stays at the bottom while waiting and returns to
the same screen without extending the private link. On a request, compare the six digits on
both devices before tapping **Codes match**. **Decline** sits alongside it. The buttons stack
when the labels wrap. **Done** closes the confirmation after delivery.

On the other device, **Collaborate** is the last choice in **+**, above **Cancel**.
Enter or check the suggested name and tap the owner's offer. The list shows one or two
offers at a time, with a bottom **More offers** button to cycle through a crowded network.
**Cancel** remains available while requesting access, comparing codes and joining.
After an expired offer, connection error or declined request, use **Search again** or paste
a private invitation. iOS owns the Local Network prompt and system Paste button.

The iPhone 17 and iPad Pro 11-inch simulators on iOS 27.3 used isolated libraries and silent
three-clip projects. The devices exchanged roles and reconnected after a restart. Tests used
accessibility identifiers and labels. All codes in these captures have expired.

| Operation | Simulator evidence |
| --- | --- |
| Offer on iPhone | Previously, [Invite editor](images/nearby/offers/invite.png) led to a [separate confirmation](images/nearby/offers/announce.png). Now the [three buttons](images/nearby/offers/invite-actions.png) lead directly to [waiting for a request](images/nearby/offers/waiting.png) with one tap on **Offer nearby**. See the [large text layout](images/nearby/offers/invite-actions-large.png). |
| Approve an editor | In the earlier two-simulator test, [Compare codes](images/nearby/offers/phone-owner.png) let the owner decline so the guest could search again. Approving opened the [iPad editor](images/nearby/offers/ipad-joined.png). |
| Offer again | [Previous Sharing](images/nearby/timeline/owner-sharing.png) → [Sharing with the public name](images/nearby/offers/offer-direct.png). The iPad renamed the project, [reconnected on Home](images/nearby/offers/reopened.png) and [recognized a repeat offer](images/nearby/offers/duplicate.png). One editor remained on the owner. |
| Join on iPhone | [New project](images/nearby/offers/menu.png) → [Nearby offers](images/nearby/offers/offer.png) → [Guest code](images/nearby/offers/guest.png) matches the [iPad owner's code](images/nearby/offers/owner.png) → [Regular editor](images/nearby/offers/reverse-join.png). |
| Enlarge text | At Accessibility Medium, **Show more tools → Sharing** reached [the stacked confirmation buttons](images/nearby/offers/approve-large.png). Decline and [guest cancellation](images/nearby/offers/browse-large.png) both ended the request. |
| Reuse the display name | [Previous Join](images/nearby/timeline/final-join-prompt.png) → [Private link with a remembered name](images/nearby/offers/join-link.png). The iPhone joined a Mac running the previous link protocol. The Mac join sheet also changed from [a placeholder](images/nearby/offers/mac-before.png) to [an editable suggestion](images/nearby/offers/mac-after.png). |

On the iPhone 17 simulator a local Bonjour observer found no offer on opening **Invite editor**.
One tap made the chosen name discoverable. **Stop offering** removed it. Clearing the name disabled
the nearby button. Editing the name and tapping again advertised the edited name.

Real network discovery, physical reach with each hand, small screens, long names, keyboard reach,
RTL and spoken VoiceOver remain unverified. In particular, review the first offer with wrapping
labels and both confirmation buttons from either hand. The simulators share the Mac's loopback
interface. They cannot establish how the local Wi-Fi handles discovery.

### Direct Wi-Fi setup

On compatible Apple devices, the owner taps **Pair as host** and the editor taps
**Pair with host**. iOS presents the pairing controls. Project access still requires
a private invitation or an approved offer. For an existing project, open **Sharing**
to pair without creating a new invitation. On supported Android devices that need
permission, **Enable Wi-Fi Aware** asks for Nearby devices or, on older versions,
Location. A permanent denial leaves **Open Settings** in the same row.

An iPhone 17 simulator running iOS 26.0 rendered the previous and updated React Native
screens with a sample invitation, offer and membership. The fixture simulated Wi-Fi
Aware support and scrolled longer forms to the bottom for the indicated captures.

| Operation | Layout evidence |
| --- | --- |
| Invite an editor | [Before](images/nearby/wifi/before-invite.png) → [After](images/nearby/wifi/after-invite.png). The public name and pairing row sit above the three fixed actions. At [Accessibility Medium after scrolling](images/nearby/wifi/after-invite-bottom-large.png), the actions stack. |
| Browse nearby | [Before](images/nearby/wifi/before-browse.png) → [After](images/nearby/wifi/after-browse.png). The phone shows one offer at a time to leave room for the name, Paste and pairing buttons above Cancel. |
| Follow a private link | At Accessibility Medium, [before](images/nearby/wifi/before-link-large.png) → [after](images/nearby/wifi/after-link-large.png). Pairing is optional. Cancel and Join remain fixed below it. |
| Reconnect | At default text, [owner after scrolling](images/nearby/wifi/after-owner-bottom.png) and [editor](images/nearby/wifi/after-editor.png) both have a pairing button above the exit actions. |

The captures show layout only. Real pairing, permissions and discovery, Android layout,
VoiceOver and TalkBack, keyboard entry, smaller screens, RTL and physical reach with
each hand still need verification. In particular, check scrolling between the offer,
name and pairing controls at large text sizes.

## Shared MP4 format guide

In the library, open **About**, scroll to **Compatibility**, and tap **Shared MP4 format**.
The link opens the guide in the system browser. On iOS, returning to Pulse keeps About open,
with **Close** at the bottom.

On an iPhone 17 Pro simulator running iOS 26.0, the link exposed its name and link role at
default and maximum Dynamic Type. After scrolling, the default-size link sat in the lower
half of the screen. Its tap target spanned 354 of the screen’s 402 points at both sizes.
Activating the link opened Safari at both sizes.
Safari recorded the expected public URL. After switching back, the bottom Close returned to
the library. The library’s upper About entry remains in the existing navigation audit.
Physical thumb reach, spoken VoiceOver, and Android browser return remain unverified.
[Before](images/mp4-format/about-before.jpg) · [After](images/mp4-format/about-after.jpg) ·
[Maximum text](images/mp4-format/about-large.jpg)

### Play the example in Pulse Camera

Under [Try a chaptered MP4](https://mieweb.github.io/pulse/mp4-format.html#example),
tap **Open in Pulse Camera**. The link (`pulsecam:///mp4-example`) opens the full-screen
player for the [bundled example](../pages/examples/pulse-beats/example.mp4). It reads
the three names and start times from the MP4’s `chpl` chapter list. It accepts no
external file and pairs no server. Only **Reply** creates a draft. To send the example to another
Apple device, open the link to the guide above in Safari and use **Share → AirDrop**.
The recipient can use all three beat buttons in the browser, even without the app.

Expand the beat name and tap **Introduction**, **Demonstration** or **Credits** to seek.
The current beat appears in bold. The iPhone 17 simulator check selected **Demonstration**
and opened a reply at 0:12. See [full-screen playback and frame replies](#full-screen-playback-and-frame-replies).
**Close** remains available during loading and beside the retry option if playback fails.

In the earlier standalone player on the iPhone 16e simulator running iOS 26.0, the link opened from Safari
both on a cold start and after closing and reopening the example. Playback advanced
the selection from **Demonstration** to **Credits**. Closing a cold launch returned to
the library. Opening the link over About and closing it returned to About. A normal
first launch still showed Welcome.

All three buttons spanned 358 of 390 points at default and accessibility extra-large
text. Chrome checks covered keyboard selection and playback at 320, 375 and 1260
pixels wide. Physical reach with either hand, spoken VoiceOver, AirDrop transfer
and Android playback remain unverified.

[Page before](images/mp4-format/example-before.png) ·
[Page after](images/mp4-format/example-after.png) ·
[Player](images/mp4-format/example-player.png) ·
[Larger text](images/mp4-format/example-large.png)

## Still capture and narration

Tap the shutter to review a photo. The lower controls offer **Retake** to discard it,
**Done** to save it and **Record voice** to save it and open narration at that beat.
While the photo saves, **Close** stays beside **Saving photo**. It waits for the save
and skips narration. If the save fails, the photo stays open for retry.
In the standalone Android app, system Back follows the same rule as **Close** during
a save. During review or after a failed save, Back keeps the photo open until you
choose **Retake**, **Done** or **Record voice**.

To skip review, use **More → Tools → Capture still** or **Capture & narrate**.
**+ → Capture still and narrate** also goes straight to narration. For an existing photo,
use the microphone in Tracks or **+ → Narrate** in either view. The bottom panel keeps
**This beat** and **Across beats** together at default and accessibility text sizes.
The bottom row groups **Hold to record**, **Start/Stop** and **Done**. Large text
shortens the first label to **Hold**. See the [still narration flow](voiceover.md#narrating-a-camera-still).

## In-app camera controls

Hold the shutter to record video and release to finish. For a tap alternative, choose
**More → Record video**, then tap the shutter to stop. Screen readers also offer a
**Record video** action on the shutter.

Tap the microphone beside the lens selector to mute or unmute video. A red slash means
the microphone is off. Tap **Flip camera** on the other side to switch between the front
and rear cameras. Both settings lock during a take. Calls and screen recordings also
lock the microphone.

**More → Tools** offers still-photo shortcuts and, on the rear camera, stabilization
and flash where supported. During a take, **More** opens the flash controls directly.
It disappears during recording if there is no flash to adjust.

The beat strip below the shutter shows thumbnails and durations. Tap a thumbnail to edit
that beat, or tap **Play** beside the total duration to play from the start in the editor.
The bottom row keeps **Close** and **More** at the ends.

With simulated cameras, the new buttons left the shutter and beat strip in place on
an iPhone 17 and an iPhone SE (3rd generation) running iOS 27.3. Both buttons stayed
at least 44 × 44 pt at maximum Dynamic Type on the SE. On a 360 dp Android 16 emulator
at default text size, three or four lenses fit in one row. With four lenses, each
lens target measured 44 × 48 dp and the surrounding buttons measured 44 × 44 dp.
Mic and Flip kept the same bounds when switching from four rear presets to the
single front lens and back.

[Before](../screenshots/validation/recorder-quick-controls/before.jpg) ·
[Mic and Flip beside the lenses](../screenshots/validation/recorder-quick-controls/after.jpg) ·
[Muted](../screenshots/validation/recorder-quick-controls/muted.jpg) ·
[SE at maximum text size](../screenshots/validation/recorder-quick-controls/se-large.jpg) ·
[Android with four lenses](../screenshots/validation/recorder-quick-controls/android-four-lenses.jpg)

From **New project → Blank project**, tap the lower-left **✕** to finish recording.
If a take is still running, Pulse saves it first. A project with a saved beat opens in
Edit, paused at the beginning. Closing Edit returns to the library. If no beats remain,
**✕** returns directly to the library. When you open the camera from Edit, **✕** returns
to that same editor.

On the iPhone 17 simulator at 402 × 874 pt, the shutter center moved from 602 to 703 pt
below the top edge. The strip went from 108 to 44 pt tall. The same five beats fit on an
iPhone SE (3rd generation). The SE also showed the menu, camera tools and photo review
at the largest accessibility text size.

[Before](../screenshots/validation/compact-camera/before.jpg) ·
[After](../screenshots/validation/compact-camera/after.jpg) ·
[More](../screenshots/validation/compact-camera/menu.jpg) ·
[Photo review](../screenshots/validation/compact-camera/review.jpg) ·
[Saving photo](../screenshots/validation/compact-camera/saving.jpg)

The initial iOS 27.3 simulator checks ran the 2.10.3 JavaScript bundle in a 2.10.2 shell.
The test harness simulated VisionCamera using [sample clips](../assets/dev/README.md#current-clips)
from [Big Buck Bunny](https://peach.blender.org/)
© Blender Foundation, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).
Retake left the draft unchanged. Done saved one still and brought it into view in a
12-beat project. Record voice opened narration on the new photo. Holding and releasing
the shutter and using **More → Record video** each added one video. Play started from
the beginning in both a new and an already-open editor on app-created projects.
A manually seeded test project showed a black preview with both Play controls.
The 4× target reported selection, but the simulated viewfinder stayed static.

On an iPhone 17 simulator with the 2.10.3 shell, the harness delayed photo conversion
by ten seconds. The accessibility tree showed a busy status and an 81 × 44 pt **Close**
button at default text size. Tapping it during the delay kept the review visible until
the photo was saved, then left the recorder with one new beat.

On the same simulator at default text size, **✕** opened Edit after a video, during a
hands-free take, immediately after release and after **Done** on a photo. It returned to
the library with an empty strip, including immediately after Undo removed the only beat.
Opening the camera from Edit and closing it returned to that editor with or without a new beat.

[Recorder with one beat](../screenshots/validation/compact-camera/close-camera.jpg) ·
[Before ✕ opened the library](../screenshots/validation/compact-camera/close-before.jpg) ·
[After ✕ opens Edit](../screenshots/validation/compact-camera/close-after.jpg)

On an Android 16 emulator (API 36), the 2.10.3 JavaScript bundle ran in a 2.10.2 shell
with a simulated camera and one deliberately failed photo conversion. System Back during
review, twice while saving and again after the failure kept the same source image.
**Done** saved it on retry without taking another photo. In a separate run, pressing
Back twice while **Record voice** saved the photo opened Edit with one still and
skipped narration. Back after a video also opened Edit. Back from an empty project
returned to the library.
[Before the fix](../screenshots/validation/compact-camera/back-before.png) ·
[After the fix](../screenshots/validation/compact-camera/back-after.png)

On the iPhone 17 simulator, the Pulse 2.10.3 shell ran PulseKit’s screen stack with
simulated camera input. A UIKit pop during review restored the same recorder. After a
failed save, **Done** retried the original photo. Calling UIKit’s accessibility escape
action during **Record voice** waited for the save and showed the exit choices.

[Escape before](../screenshots/validation/compact-camera/escape-before.jpg) ·
[Escape after](../screenshots/validation/compact-camera/escape-after.jpg) ·
[Retry after a native pop](../screenshots/validation/compact-camera/pop-retry.jpg)

Physical capture, microphone quality, reach with either hand, spoken screen-reader
feedback, the VoiceOver escape gesture and physical Android gesture navigation still
need device checks.

## iOS quick capture setup

On a device with supported recording shortcuts, **About → Tips** sits above **Release notes**. Tap the heading to expand or collapse the list. A light bulb (💡) marks an unfinished tip and a muted checked box (☑︎) marks a completed one. Tap **Quick capture** in either state to open its guide. **Capture guide** beside **Compatibility** gives the same guide a second entry point farther down the sheet.

Tips opens by default when there’s a new unfinished tip and collapses when all tips are complete. Quick capture counts as complete when someone taps **Done** on the last step of a guide or iOS reports a configured Pulse recorder widget or Pulse Camera control. Pulse checks again when About regains focus or the app returns to the foreground. The configured control can be on the Lock Screen, in Control Center or assigned to the Action button. iOS reports its presence without identifying its location. A guide visit or active snooze saved by an older build keeps the section collapsed by default. Those entries still show 💡 until Pulse has evidence of completion.

On the iPhone 16e simulator (iOS 26.0), finishing a guide collapsed Tips. Expanding it revealed the checked row, which reopened the guide when tapped. **Close** stays at the bottom while scrolling. **Share logs** and **Report an issue** scroll fully above it. A separate native check on an iPhone 17 Pro simulator detected adding and removing Pulse Camera in Control Center. Lock Screen widget placement, physical thumb reach and spoken VoiceOver remain unverified. [Previous tip](../screenshots/validation/about/quick-capture-tip.png) · [Unfinished tip](../screenshots/validation/about/tips-unfinished.png) · [Completed list, collapsed](../screenshots/validation/about/tips-collapsed.png) · [Completed row at maximum text size](../screenshots/validation/about/after-accessibility.png) · [Backups & logs](../screenshots/validation/about/after.png)

The guide links to the Action button, the widget beneath the Lock Screen clock, either bottom Lock Screen control, Control Center, and screen recording. It checks the iOS version, device model and the extensions in the installed Pulse app. On iPhone Duo the guide leads with the widget beneath the clock and also offers Control Center. The steps show both the [Settings search result](images/ios-camera/action-settings.jpg) and the [selected Pulse Camera control](images/ios-camera/action-pulse-camera.jpg).

Open the editable project you want to collect beats into. On an unlocked iPhone, a camera shortcut opens the standard recorder for that project. A locked camera session collects beats into its own new project after unlock. To collect something you see in another app, touch and hold **Screen Recording** in Control Center, choose **Pulse** and tap **Start Broadcast**. Stop the broadcast and return to Pulse to import the recording. Change projects by opening another editable project in Pulse.

The guide keeps Back, Next and Close at the bottom. Screenshots can be enlarged with a tap. The iPhone 17 Pro simulator covered the full guide at default text size and the About, overview and Action button steps at maximum Dynamic Type. The iPhone SE simulator covered the smaller screen and Home button instructions. Physical thumb reach and spoken VoiceOver still need a device check. [Guide overview](images/ios-setup/overview-after.jpg) · [Largest text](images/ios-setup/overview-large.jpg) · [Smaller phone](images/ios-setup/se-overview.jpg)

Individual guides can be opened with links such as `pulsecam:///ios-setup?topic=action-button`. The other topic names are `lock-screen-widget`, `lock-screen-control`, `control-center`, and `screen-recording`.

## iOS system camera controls

On iOS 18 and later, the **Pulse Camera** control opens the standard recorder when the
iPhone is unlocked and the capture extension when it is locked. iOS owns the placement
and authentication screens. An open recorder keeps its current draft.

| Entry point | Setup and use |
| --- | --- |
| Widget beneath the Lock Screen clock | Touch and hold the Lock Screen and tap **Customize**. Tap **Add Widgets** or the existing widget row, choose **Pulse**, and tap the circular **Pulse Camera** widget. Close the picker and tap **Done**. Tap the placed widget and unlock if prompted to open the standard recorder. On iOS 26, if the widget row is near the bottom, drag the row beneath the clock while customizing. |
| Bottom Lock Screen control | While customizing, choose **Pulse Camera** for either bottom control. Press and hold it to open the recorder. |
| Control Center | Open **Add a Control**, choose **Pulse Camera**, then tap the placed control to open the recorder. |
| Camera Control on supported iPhones | In **Settings → Camera → Camera Control**, select **Pulse**. Use the configured click to open the camera. |
| Upper-left Action button on supported iPhones | In **Settings → Action Button**, swipe to **Controls**, tap **Choose a Control**, and select **Pulse Camera**. Press and hold the physical Action button to open the recorder. |

Open Pulse once while unlocked and allow camera and microphone access. The first Action
button hold launches the camera. Release the button and wait for the live preview.

With the camera live, hold the circular shutter to record and release to finish the clip.
A fresh hardware shutter press delivered to Pulse supports the same hold gesture.
A quick hardware click starts a hands-free take, and a second quick click stops it. The on-screen
shutter is near the bottom. The locked recorder keeps the numbered beats from the current
session in a strip below it. **Open Pulse** below the strip asks iOS to unlock the app.
After unlock, the library imports the beats into one new local project in recording order.
[Saving locked sessions](persistence.md#lock-screen-recording-sessions-on-ios) ·
[Apple’s Camera Control guidance](https://developer.apple.com/design/human-interface-guidelines/camera-control)

In the **unlocked recorder**, open a project with clips or record your first beat. Lightly press
the lower-right Camera Control to show **Insert Position**. If another adjustment is selected,
lightly double-press to see the controls, slide to **Insert Position** and lightly press to select it.
Slide to the gap where the next take belongs. The cursor moves in the lower clip strip.
For example, to add a take before a clip named **Crossing**, slide to **Before Crossing**, then
fully press and hold Camera Control to record. Release to finish. You can also tap a gap
between thumbnails or drag the insertion cursor. VoiceOver can adjust it one position at a time.

On the iPhone 17 Pro simulator, tapping the gap between clips 1 and 2 moved the cursor to 0:02.
Importing a one-second video there produced clips 1, 4, 2, 3 and left the cursor after clip 4.
The screenshots show the on-screen alternative. The simulator has no physical Camera Control.
[Cursor at the end](images/ios-camera/insertion-cursor-end.jpg) ·
[Gap selected](images/ios-camera/insertion-cursor-between.jpg) ·
[Video inserted](images/ios-camera/insertion-cursor-result.jpg)

On the iPhone 17 Pro simulator running iOS 26.0 at default text size, the circular widget
appeared in **Add Widgets** alongside the existing system controls. A tap on the widget
cold-launched Pulse, and a second tap with the recorder open returned to that recorder.
One tap on Close returned to the library. Both a cold and a warm Control Center launch
reached the same accessible **Start recording** and **Close recorder** buttons. The
simulator preview is black because it has no camera feed.
[Widget chooser before](images/ios-camera/widget-chooser-before.jpg) ·
[Widget chooser after](images/ios-camera/widget-chooser-after.jpg) ·
[Pulse widget in the gallery](images/ios-camera/widget-family.jpg) ·
[Widget beneath the clock](images/ios-camera/widget-placed.jpg) ·
[Standard recorder after launch](images/ios-camera/standard-recorder.jpg) ·
[Control Center search before installation](images/ios-camera/control-gallery-before.jpg) ·
[Control Center search after installation](images/ios-camera/control-gallery-after.jpg) ·
[Control Center after placement](images/ios-camera/control-center.jpg) ·
[Bottom Lock Screen control before](images/ios-camera/lock-screen-before.jpg) ·
[Bottom Lock Screen control after](images/ios-camera/lock-screen-after.jpg)

The locked recorder’s native overlay was exercised in a simulator host with fixture
beat thumbnails and a black viewfinder. Using the shutter by its accessibility label,
a hold/release produced one fixture beat and two taps produced another. The strip
displayed both numbers and durations. On the 402 × 874 pt iPhone 17 Pro on iOS 26.0,
the shutter stayed in the lower half at default and maximum Dynamic Type, with Flip
and Open Pulse below the strip. At maximum Dynamic Type on the 375 × 667 pt iPhone SE,
the shutter began at y=340 and Open Pulse at y=542. Lock Screen launch, real media,
spoken VoiceOver and physical reach with either hand still require an iPhone check.
[Previous recorder after unlock](images/ios-camera/standard-recorder.jpg) ·
[Recording with one beat](images/ios-camera/locked-recorder-recording.jpg) ·
[Two beats](images/ios-camera/locked-recorder-beats.jpg) ·
[Largest text on iPhone SE](images/ios-camera/locked-recorder-large-text.jpg).
Fixture thumbnails are frames from [Big Buck Bunny, Blender Foundation, CC BY 3.0](../assets/dev/README.md).

On the iPhone 17 Pro simulator, an upward drag of 180 pt starting on the locked
shutter changed the zoom from 1× to 2×. Releasing outside the button finished one
beat. During a tap-started take, another drag zoomed in and back out to 1.4×.
Recording continued after release until the next tap. The labeled Zoom in and
Zoom out buttons beside the shutter changed 1.4× to 2.8× and back. Both buttons
exposed the current zoom to accessibility. At maximum Dynamic Type on the same
simulator, both zoom buttons remained 52 × 53 pt in the lower half.

The simulator host exercised the production shutter input and recorder gesture
handling. A fixture image was scaled by the zoom supplied to a test camera.
The same drag against the previous build left the image at 1×. Lens changes
and zoom in the saved video still need a physical iPhone check.
[Before the drag fix](images/ios-camera/locked-zoom-before.jpg) ·
[After the same drag](images/ios-camera/locked-zoom-after.jpg).
The viewfinder uses a frame from [Big Buck Bunny, Blender Foundation, CC BY 3.0](../assets/dev/README.md).

The tester confirmed that the upper-left Action button and the lower-right Camera Control both
supported hold-to-record in the live recorder on their iPhone. The new insertion picker still
needs a physical slide-and-record check, including thumb reach with each hand.

## Editing project details

The heading above the preview shows the project title used in the library. Tap it or its pencil
to edit the title. The **Description** button in the lower toolbar opens the same **Project details**
sheet with the description ready to edit. From the clip tools, tap **Done** to return to the
main toolbar. **More** brings offscreen tools into view.

The sheet lists the project title, description and each beat’s title in project order. A stable
label such as **Beat 2** identifies each beat even while its title is blank. Use the previous and
next field buttons to move through the sheet above the keyboard. **Save** applies the edits
together. **Cancel** discards them.
[Description in the former heading](images/project-description/title-before.png) ·
[Project title in the heading](images/project-description/title-after.png) ·
[Project title and description fields](images/project-details/project-fields.png) ·
[Numbered beat fields](images/editor-views/beat-fields.png)

On the iPhone SE (3rd generation) simulator with iOS 26.0, typing immediately after opening
the sheet changed the field selected by the entry point. UIKit exposed the title as a heading
and the 44 × 44 pt pencil as a separate **Edit project title** button. Tapping either opened
the sheet with the title field focused. Cancel discarded the edits. Saving
the title, description and three beat names together survived a relaunch. Clearing one beat’s
title preserved the others. At maximum Dynamic Type, the field buttons reached the last
beat and returned to the first. Save and Cancel stayed above the keyboard.
[Numbered fields at maximum text size](images/editor-views/beat-fields-maximum.png) ·
[Actions above the keyboard](images/project-details/largest-text.png)

The earlier description-editor check generated a description from recorded narration without
a supplied transcript. Saving, editing and clearing the wording survived reopening the app.
[Editor before descriptions](images/project-description/editor-before.png) ·
[Generated description](images/project-description/editor-after.png) ·
[Editing above the keyboard](images/project-description/description-keyboard.png)

## Naming a beat

Tap a beat in **Cards** or **Tracks**, or move the playhead to it and tap **Edit**. Choose
**Beat title** in the lower toolbar. Save a name or clear the field to return the beat to
its number. Opening **Beat title** again shows the full name when space is tight.
On the same simulator, a saved name followed its beat through reorder and Undo and survived
relaunch. The recorder strip and edit history used the saved names. The recorder’s
accessibility labels contained the full titles when the thumbnail text was truncated.
[Beat before naming](images/beat-titles/before.png) ·
[Named beat after saving](images/beat-titles/after.png) ·
[Editing one title](images/beat-titles/labels-quick.png) ·
[Named and untitled beats in the recorder](images/beat-titles/labels-recorder.png)

## Switching between Cards and Tracks

In the ribbon below the picture, tap the divided rectangle for **Cards** or the waveform for
**Tracks**. Cards shows the stable beat number above its title. In Tracks, a named beat shows
its title in the video track and preview as the playhead crosses into the beat. An untitled
beat shows its number in both views. Tap the magnet to toggle snapping to nearby transitions.
The editor remembers the view and snap setting when reopened.
[Cards and playback ribbon](images/editor-views/ribbon-icons.png) ·
[Named beat in Tracks](images/editor-views/ribbon-tracks.png) ·
[Preview at an untitled beat](images/beat-titles/labels-unnamed-preview.png)

Hold any of the three icons to open its explanation. After lifting your finger, tap **×**
(**Close tip**) or elsewhere to dismiss it. The controls expose the same text as accessibility
hints and support the **Show help** accessibility action.
[Tracks help](images/editor-views/help-tracks.png) · [Snap help at maximum text size](images/editor-views/help-snap-large.png)

The iPhone SE simulator verified short taps, holding either inactive view and holding the
magnet with snapping on and off. Holding opened help and preserved the selected view and
snap setting. The three targets measured at least 44 × 44 pt. At maximum Dynamic Type all
three explanations and their close buttons fit on screen. The same drag near a cut stopped
at 3.9 s with snapping off and at the 4.0 s cut with snapping on.

These checks cover default and maximum text sizes on the simulator. Physical thumb reach
with either hand, spoken VoiceOver, RTL and Android interaction remain unverified.

## Inspecting the playback preview

Tap the [four corners beside Cards and Tracks](images/preview-zoom/ribbon.png) to expand
the preview. The [full-screen controls](images/preview-zoom/full-screen.png) group **Preview zoom**,
**Play** or **Pause**, **Playback speed** and **Exit full screen** at the bottom. Tap the inward corners
to return to the same editor view. Android Back and accessibility escape also exit full screen.
The player keeps its position, play state and zoom. The Snap magnet returns with its setting intact.

Tap the playback bar to jump to a moment or drag along it to scrub. White ticks mark the
[breaks between beats](images/preview-zoom/breaks.png) throughout a drag. The editor’s Snap
setting controls whether the playhead locks onto nearby cuts. The ticks stay visible either way.
Release to continue playing or stay paused on the selected frame. Screen readers report the current
beat and can adjust **Playback position** in one-second steps. At [maximum text size](images/preview-zoom/full-screen-large.png)
the elapsed time and duration move above the buttons so all four remain centered.

In full screen, tap the left or right third to jump back or forward 10 seconds on release.
The center toggles playback. The [first jump](images/preview-zoom/jump.png) reveals two
columns of 48 pt rows near the height of the tap. To bring them within thumb reach, start
just above the playback bar. The columns stay clear of the bar and the top safe area.
The same six commands are available without a time limit as **Playback position** accessibility actions.

| Tap                   | Left            | Right              |
| --------------------- | --------------- | ------------------ |
| Top · three chevrons  | Previous beat   | Next beat          |
| Middle · two chevrons | Back 10 seconds | Forward 10 seconds |
| Bottom · one chevron  | Back 5 seconds  | Forward 5 seconds  |

Timed jumps use seconds on the edited timeline at every playback speed. Beat jumps use
the start of the adjacent beat. Both stop at the beginning or end and leave Snap unchanged.
[Repeated taps](images/preview-zoom/jump-repeat.png) add up until the direction changes,
you switch between seconds and [beats](images/preview-zoom/jump-beat.png), or a second
passes. The arrows and total then fade. Hold for 2×, pinch and pan still work on the picture.

The five-second and beat shortcuts follow the initial ten-second jump so they can stay hidden
during playback. A high tap can put them above thumb reach. Tap near the bottom to bring them
lower, or use the playback bar to seek directly without the timed sequence.

Tap the speed beside Play in the editor, full screen or the [Export preview](images/preview-zoom/export.png).
The [speed menu](images/preview-zoom/speed-menu.png) has nine presets from 0.5× to 3×.
Choose [Custom](images/preview-zoom/custom.png) to type a speed in that range with up to
two decimal places. **Apply** and **Cancel** sit above the keyboard. The speed is shared
across projects and app restarts. Narration keeps its 1× recording clock.

Hold the full-screen picture for **2×** playback. Release to return to the selected speed
or, if you started paused, to pause again. To keep playing at double speed, select **2×**
in the menu. Preview speed leaves clip edits and the exported video unchanged.

On a supported iPhone or iPad, start playback in the standalone editor, full screen or
the Export preview and go Home. With **Start PiP Automatically** enabled, iOS can move
the video into Picture in Picture. The floating window and its controls belong to iOS.
Use the return control or reopen Pulse to get back to the lower playback controls.
Closing the window while Pulse is in the background pauses playback. Automatic Picture in
Picture stays off for paused previews, while narrating and in embedded editors.

The editor sends the edited video and its soundtrack to the window. Inspection zoom
and overlays rendered by the editor, including captions and callouts, stay in Pulse.
The Export preview uses the finished file.

Tap the magnifying glass beside Play to open **Preview zoom**. Use **+** or **−** to zoom
between 100% and 400%, then use the arrows to look around. **Done** closes the controls
and keeps the current view. **Fit** restores the full frame at the current playhead.
The same controls work while playing or paused. Zoom resets when you reopen the editor.

You can also pinch the picture and drag to pan. In full screen, you can drag across captions
and spotlights without editing them. In the editor, start a pan away from captions and fixed
spotlights, which have their own drag controls. Placing a spotlight or choosing its shape
returns the picture to Fit. Zoom leaves the crop, export and timeline scale unchanged.

On an iPhone SE (3rd generation) simulator running iOS 26.0, a pinch enlarged the
[paused frame on main](images/preview-zoom/before.png) to [265%](images/preview-zoom/zoomed.png).
Pinching during playback kept it running. At 250%, a pinch starting on a caption or fixed
spotlight left its position unchanged, and one-finger drags moved each independently.
With Snap on, a 77-point scrub landed on the 3.0 s cut. With Snap off, it stopped at 2.9 s.

At default and [maximum Dynamic Type](images/preview-zoom/ribbon-large.png), the seven ribbon
buttons measured at least 44 × 44 pt and sat below the midpoint in the main editor. The time
sat above the buttons and all [eight zoom controls](images/preview-zoom/controls-large.png)
fit in the bottom panel. Entering and leaving full screen kept playback running, and a paused
frame stayed paused. A pinch in full screen carried the new zoom level back to the editor.
In full screen the adjustable bar measured 323 × 44 pt and each of the four centered buttons
measured at least 44 × 44 pt. Scrubbing near a cut landed at 3.0 s with Snap on and 3.1 s with it off.
A moving marker in a simulator recording advanced at 1.37× before a hold, 2.00× during it
and 1.36× after release. Holding from pause returned to a still frame. Custom 1.37× survived
relaunch and appeared in Export. Choosing 0.75× there updated the editor on return.
The [custom keyboard at maximum text size](images/preview-zoom/custom-large.png) left both actions visible.

On the same simulator, a continuous drag from 8 to 45 seconds crossed three visible marks
on the [previously unmarked bar](images/preview-zoom/breaks-before.png). Taps near the marks landed
at 14, 26 and 43 seconds with Snap on and 14.1, 26.2 and 43.1 seconds with Snap off.
Three quick taps added 30 seconds during playback and from pause. The bar, marks and
[jump controls at maximum text size](images/preview-zoom/jump-large.png) stayed clear of one another.

The SE simulator reported Picture in Picture unavailable. Returning from Home left the
player paused [before](images/preview-zoom/pip-before.png) and
[after](images/preview-zoom/pip-fallback.png) the update. With a sample clip on a physical
iPhone, the editor and Export players both advanced at 1.25× while another app was active.
Export reported Picture in Picture starting and stopping on return, with playback continuing.
The physical test used an isolated player screen. The system window’s controls and audio
output still need a hands-on check.

With the narration controls open, the ribbon can sit higher. **Done** returns to the main editor.
Physical reach with either hand, spoken VoiceOver and RTL interaction remain unverified.

## TimeHuddle native return (#347)

The native pairing sheet has full-width buttons to connect with return, connect without return,
or cancel. Export keeps **Back to TimeHuddle** directly above its lower Back control after
delivery to the project's place. A missing app leaves those controls available. The web return
has its own browser button. On the 402 × 874 pt iPhone 17 Pro simulator at maximum accessibility
text size, the registration buttons began at y=649, 712 and 776. The return action began at y=724
and Back at y=787. Physical thumb reach remains unverified. [Pairing and recovery screenshots](native-return.md#simulator-verification)

## Inspecting editor Undo and Redo

Tap **Edit history** between the editor’s Undo and Redo buttons, or hold either arrow to open its list.
Private documents open **Timeline** first. Shared documents open **Shared** first. In **Undo** or **Redo**, the first row
is the next edit that arrow will apply. Tap a row with a timeline location to close
the sheet and move the playhead to that beat. This works for earlier entries too. A subsequent
tap on the arrow applies the first step, regardless of which entry you inspected.
For a caption sentence split or merge, the jump takes you to the word where the boundary changed.
If a later split or cut moved a caption or spotlight onto another beat, its history entry jumps to
the surviving footage. When Pulse can locate the beat but cannot recover the changed word’s exact
time, the entry says **Beat start**.

Both history lists open in the lower half of the screen. Full-width rows can be tapped from either
side. **Close** sits at the bottom, with page buttons beside it for longer lists. Draft-wide edits
and absent beats still appear in the list.

On the iPhone 16e simulator running iOS 26.0, selecting the older caption edit moved the playhead
to 0:04.7 on beat 2. Selecting the newer split moved it to 0:13.4. Both edits were still present.
Two taps on Undo reversed the split and the caption edit in order. Redo history then showed the
caption first and the split second.
[Before](../screenshots/validation/history-preview/before-timeline.jpg) ·
[Undo history](../screenshots/validation/history-preview/undo-history.jpg) ·
[Jump to the caption](../screenshots/validation/history-preview/caption-jump.jpg) ·
[Redo history](../screenshots/validation/history-preview/redo-history.jpg)

On the same simulator, a beat trimmed to source 0:02–0:06 had its first caption sentence split
at source 0:04. The history row showed 0:02.0, and tapping it moved the playhead there. The saved
caption and undo stack stayed intact.
[Before the fix](../screenshots/validation/history-preview/sentence-split-before.jpg) ·
[Corrected jump destination](../screenshots/validation/history-preview/sentence-split-after.jpg)

At maximum Dynamic Type on the same 390 × 844 pt simulator, the lower page buttons reached all
14 entries. The accessibility tree exposed each jump destination, both direction tabs and Close.
With RTL enabled at default text size, the direction tabs mirrored and the caption jump landed
at the same time. Actual thumb reach and spoken VoiceOver navigation still need a physical check.
[Largest text](../screenshots/validation/history-preview/largest-history.jpg) ·
[NASA speech fixture](../scripts/make-speech-fixtures.py)

### Undo a deleted clip

On an iPhone 17 simulator running iOS 27.3, a private three-clip draft started with **Opening**
at 1.2×. In **Edit**, selecting **Interview**, tapping **Delete**, then **Undo**
[previously reset Opening to 1× and left Interview missing](images/undo-delete/before.png).
With the fix, [Delete](images/undo-delete/deleted.png) removes Interview and
[Undo](images/undo-delete/undone.png) restores it between Opening and Closing.
The editor kept Opening at 1.2×. After Redo and a full app relaunch,
[Undo still restored Interview](images/undo-delete/restored-after-reopen.png).
All three recording hashes and clip rows matched the state before deletion.

After [three consecutive deletions](images/undo-delete/removed-all-history.png), the editor
stayed open with Undo enabled. The test restarted the app with an empty timeline and restored
all three clips with three taps. The fourth tap reversed the earlier speed change.

The test used the lower toolbar’s Delete, Undo, Redo and Edit history controls at default
text and exercised history and replay at Accessibility Medium. The
[Undo list](images/undo-delete/undo-history-large.png) names the missing clip. The
[Redo list](images/undo-delete/redo-history.png) offers a jump to the restored clip.
Close sits below both lists. The simulator used accessibility identifiers and labels.
The editor’s Delete button also provides a tap alternative to dragging a clip to the
recorder’s trash. Recorder drag behavior on hardware, reach with either hand, spoken
VoiceOver, small screens, Android and RTL remain unverified.

### Restore a deleted clip without undoing later work

Open **Edit history → Undo history** and find the **Delete clip** entry. Tap the **Restore** button
that names the clip. The sheet closes and the clip returns to the timeline. This adds a new step.
**Undo** removes just the restored clip. If there are steps in Redo, the sheet warns that restoring
will clear them.

On an iPhone 17 simulator running iOS 27.3, the test deleted **Interview**, then changed **Opening**
to 1.2×. The [previous history row](images/undo-delete/restore-before-history.png) only reported
that Interview was absent. [Restore Interview](images/undo-delete/restore-after-history.png)
put it back between Opening and Closing and kept the speed change. Undo, Redo and relaunch
preserved the three original recording files. Three taps on Undo then reversed the restoration,
the speed change and the deletion in order.

The simulator activated **Restore Interview** by its accessibility identifier at default text and
[Accessibility Medium](images/undo-delete/restore-after-history-large.png). The button was 354
points wide at both sizes, directly above **Close** in the lower half. Physical reach with each
hand, spoken VoiceOver, small screens, RTL and Android remain unverified.

On the same simulator, [Shared](images/undo-delete/shared-history.png) and
[Shared at Accessibility Medium](images/undo-delete/shared-history-large.png) showed both
edits made before starting collaboration. **Restore Interview** brought the clip back between
its neighbors and preserved Opening at 1.2×. The sheet explains that this changes the timeline
for everyone. The owner could still inspect personal Undo and Redo, and the restored recording
survived relaunch. Guest recovery was exercised with simulated peer connections.

On an iPhone 17 simulator running iOS 27.3, an in-place upgrade kept the same footage,
deletion and later speed edit. The clock opened the private [Timeline](images/undo-delete/personal-timeline.png)
at Large and [Accessibility Medium](images/undo-delete/personal-timeline-large.png).
The accessibility tree exposed the Timeline history tab, Restore Interview and Close.
Restore retained Opening at 1.2× and restored Interview in its original position.
Relaunch retained the restore, and the arrows undid and redid it. Physical reach, spoken
VoiceOver, RTL and Android interaction remain unverified.

## Recorder Undo and Redo

Undo sits beside the shutter. After an undo, Redo appears between Undo and the shutter. Each
arrow has a 44 pt target on iOS and a 48 dp target on Android (#368). The recorder reserves
space for both so neither Undo nor the shutter moves. **More → Edit** opens the editor at the
insert cursor and stays available when Undo removes the last clip. Redo can restore that clip
on either screen. **More → Export** requires at least one clip.

The [previous design](../screenshots/validation/recorder-history/approved-mockup.png) shows both
arrows over the camera preview. The iPhone SE (3rd generation) simulator at 375 × 667 points on
iOS 26.0 shows the recorder
[before](../screenshots/validation/recorder-history/before.png) and
[after an undo](../screenshots/validation/recorder-history/after-undo.png). Undo and Record
held their positions through the final clip. All four footer controls fit at
[maximum Dynamic Type](../screenshots/validation/recorder-history/large-text.png).
The mirrored controls also supported Undo and Redo in RTL. Actual thumb reach with either hand
remains a physical check.

## Voiceover correction and captions (#224, #345)

The narration panel offers Start/Stop alongside hold-to-record. **Across beats** also offers
**Fit to beat**. At default sizes Undo/Redo, Mute take, Fit to beat and Transcript share
a row of tools. At large text sizes, Previous/Next tool pages through the available actions. Both timing choices stay above Hold, Start/Stop and Done. After Undo,
Redo appears next to it on the same tool page. Undo follows the take at the playhead, and
Redo selects the restored take at its end. The transcript sheet has lower controls to step through takes and words, retake from the selected
word, edit its text, rename a recording, or restore the source speed. Done and the word editor’s Cancel/Save
actions sit outside the scrolling options. The model picker has a lower Back to transcript
button. After a picture cut, the surviving audio remains available through the same take and word controls. Undo and Redo of a transcript cut restore and reapply both tracks. Physical reach with each hand remains unverified. See the [simulator evidence](../screenshots/validation/voiceover-corrections/README.md)
and the [voiceover workflow](voiceover.md).

If [narration fails](voiceover.md#when-retry-appears), **Retry** replaces Hold and Start in the
lower row. **Done** stays beside it, above the scrollable explanation. The same explanation
is available as the accessibility hint on Retry. An Android 16 emulator fixture passed
the same simulated preview error to the old and new narration controls. The explanation
fits at [default text size](../screenshots/validation/android-preview/retry.png).
At [2× text size](../screenshots/validation/android-preview/retry-large.png), the last line
is partly clipped until the message is [scrolled](../screenshots/validation/android-preview/retry-large-scrolled.png).
Retry and Done stay visible. These captures show the isolated controls. Full-editor layout
in the failure state, screen-reader announcements and physical reach with each hand still
need verification.

In the editor, tapping a frame in the video strip opens the tools for that clip. The lower
**Done** and **Edit** buttons also switch to the clip at the current playhead. The direct
frame tap uses the filmstrip gesture surface. The timeline’s accessible precision controls
remain part of the editor audit below.
The **Snap** magnet in the playback ribbon is available in both views and while narrating. With larger
text or a narrow screen, the time readout moves to its own row above the buttons. On the
667-point iPhone SE simulator, build 4315 placed the magnet above the midpoint when the
idle Voiceover panel was open. **Done** returned to the main editor, where the center of the
magnet was 385 pt down the screen at both default and maximum text size. Physical thumb
reach with either hand remains unverified. [Earlier simulator measurements](../screenshots/validation/voiceover-corrections/snap-simulator-report.json)

On the Crop screen, Cancel and Done are still at the top (the deferred P1 item in the audit
below). At large text sizes the title moves under them and the aspect presets wrap onto a
second line, so every preset and Reset stays on screen (#375).

### Correcting captions and cutting video

**Transcript** opens with **Captions** selected. The lower toolbar has labeled icons for
**Edit word**, **Hide words** and **Delete transcript**. **Tools** offers Previous and Next,
a button to select the current word, Listen, and Range as a two-tap alternative to dragging.
Multi-beat projects also offer **This beat** and **Whole Pulse**. **Back to transcript**
returns to the actions with the selection intact.

Switching to **Cut video** clears the selection. Select words or use **Clean up**,
then tap **Review cuts**. The confirmation gives the duration that will be removed
and places **Cut video** and **Cancel** across the bottom. Narration has a separate
[Delete transcript action for the selected take](../screenshots/validation/transcript-delete/narration-after.png), above Done.
[Previous transcript](../screenshots/validation/transcript-editing/before.png) ·
[Previous word selection](../screenshots/validation/transcript-editing/before-selected.png) ·
[Caption tools](../screenshots/validation/transcript-editing/caption-mode.png) ·
[Delete transcript confirmation](../screenshots/validation/transcript-editing/delete-confirm.png) ·
[Cut tools](../screenshots/validation/transcript-editing/cut-mode.png) ·
[Cut confirmation](../screenshots/validation/transcript-editing/cut-review.png)

On an iPhone 16e simulator running iOS 26.0, correcting “Thank” to “Thanks” and hiding
“you” changed the burned-in caption from “Thank you for watching.” to “Thanks for watching.”
Both MP4 exports lasted 4.000 seconds. Cutting the original word “you” in **Cut video**
produced a 3.633-second MP4. One editor Undo restored the full footage with the corrected
captions. The next two Undo actions restored the hidden word and the original spelling.
[Original video frame](../screenshots/validation/transcript-editing/burn-before.png) ·
[Corrected video frame](../screenshots/validation/transcript-editing/burn-edited.png)

On an iPhone SE simulator at the first accessibility text size, the lower **Tools** controls
could select a word and open **Edit word**. With the software keyboard open, **Save** and
**Cancel** were full-width buttons ending at y 359 and y 422, above the keyboard at y 451.
Both returned to the same transcript. At the default text size on the iPhone 16e, canceling
**Delete transcript** kept every word. Confirming it cleared the captions and left every
original word available in **Cut video**. Physical thumb reach with either hand, spoken
VoiceOver, RTL layout and Android interaction remain unverified.
[Compact toolbar](../screenshots/validation/transcript-editing/compact-initial.png) ·
[Word editor with keyboard](../screenshots/validation/transcript-editing/compact-input.png)

On the iPhone 16e simulator, hiding the last four of six words left **Tools** on the
second word. One press of **Previous** reached the first word and disabled **Previous**.
For narration, a simulated storage failure kept the original words and the confirmation
open. After the failure cleared, tapping **Delete transcript** again completed the deletion.
[Confirmation after a failed save](../screenshots/validation/transcript-delete/narration-retry.png)

## Clip and narration audio

In **Tracks**, the waveform and narration speakers control individual items. You can drag
from a speaker to scrub. The speaker targets are at most 40 × 40 pt on video and 40 × 24 pt
on narration. They shrink with short items so a tap cannot toggle a neighboring clip.
Near the edge of the strip, a shortcut can cover part of an item.

For either hand, the lower toolbar offers a labeled alternative. At the playhead, tap
**Edit → Mute** or **Unmute** in **Tracks** or **Cards**. A clip without sound shows a
disabled **No audio**. For a recording, open **Narrate** and tap **Mute take** or
**Unmute take**. At maximum text size, use **Next narration tool** to reach the action.
Use the checkmark to close the beat tools or **Done** to close Narrate.
See the [audio guide](voiceover.md#controlling-audio).

We checked the upgrade from build 4421 on the iPhone 17 simulator (iOS 27.3) and the
iPhone SE (3rd generation) simulator (iOS 17.5). The SE checks included short items and
the labeled controls at maximum Dynamic Type. We checked accessibility labels, scrubbing
and reopening. A Photos import and a new narration recording both started unmuted in
projects with old track mutes. We measured audio in four MP4 exports with the first clip
and first take independently muted and unmuted. A fifth export from a project with both
tracks previously muted had no audio stream. Physical thumb reach with either hand,
spoken VoiceOver and Android interaction remain unverified.

[Before](images/track-audio/before.jpg) · [After upgrade](images/track-audio/after.jpg) ·
[First clip restored](images/track-audio/clip.jpg) ·
[Muted and missing audio](images/track-audio/no-audio.jpg) ·
[Short items](images/track-audio/short.jpg) · [Selected beat](images/track-audio/edit.jpg) ·
[Recording](images/track-audio/recording.jpg) ·
[Narration at maximum text](images/track-audio/se-large.jpg)

On an iPhone 17 simulator with iOS 27.3, we placed a separate “Bird” recording between
two pieces of “Walk”. [Build 4423](images/track-audio/pieces-before.jpg) muted only the
first piece. With [linked pieces](images/track-audio/pieces-after.jpg), either speaker
controlled both “Walk” pieces. We checked the speaker labels after relaunch and measured
the test tones in exported MP4s. “Bird” remained independent. The simulator used a fixture
with explicit recording IDs. The [copy tests](../src/db/project-cut.test.ts) check how
the editor assigns those IDs when it keeps separate ranges.

## Track buttons

In **Tracks** and **Cards**, **Camera** on the left opens the recorder for stills or video.
The right side groups **Screen**, **Videos and photos** and **+** from top to bottom. Shortcuts
and menu entries use the same insertion point. The full **+** menu also includes **Other Pulse**
and **Paste** when available. iOS owns the broadcast confirmation and the Photos picker.

In **Tracks**, tap **Add Spotlight** above Camera to place a spotlight. Tap the picture or use
**Aim with buttons** to choose its position. The microphone below Camera opens **Narrate**. After
**+ → Narrate → Done**, a one-time tip points to the microphone if you have yet to use it.
The tip lets touches through to the controls. Narration becomes available when the picture
preview is ready. Cards reserves space on both edges so the scrolling thumbnails stay clear
of the buttons and the playhead remains centered. In Tracks the filmstrip continues under
the buttons. If a trim handle is behind a button, scroll that cut toward the playhead.

On an iPhone 17 Pro simulator running iOS 26.0, the six Tracks controls and the four Cards
controls use matching 44 × 28 pt pills with separate 44 × 44 pt targets. The compact timeline
stayed 138 pt high. We checked both views and both narration timing choices at default and
maximum Dynamic Type. Camera opened the recorder and the picture button opened Photos.
Close and Cancel returned to the editor. The + menu opened with all available actions. Cards
scrolled to the last clip and back to the start. The simulator could not start a real broadcast.
Camera capture, recording another app, physical reach with either hand and spoken VoiceOver
still need a device check.

On the iPhone SE (3rd generation) simulator at default text size on iOS 26.0, all six Tracks
buttons fit below the screen midpoint. The menu and microphone opened the same panel. After
returning with **Done**, we could tap the microphone with the [tip visible](images/timeline-capture/se-narrate-tip.png).
In an empty project the microphone was disabled and **+** offered capture and import without
**Narrate**.

[Tracks before](images/timeline-capture/before-tracks.jpg) ·
[Tracks after](images/timeline-capture/tracks.jpg) ·
[Cards before](images/timeline-capture/before-cards.jpg) ·
[Cards after](images/timeline-capture/cards.jpg) ·
[Full menu](images/timeline-capture/menu.jpg) ·
[Narration before](images/timeline-capture/before-narrate.jpg) ·
[Narration after](images/timeline-capture/narrate.jpg) ·
[Maximum text](images/timeline-capture/max-across.jpg) ·
[Tracks at maximum text](images/timeline-capture/max-tracks.jpg)

## Editor toolbar follow-up (#337)

The current editor gives contextual tools a full-width lower row above Close, Undo, Redo and
Export. Clip tools start with Delete, Split, Speed and Reset. Done scrolls with the tools;
More/First provide a button alternative to horizontal swipes, including long speed menus.
Only whole tools show: a tool the row's edge would cut is hidden until it scrolls fully into
view, and More pages to the first tool not shown whole (#368; it read "Rese" or "1.2" beside
More). Enlarged labels can grow vertically, and scrolling or tapping gaps does not leave Edit.

This supersedes the compact single-row geometry described in the historical #327 checkpoints
below. The global commands remain lower; actual reach with either hand is still a physical
acceptance check. See [the toolbar validation and phone-test record](testing/editor-toolbar-validation.md)
for the latest-main base, source checks, before/after captures and remaining limitations.

## First implementation scope

The first PR is one cohesive change with guidance, implementation and verification checkpoints:

1. Establish the repository and PR review rule before changing UI.
2. Move recorder Close/Export, editor Close/Undo/Redo/Export, export Close and app-owned permission
   actions into lower control areas. Editor commands and contextual tools share one toolbar;
   caption typing replaces it with Cancel, text entry and Done. Move app-owned screen-recording
   Stop lower. Expose recorder camera tools in an expandable inline lower row that leaves Record
   available. Preserve the existing callbacks and operation guards; Export has at least a
   44-point target, including the editor's compact icon. This PR does not introduce a shared
   footer architecture or redesign destination logic.
3. Open existing library cards and View last summary in the editor. Home's + opens the inherited
   New project chooser: Blank project opens the camera, and creating a new Summary opens its
   collected beats in the recorder. Recording more from the editor remains part of the same
   draft. Preserve explicit host/deep-link recording requests.
4. Record source findings, exceptions and remaining validation below.

This is the first improvement toward #310, not a claim that every operation is now reachable.
Crop manipulation, gesture alternatives, library commands, secondary sheets and a complete
swipe-return redesign remain follow-ups. Validation in the PR must distinguish implemented
behavior, simulator layout/accessibility evidence and actual physical thumb reach.

## Audit baseline and inventory

The original source audit used main at
[`cf6771c0a6b27a4e8dbbdf8105ae4d91a27c4403`](https://github.com/mieweb/pulse/tree/cf6771c0a6b27a4e8dbbdf8105ae4d91a27c4403),
reviewed on 2026-11-25. That remains the historical baseline for the before findings below, not
the current PR base. File links point to the maintained implementation. This inventory is source
evidence, not a device usability result.

PR #327 is rebased onto main
[`7c29eb8`](https://github.com/mieweb/pulse/commit/7c29eb83889d74ebad3c9cac71ec79d363b1d5df),
which includes Summary collection from #332 and durable Undo/Redo from #328. The current
application source is `60aaae7`; `9850893` adds the local phone-test notes without changing it.
Home's New project entry is preserved, existing library cards open Edit, and View last summary
pushes Edit while retaining its form underneath. Blank and newly-created Summary still open the
recorder. Lower Undo/Redo uses main's persistent per-draft history, including retained empty-draft
Redo. Current-base source, simulator and phone-handoff results are recorded below; earlier installs
remain historical evidence.

The preceding Summary checkpoint `d61f31d` was based on main `f3c93ce`, before durable history.
The application checkpoint `87c600a` was based on main `2aad841` and included the
empty-project, keyboard and contrast corrections below. Toolbar validation began at `9710463`
on main `2467627`; the scene-lifecycle rebuild used `b7ab422` / `4e8abc1` on `2aad841`. Those
results, earlier `dce8303` / `3c52200` phone installations and all captures labeled with their
original revisions are historical evidence, not validation of the current durable-history base.

| Screen/state                        | Baseline finding and source                                                                                                                                                                                                                                                                                                                                                 | Decision / priority                                                                                                                                                                                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New recording and existing drafts   | [Home route](../src/app/index.tsx) sends both New and a tapped draft to the recorder. [Recorder permissions](../src/features/recorder/use-recorder-permissions.ts) requests camera/mic when recorder mounts.                                                                                                                                                                | First PR: existing library draft → editor; Home + → chooser → Blank → recorder. Avoid a camera/permission detour when editing. Keep explicit recording entry points distinct.                                                                       |
| Recorder commands                   | [RecorderScreen](../src/features/recorder/recorder-screen.tsx) places Close and Export in `topBar`. Record, Edit, Add, lens chips and clip strip are already lower.                                                                                                                                                                                                         | First PR: lower Close/Export without covering or moving the shutter's gestures. Test single and multiple clips.                                                                                                                                     |
| Editor commands                     | [EditorScreen](../src/features/editor/editor-screen.tsx) places Close, Undo, Redo and Export in its header. Main/clip/caption tools, transport and Add are lower. The editor can remain empty for Redo.                                                                                                                                                                     | First PR: lower normal commands; keep history disabled states, empty-draft Redo and Export availability intact.                                                                                                                                     |
| Export, merge, send and errors      | [ExportScreen](../src/features/export/export-screen.tsx) keeps Close above a non-scrolling content column. Destination chips and send/upload/share/Photos actions sit below preview; Retry can be centered. A required-name field opens the keyboard.                                                                                                                       | First PR: lower return/dismiss command and preserve the primary flow. P1: audit every compact/large-text/keyboard/progress/error combination against [#104](https://github.com/mieweb/pulse/issues/104); scrolling and stable footer may be needed. |
| Export preview/captions             | Export's `MergedPreview` uses native playback controls; `CaptionsNote` places a retry at the preview's top. Embedded captions switch and size-warning Trim are separate actions.                                                                                                                                                                                            | P1: reachable playback, retry and Trim alternatives. Native player chrome is an exception to verify, not evidence that app-owned actions are fixed.                                                                                                 |
| Library global commands             | [DraftsScreen](../src/features/drafts/drafts-screen.tsx) has top Import, Export drafts, Appearance and About, plus embedded Close. New/share FAB (on Android, Save to device beside Share) and [DestinationsFloat](../src/features/upload/pairing/destinations-float.tsx) are lower.                                                                                        | P1: lower library Actions surface; retain New as a clear primary action. Do not compress all header actions into one narrow row.                                                                                                                    |
| Library selection/rename/uploading  | Multi-select keeps Cancel and Select all at top (the title drops under them when it can't fit, #368), Share below. [DraftCard](../src/features/drafts/draft-card.tsx) renames inline after long press or menu choice. [Draft actions](../src/features/drafts/draft-menu-actions.ts) include Duplicate/Delete/Player; uploading locks editing and offers Cancel upload.       | P1: lower selection and project actions, keyboard-aware rename completion. Preserve upload locks and cancellation. Long press remains optional.                                                                                                     |
| Camera tool rail                    | [CameraControls](../src/features/recorder/camera-controls.tsx) centers Flip/Flash/Stabilization/Mic on the right, nudged upward. Flash stays live during capture; other controls have deliberate capture/call locks.                                                                                                                                                        | First PR: expandable inline lower tools with visible state/reason for locks. Preserve Record and live Flash access without a modal over the shutter.                                                                                                |
| Camera zoom/focus                   | [Recorder gestures](../src/features/recorder/use-recorder-gestures.ts) already offer shutter hold-drag zoom, tap recording, pinch and tap-to-focus. [LensSelector](../src/features/recorder/lens-selector.tsx) stays live while recording.                                                                                                                                  | P1: evaluate travel/discoverability before replacing existing thumb zoom. Add lower alternatives for required precision operations; arbitrary preview focus remains a reach gap.                                                                    |
| Recorder clip strip/insertion       | [SegmentBar](../src/features/recorder/segment-bar.tsx) requires hold/drag to reorder and drag-to-trash to delete. [InsertCursor](../src/features/recorder/insert-cursor.tsx) supports dragging, gap taps and screen-reader increment/decrement.                                                                                                                             | P1: selected-clip Move earlier/later/Delete and insertion-point step buttons. Keep drag shortcuts. Screen-reader actions alone do not replace a visible touch alternative.                                                                          |
| Embedded notices and screen capture | Recorder mic/model Download/Not now/Settings/Retry notices sit under the top bar. Screen-recording Stop is near the top in recorder and editor. [ContextBanner](../src/features/recorder/context-banner.tsx) can contain a host link.                                                                                                                                       | First PR: distinct lower Stop screen recording. P1: lower notice decisions and host-link actions. Do not confuse screen Stop with camera Stop.                                                                                                      |
| Permissions                         | [PermissionGate](../src/features/recorder/permission-gate.tsx) has top Close and centered Allow/Open Settings. Recorder-only permission requests are separate from library/editor entry.                                                                                                                                                                                    | First PR: lower app-owned Close/request actions; preserve permission denial and optional-mic behavior. System prompts/Settings remain OS-owned.                                                                                                     |
| Crop and clip/caption tools         | [CropEditor](../src/features/editor/crop-editor.tsx) uses preview pan/pinch. [ClipToolbar](../src/features/editor/clip-toolbar.tsx) and [CaptionTools](../src/features/editor/caption-tools.tsx) are lower horizontal tool rows; caption placement drags on preview.                                                                                                        | P1: lower crop return/confirm controls and button alternatives to geometry changes; test horizontal access to all tools, caption typing and expanded text. Deferred from first PR.                                                                  |
| Add from another Pulse              | [FromAnotherPulse](../src/features/recorder/from-another-pulse.tsx) has top Back/Close/Select all, a scrollable list/grid and a lower Add footer. Copying temporarily blocks dismissal.                                                                                                                                                                                     | P1: reuse the footer for lower Back/Cancel/selection actions; retain copying and partial-import rules.                                                                                                                                              |
| Pairing/destinations                | [PairingSheet](../src/features/upload/pairing/pairing-sheet.tsx) has lower Cancel/Connect (stacked when a label can't fit, #368) or Paste/Cancel. [DestinationsSheet](../src/features/upload/pairing/destinations-sheet.tsx) has top-right Close and row trash; Remove all is below the list.                                                                               | P1: stable lower dismissal/action footer when sheets expand; preserve server identity, selection and trust decisions.                                                                                                                               |
| About/appearance/model settings     | [About](../src/app/about.tsx) and [OnDeviceAiSheet](../src/features/transcription/on-device-ai-sheet.tsx) have top-right Close; copy/logs/backup/trust/model/license actions occupy varying content heights.                                                                                                                                                                | P1: lower Done and reachable actions, preserving model confirmation/removal and server-trust behavior.                                                                                                                                              |
| Onboarding                          | [OnboardingScreen](../src/features/onboarding/onboarding-screen.tsx) already separates scrollable content from a safe-area-aware Continue footer. Android Back completes onboarding without opening recorder.                                                                                                                                                               | Preserve this useful footer pattern. P2: decide whether iOS needs a visible lower View projects/skip equivalent.                                                                                                                                    |
| Storage recovery                    | [RecoveryScreen](../src/core/recovery/screen.tsx) centers messages and actions. Standalone Restore and embedded Close use that layout.                                                                                                                                                                                                                                      | P1: lower action footer with readable recovery guidance; retain backup/failed-flow semantics.                                                                                                                                                       |
| Generic menus/tips/toasts           | [ActionMenu](../src/components/action-menu.tsx) is an anchored Android popover; iOS [DraftMenu](../src/features/drafts/draft-menu.ios.tsx) and [PlusMenu](../src/features/recorder/plus-menu.ios.tsx) use native menus. [Tip callouts](../src/features/tips/tip-callout.tsx) dismiss beside their anchors; [Toast](../src/components/toast.tsx) has its own actions/escape. | P1: inventory action reach as menus grow and overlays appear. A lower trigger can open an upper menu. Recheck toast/control overlap under #104.                                                                                                     |

The existing [SheetBody](../src/components/sheet-body.tsx) and
[sheet-fit policy](../src/utils/sheet-fit.ts) handle content-sized versus full-height scrolling;
they do not guarantee a lower fixed action footer. Reuse the onboarding and Add-from-another-Pulse
footer patterns where appropriate. Existing effective touch areas and accessibility labels must
survive repositioning; controls that already have sufficient target size can still be too high.

### Additions inherited from the refreshed main

- [PR #328](https://github.com/mieweb/pulse/pull/328), addressing
  [#325](https://github.com/mieweb/pulse/issues/325), ships durable Undo/Redo. Migration 22,
  per-draft checkpoints, retained Redo media and `.pulse` transfer are inherited unchanged;
  see [persistence](persistence.md#editor-operations-and-undo). The lower commands call the same
  [history hook](../src/features/editor/use-editor-history.ts); its existing readiness guard
  still waits for the draft and successful parent-row data before opening durable history.
  Empty standalone entry separately distinguishes an unknown parent from a confirmed missing
  parent without latching the permission to remain empty. Verify close/reopen, app restart,
  additions and empty Redo on this base; prior session-history native checks are historical,
  not proof of persistent-history integration.
- [PR #332](https://github.com/mieweb/pulse/pull/332) adds the
  [New project route](../src/app/new-project.tsx) and
  [chooser/Summary form](../src/features/project-summary/new-project-screen.tsx). Home's + now
  reaches that chooser; Blank project and newly-created Summary open the recorder. This PR's
  small route integration sends View last summary to Edit using the existing push, preserving
  the form underneath. Summary selection, copying, timestamps and data queries remain main's
  implementation; see [persistence](persistence.md#summary-projects).
  The [updated chooser](../screenshots/validation/desktop-remote/README.md#project-choices-and-scanner-preview)
  puts Blank project, Summary and the optional Desktop remote in a bottom sheet with a fixed
  Cancel. Summary has a lower Back button alongside the existing count/error/Create controls.
  **P1 under #310:** name entry, last-summary review, mode selection and Select all occupy
  scrolling content. Physical reach with both hands and screen-reader behavior remain unverified.
  The [inline date calendar](../src/features/project-summary/summary-date-range.tsx) is app-owned,
  including month arrows, day cells and Today/Yesterday shortcuts; it is not an OS-picker
  exception. Review lower reach, keyboard states, selection and date/month controls while
  preserving the busy-copy dismissal lock. Exercise Back and Cancel with the keyboard visible.
  In **+ → Mac display**, the [audio choices](../screenshots/validation/desktop-remote/README.md#choose-an-audio-input)
  sit above the fixed shutter. Start and Stop provide a tap alternative to holding. Back
  remains at the bottom after the transfer. Both choices stacked at Accessibility Large
  on iPhone 16e Simulator. Verify VoiceOver and physical thumb reach with each hand.
- [PR #326](https://github.com/mieweb/pulse/pull/326) adds direct **Split at playhead** to both
  [MainToolbar and ClipToolbar](../src/features/editor/clip-toolbar.tsx), with availability and
  busy guards in the [editor](../src/features/editor/editor-screen.tsx). The integrated lower
  toolbar preserves those actions, callbacks and the accessibility name. Rebased validation must
  cover Split in the main and clip modes, Clips and Timeline views, boundary/disabled states,
  fractional-speed cases, Undo/Redo and horizontal access on narrow phones. Earlier captures with
  fewer main tools do not establish that this row still fits.
- [PR #330](https://github.com/mieweb/pulse/pull/330) introduced the full-height About and
  Release history sheets. See [Reading release notes](#reading-release-notes) for current
  navigation and the remaining reach checks.
- [PR #329](https://github.com/mieweb/pulse/pull/329) adds the Expo scene-lifecycle prebuild plugin
  and requires Xcode/iPhoneOS SDK 27 or later for TestFlight archives. Regenerate the native project
  before rebuilding this base; see [the build instructions](../README.md#getting-started).

## Swipe return and gesture conflicts

Gestures should invoke the same logical operation as a reachable Back/Close button. A gesture
must preserve drafts, respect active operations and avoid changing edits before returning.

| Surface / source                                         | Existing behavior or conflict                                                                                                                                                                   | Follow-up decision / acceptance                                                                                                                                                        |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standalone [navigation](../src/app/_layout.tsx)          | Recorder/export use full-screen modal presentation. Editor and onboarding explicitly disable navigation gestures. There is no explicit common swipe-to-return implementation.                   | P1: verify actual native behavior before claiming swipe support. Add a reserved gesture region only where it can invoke the existing close path safely. Keep lower button alternative. |
| [Embedded flow stack](../embed/src/shell/flow-stack.tsx) | Flow screens disable gestures; back/escape and native host dismissal have flow-specific behavior.                                                                                               | P1: review JS back together with native host dismissal and send/recording guards; never equate closing a sheet with canceling a host request.                                          |
| Recorder preview/shutter                                 | Tap the preview to focus or pinch to zoom. Tap the shutter for a photo or to stop a hands-free take. Hold to record and drag vertically to zoom.                                                | Never make a global vertical dismiss gesture compete with hold/drag recording. Test release/cancel and tap-started takes.                                                              |
| Recorder strip/cursor                                    | Horizontal scroll, hold-to-reorder, drag-to-trash and insertion-cursor drag share the lower region.                                                                                             | Reorder/insertion/button operations must not accidentally dismiss or start recording. Test long projects and edge scrolling.                                                           |
| Editor playback preview                                  | Pinch the picture to magnify it and drag to inspect another part of the frame.                                                                                                                  | The magnifying glass beside Play opens lower, centered controls for zoom, four pan directions, Fit and Done.                                                                           |
| Editor timeline/clips                                    | [TimelineStrip](../src/features/editor/timeline-strip.tsx) scrolls/seeks, pinches, trims and moves captions; [ClipRow](../src/features/editor/clip-row.tsx) scrolls/seeks and holds to reorder. | Reserve navigation gestures away from editing surfaces. Provide explicit lower return and later precision/zoom/reorder alternatives.                                                   |
| Crop/caption preview                                     | Crop pan/pinch and [caption pan/tap](../src/features/transcription/skia-caption.tsx) act directly on media.                                                                                     | No blanket swipe-dismiss over the preview. Cover Cancel/Done and caption keyboard states separately.                                                                                   |
| Secondary route sheets                                   | About, AI, Pair and Destinations use system form sheets with grabbers; some expand to full height for large text or long lists.                                                                 | Test drag-dismiss versus content scrolling, server trust/model confirmation state, and full-height lower Close/Cancel. Do not rely on a grabber alone.                                 |
| Add-from-another-Pulse modal                             | iOS allows swipe-dismiss except while copying. Android Back steps to source list; accessibility escape also steps back.                                                                         | Preserve copying guard and source-list semantics; add lower touch return path and test cancel during selection.                                                                        |
| Menus and native dialogs                                 | Android popover supports backdrop/back dismissal; SwiftUI menus and system pickers/share prompts own their gestures.                                                                            | Test actual system return/cancel routes and document constraints. Do not count backdrop-only dismissal as the required accessible button alternative.                                  |

## Related work and priorities

- **P0 / this PR:** guidance and PR review rule, lower normal core header commands and screen Stop,
  inline lower recorder tools and permission actions, library-open → editor behavior, focused
  regressions and honest validation evidence for the #310 primary flow. On the Summary base,
  New project offers Blank → camera or new Summary → recorder; existing library cards and
  last-summary review → Edit. Explicit Record more, place links and embedded record requests
  retain their recording intent.
- **P1 / follow-ups under #310:** crop/gesture alternatives; full library and secondary-sheet
  action relocation; remaining notices/recovery/error states; and safe swipe
  return with explicit button alternatives. Create focused tickets as these scopes are agreed;
  this document does not imply that they have shipped.
- [#231](https://github.com/mieweb/pulse/issues/231) and
  [PR #246](https://github.com/mieweb/pulse/pull/246) address the different posture where a phone's
  base rests against a laptop and the thumb lies higher. At this audit, #246 is open/unmerged and
  says a moved shutter may cover other controls and still needs iOS/Android device validation.
  Review placement bounds, reset reach, overlap and gesture ownership together before adopting it;
  movable controls are not a substitute for a usable default.
- [#104](https://github.com/mieweb/pulse/issues/104) owns export overflow, sheet sizing and
  pill/FAB/toast overlap. Its older paths predate feature extraction. Recheck against the current
  components instead of assuming every historical finding remains or is resolved. Link repairs
  there rather than opening duplicate overflow tickets.

## Acceptance mapping

These are review gates, not completed test results. The PR records actual commands, captures and
remaining gaps. Source inspection and unit tests cannot establish physical thumb reach.

On the current base, the recording story begins **Home + → New project → Blank project**. Also
check new Summary creation and View last summary → Edit → return to the retained form. The
chooser's remaining reach/dismiss gaps above stay under #310; earlier direct-New-to-camera native
results do not cover this additional screen.

| #310 requirement                                | Required checks for the affected change                                                                                                                                            | Remaining broader work                                                                                |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| New → Record → Stop → Export → destination/send | Single- and multi-clip recordings; lower app-owned controls; no upper Export detour; return retains draft; busy/progress/retry/cancel works.                                       | Verify OS picker/share completion separately and record placement constraints.                        |
| Existing project opens edit                     | Tap library draft → editor without camera/mic prompt; Record more uses same draft; return to project list; explicit host/deep-link recording routes preserved.                     | Additional entry paths only change when their intended operation is editing.                          |
| History and edit preservation                   | Undo/Redo and empty-draft restoration, disabled Export when empty, return/dismiss autosave, keyboard/caption state; retain main's durable checkpoints across navigation/restart.   | Durable history ships in #328; verify its integration rather than treating it as future work.         |
| Either hand and supported phone layouts         | Small and large iOS/Android layouts, safe-area/home indicator, supported text sizes, RTL, labels/focus/disabled states. Actual left/right grip reach must be recorded on hardware. | Full secondary-screen and alternate-posture audit, including #231/#246.                               |
| Swipe return/dismiss                            | Report supported, blocked and unverified surfaces; verify each enabled gesture uses the existing logical close path.                                                               | Gesture-conflict inventory above remains open until each affected surface is implemented and checked. |
| Exceptions and overlap                          | Separate OS-owned dialogs/native chrome from app-owned controls. Record rationale, reachable fallback and linked follow-up for app exceptions.                                     | #104 export/keyboard/long-destination/toast combinations and all deferred sheets.                     |
| Rule carried forward                            | AGENTS rule and PR template apply before UI implementation; every future PR declares applicability or N/A.                                                                         | Review evidence stays with each future UI change.                                                     |

## Compact editor toolbar revision

Feedback on the initial `dce8303` build identified wasted vertical space: contextual tools and
global commands occupied separate bottom rows. The revised editor combines them in one
60-point toolbar, with the safe-area inset applied once:

**Close · contextual tools · Undo · Redo · Export**

This replaces the initial 76-point tools area plus 52-point commands area, recovering 68 points
for the preview and timeline. Contextual tools scroll horizontally in their available space;
the four global commands retain fixed places and at least 44-point targets. Export uses a compact
icon with the same accessibility label. Caption typing replaces the entire toolbar with
Cancel/text/Done above the keyboard. History and navigation callbacks, recorder controls and the
export screen's behavior are unchanged by this revision.

**Remaining horizontal-tool exception:** tools that do not fit require a horizontal swipe in the
lower contextual region. This preserves media space and touch-target size without adding another
row, but there is no visible tap-only alternative for revealing offscreen tools yet. That remains
an exception for review under #310, alongside precision gesture alternatives; a lower menu or
step controls are possible follow-ups. Verify access to every tool, including Done, at narrow
widths, supported text sizes and in RTL, without a scroll activating an adjacent command.

### Current durable-history-base source validation (`9850893`)

All seven full source checks passed at `9850893`, with application source unchanged from
`60aaae7`, on main `7c29eb8` using Node 24.9.0. This includes the inherited durable-history
tests and this PR's navigation, empty-project and export-layout regressions.

| Command                                          | Result                                                                                                               |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `npx tsc --noEmit`                               | Passed.                                                                                                              |
| `npm run lint`                                   | Passed full lint.                                                                                                    |
| `npm test -- --runInBand`                        | 156 suites / 2,304 tests passed; one opt-in PulseVault integration suite / eight tests skipped locally. No failures. |
| `node scripts/gen-protocol-types.mjs --check`    | Generated protocol types are current.                                                                                |
| `npx tsc --noEmit -p embed`                      | Passed.                                                                                                              |
| `npx tsc --noEmit -p embed/packages/pulse-embed` | Passed.                                                                                                              |
| `npm run check:embed`                            | Passed dependency/facade checks and iOS/Android bundle checks (4,243 / 4,152 sources).                               |

These source/bundle results are complemented by the fresh native checks and phone handoff below.
Earlier native results and captures retain their original revision labels. Physical either-hand
reach and the broader #310 exceptions remain user acceptance work.

### Current native checks and phone handoff (`9850893`)

Release simulator and signed iPhone builds used the same frozen application source and the
[test notes](testing/thumb-navigation-test-notes.json) via `PULSE_TEST_NOTES_FILE`. Both native
`EXConstants.bundle/app.config` resources contain the exact eight notes and retain five historical
releases. The simulator's metadata is clean; the phone bundle's dirty flag reflects concurrent
README/audit edits, with app-source hashes unchanged. Apple Development deep/strict signature
verification passed for the phone bundle, Pulse 2.7.0 (1).

On the task-owned 375 × 667 iOS 26 simulator at normal text:

- All eight notes were observed through native accessibility scrolling in About → Release notes.
- A donor clip was copied into an empty project and Undo returned it to empty. After Close and a
  full app termination/relaunch, the empty Home card opened Edit with enabled lower Redo. Redo
  restored the same clip ID and media path; the saved history matched across restart and the
  donor remained unchanged.
- Close/Undo/Redo/Export retained their fixed 44 × 44 targets at `y = 615`; Export was disabled
  while empty. Migration 22 preserved the synthetic library. Fixtures/media/text were restored,
  the owned WDA session/runners stopped, the port released and the simulator shut down.

The signed `9850893` build was installed in place on the requested iPhone, launched without a
debugger and its running process verified. The global device guard returned `released` before
any further work. No phone WDA/XCTest/capture was started. This establishes installation/launch;
real camera, either-hand reach and the other acceptance cases remain for the user. Testing starts
at Home; About → Release notes contains paths, actions, expected results and known limitations.

| App-visible phone test notes                                                                   | Persistent Redo after restarting empty                                                                                    |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| ![Test instructions in About Release notes](images/one-handed-navigation/phone-test-notes.png) | ![Lower Redo remains available after restarting an empty project](images/one-handed-navigation/persistent-empty-redo.png) |

### Earlier Summary-base source validation (`d61f31d`)

This historical checkpoint predates durable Undo/Redo from #328. All seven full source checks
passed on the Summary base `f3c93ce`, application source
`d61f31d`, using Node 24.9.0. This checkpoint preserves Home's New project chooser and new
Summary creation while sending both existing library cards and View last summary to Edit.

| Command                                          | Result                                                                                                               |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `npx tsc --noEmit`                               | Passed.                                                                                                              |
| `npm run lint`                                   | Passed full lint.                                                                                                    |
| `npm test -- --runInBand`                        | 153 suites / 2,184 tests passed; one opt-in PulseVault integration suite / eight tests skipped locally. No failures. |
| `node scripts/gen-protocol-types.mjs --check`    | Generated protocol types are current.                                                                                |
| `npx tsc --noEmit -p embed`                      | Passed.                                                                                                              |
| `npx tsc --noEmit -p embed/packages/pulse-embed` | Passed.                                                                                                              |
| `npm run check:embed`                            | Passed dependency/facade checks and iOS/Android bundle checks (4,236 / 4,145 sources).                               |

The full test run includes main's Summary database/date tests as well as the earlier navigation,
empty-project, export sizing, Split and release-note regressions. Documentation formatting,
local links and whitespace checks passed at that checkpoint. These are source/bundle results;
the following native entry checks used the same earlier base.
Earlier phone builds and captures below retain their original revision labels.

### Earlier Summary-base native entry validation (`d61f31d`)

Before the durable-history rebase, a fresh Release build embedded `d61f31d` (dirty flag from
concurrent docs only); app-source hashes
stayed unchanged. Native accessibility checks on the task-owned 375 × 667 iOS 26 simulator at
normal text passed:

- An existing library card opened Edit with the four fixed 44 × 44 commands at `y = 615`.
- Home + opened New project; Blank project opened the recorder, whose lower Close returned Home.
- Summary source selection copied one synthetic beat into a new Summary and opened the recorder.
- The new Summary's library card opened Edit.
- View last summary opened Edit. Lower Close returned to the same Summary form with Choose
  projects mode and its source checkbox preserved.

Migration 21 preserved the three-project / four-beat test library, backfilled `added_at` and
passed SQLite integrity checks. Summary creation left its source rows unchanged. The owned
fixture/media/text settings were restored with migration retained; WDA sessions/runners ended,
the port was released and the simulator returned to Shutdown. This checkpoint tests entry paths,
not real camera capture or either-hand grip reach; Summary expanded-text/calendar/RTL interactions
and the deferred controls above remain separate acceptance work. No physical device was used.

| New-project chooser retained from main                                                         | Existing Summary review opens Edit                                                                |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| ![New-project Blank and Summary choices](images/one-handed-navigation/summary-new-project.png) | ![Existing Summary in the compact editor](images/one-handed-navigation/summary-review-editor.png) |

### Rebased validation

This section records the earlier `2aad841` base, before Summary collection entered main.
All seven source checks passed at application revision `87c600a`, based on that earlier main.
The correction includes four regressions covering reopened empty projects, parent-query
loading/failure/missing states, parent deletion and default embedded/history behavior.

The same seven checks passed at earlier checkpoints: `9710463` / `b7ab422` had 150 suites /
2,146 tests; `800d16e` had 150 suites / 2,150 tests. The final correction adds export-preview
boundary cases alongside the empty-project navigation regressions.

All seven source checks use Node 24.9.0:

| Command                                          | Result                                                                                                               |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `npx tsc --noEmit`                               | Passed.                                                                                                              |
| `npm run lint`                                   | Passed full lint.                                                                                                    |
| `npm test -- --runInBand`                        | 151 suites / 2,161 tests passed; one opt-in PulseVault integration suite / eight tests skipped locally. No failures. |
| `node scripts/gen-protocol-types.mjs --check`    | Generated protocol types are current.                                                                                |
| `npx tsc --noEmit -p embed`                      | Passed.                                                                                                              |
| `npx tsc --noEmit -p embed/packages/pulse-embed` | Passed.                                                                                                              |
| `npm run check:embed`                            | Passed dependency/facade checks and iOS/Android bundle checks (4,236 / 4,145 sources).                               |

The full Jest run includes main's Split/fractional-boundary and release-note tests plus the new
empty-project regressions. Focused Split/history/anchor/import regressions also passed during the
rebase. Changed-file formatting, local documentation links and whitespace checks pass.

Native iOS Release checks at the first rebase checkpoint `9710463` used task-owned iOS 26
simulators with synthetic local clips. The toolbar geometry and Split/history paths remain
unchanged by the later empty-project correction.

- **375 × 667:** Close, Undo, Redo and Export remain 44 × 44 at `y = 615`, with fixed x positions
  4 / 231 / 279 / 327 at normal and maximum text. Main's Edit, Split and Captions fit at normal
  text. At maximum text, an element-based horizontal swipe revealed the remaining 13 points of
  Captions; its native button opened the model sheet without starting a download.
- **440 × 956:** all four commands remain 44 × 44 at `y = 870`, with fixed x positions
  4 / 296 / 344 / 392. All three Main tools fit at normal and maximum text. Main and Clip Split,
  Undo and Redo restored clip IDs, source windows, ordering and settings. Initial-position Split
  was disabled. Fractional repeat-Split behavior failed as described below.
- Text settings and original synthetic fixtures were restored; owned WDA sessions/runners ended,
  ports were clear and the simulators returned to Shutdown. No physical device was used.

After rebasing onto `2aad841`, Xcode/iPhoneOS SDK 27.2 passed the new SDK guard. Expo prebuild
applied the inherited scene plugin: the generated scene manifest uses `EXExpoAppSceneDelegate`,
multiple scenes are disabled and AppDelegate provides the React Native factory without the legacy
startup block. The scene-lifecycle Release build at `b7ab422` / embedded metadata `4e8abc1`
passed cold launch, Home and Editor background/foreground with the same process, project opening
and lower Close. Its copied EXConstants resource initially retained stale metadata; refreshing
that generated bundle produced the correct `4e8abc1` About metadata with unchanged app sources.
The subsequent empty-project build and check are recorded below.

These checks establish native layout and accessible activation, not actual either-hand grip reach.

**Known inherited Split defect:** at a fractional playhead position, Split can remain enabled
after committing even without a user seek. Repeating it created a roughly 8–9 ms extra fragment
on both simulators, in Main and Clip modes. Undo/Redo restored the exact ordered clip windows.
The Split, timeline-layout and preview-transport logic is unchanged from main `2aad841`. Source analysis indicates a mismatch between the frame-quantized
native timeline boundary and the preserved exact playhead. The source tests pass but do not cover
this native rebuild interaction. A separate Split/preview timing repair and native retest are
needed. The native boundary-state check failed.

The capture below is the first rebase checkpoint `9710463`; it records the compact toolbar,
not the new-project chooser or Summary flows inherited later.

![Rebased compact toolbar including Split](images/one-handed-navigation/editor-after-rebase.png)

The earlier phone handoffs and captures below continue to describe their named pre-rebase builds.
These later historical rebase checks used simulators, not a physical device. Real camera/Record/Stop,
either-hand reach, RTL, Android and the broader audit acceptance work remain unverified here.

### Empty-project review correction (`800d16e`)

Direct library → Edit entry exposed an empty-project regression: deleting the only clip and
closing left a project card whose editor immediately exited on reopening. Standalone Edit now
keeps a valid persisted empty project open with lower Add/Close and disabled Export. It waits
for a successful parent-project read before treating it as missing; loading or an initial read
error does not imply deletion. Confirmed missing projects exit, and permission to edit an empty
project does not enter the history-retention latch. Default embedded behavior, active additions
and Undo/Redo holds remain intact. Anchored empty entry also exposes Add while waiting for the
first clips to arrive.

The Release build from `800d16e` (clean embedded metadata, unchanged source hashes) passed native
checks on the 375 × 667 iOS 26 simulator: Delete the only clip → empty Editor, Close → Home →
reopen empty Editor, anchored/deleted-clip entry with visible Add, donor-project copy → one clip,
Undo → empty with Redo enabled, Redo → one clip and reopen the restored project. A nonexistent
project returned to Home. Export was disabled while empty. Fixtures/text were restored, the owned
session and runners ended, the port was clear and the simulator returned to Shutdown.

![Empty project retains Add and lower Close](images/one-handed-navigation/editor-empty.png)

### Keyboard and screen-recording status corrections (`87c600a`)

Export content now scrolls above its separate lower return footer when the keyboard or expanded
text exhausts the available height. The preview retains its normal space when room is available;
its 9:16 geometry includes the metadata budget and hides the metadata/video when no positive card
can fit. Eleven sizing regressions cover exhausted, negative, invalid and constrained viewports.
Export/send/upload callbacks and guards are unchanged.

A Release build from `87c600a` passed native checks on the 375 × 667 iOS 26 simulator with an
offline synthetic draft requiring a name and exceeding its size limit. At normal and maximum
text, the real on-screen keyboard appeared, typed names were accepted and lower Close returned
Home while the keyboard stayed open. Its native rectangle (165, 382, 45 × 44, including AX rounding)
remained above the keyboard at `y = 451`. A native content swipe dismissed the keyboard and exposed
Share/Photos. The normal 9:16 preview remained visibly positive. This standalone fixture has no
Trim callback; embedded Trim/captions/error combinations remain unverified under #104.

Build metadata names `87c600a` with `dirty: true` from concurrent documentation edits; app-source
hashes were unchanged. The before capture is `800d16e` using the same common keyboard fixture,
which fits in that revision too; it is a layout comparison, not a pictured negative-dimension
failure. Unit boundary cases establish that exhausted preview space is rejected. A settled after capture
was independently repeated through WDA and simctl; their decoded RGB pixels matched exactly,
including the visible keyboard and lower Close. The return action passed again.

| Before (`800d16e`)                                                                                    | After (`87c600a`)                                                                                                     |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| ![Earlier maximum-text export with keyboard](images/one-handed-navigation/export-keyboard-before.png) | ![Scrollable export content with lower return above keyboard](images/one-handed-navigation/export-keyboard-after.png) |

The editor's relocated screen-recording status uses an opaque themed surface and text. Calculated
status-text contrast is 18.82:1 in light mode and 13.94:1 in dark mode; the recorder retains its
over-video glass appearance. Starting, busy and Stop callbacks/labels/targets are unchanged. Color
calculation, type checks and existing regressions cover this variant; live screen recording on
Android/older iOS remains an explicit manual acceptance check.

### Revision validation (`3c52200`)

This section records the **pre-rebase** compact-toolbar build. Its source-check counts, native
measurements and phone installation are historical evidence; they are not results for `9710463`
or its inherited Split and release-note changes.

All seven source checks passed again: root/embed/client TypeScript, full lint, protocol generation,
the embed bundle/dependency check, and Jest (147 suites / 2,100 tests passed; the same opt-in
integration suite's eight tests skipped locally).

Native iOS 26 accessibility checks measured the same 68-point gain on both phone layouts:

- **375 × 667:** preview height increased from 333 to 401 points. Close, Undo, Redo and Export
  share `y = 615`, each an actual 44 × 44 target. Rotate → Undo → Redo → Undo and two-clip native
  export completed through the integrated controls.
- **440 × 956:** preview height increased from 546 to 614 points. The same commands remain at
  `y = 870` in Main, Clip, Captions and Speed modes, including maximum accessibility text. A
  native swipe on the contextual toolbar exposed later tools; a speed change and Undo passed.
- Caption entry still replaces the whole toolbar in source, but its native keyboard state
  remains unverified: selecting the rendered caption word has no native accessibility node.
  Track native caption selection and its keyboard retest under #310. No coordinate fallback
  was used. The existing transport time display also overflows at maximum text; this remains
  a separate open layout finding, while the integrated toolbar fits.

The signed Release from application commit `3c52200` was installed in place and launched on the
requested iPhone, its process verified, and the global device lease returned `released` before
handoff. No physical test/capture runner or debugger was started. Build metadata's dirty flag
reflects concurrent documentation edits; application source hashes stayed unchanged through
both builds. Physical grip/Record/Stop and the broader acceptance work remain user/device checks.

| Initial stacked toolbar                                                                    | Compact toolbar                                                                 |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| ![Initial separate tool and command rows](images/one-handed-navigation/editor-stacked.png) | ![Commands and tools in one row](images/one-handed-navigation/editor-after.png) |

## Initial test build (`dce8303`): observed validation

The initial, pre-rebase test build uses application source at `dce8303` on
[PR #327](https://github.com/mieweb/pulse/pull/327). The signed Release build was installed in
place on the requested iPhone, launched without a debugger, and its running process verified.
No drafts were removed and no physical test/capture runner was started. The shared device guard
returned `released` before handoff. This establishes installation and launch, not physical
left/right thumb reach or camera recording correctness. The coordinates and results in this
section describe that initial stacked-row layout, not the compact toolbar revision above.

Source checks passed: root, embed and embed-client TypeScript; full lint; protocol generation;
and the embed dependency/bundle check. Jest passed 147 suites and 2,100 tests, with the opt-in
PulseVault suite's eight tests skipped locally. Both pinned/latest PulseVault integration jobs
passed in GitHub, along with all nine PR checks at the application-source commit.

Native accessibility checks used task-owned iOS 26 simulators and artificial local clips:

- On the 375 × 667 phone, a library card opened Edit directly. Close, Undo, Redo and Export were
  accessible at `y = 619` with 44-point height. Disabled history commands retained their places.
- Rotate → Undo → Redo → Undo worked through those lower buttons. A two-clip native export
  completed; the lower Share action opened the system sheet, whose down-swipe dismissal returned
  to Export. Lower return controls returned to the editor and library.
- New recording opened an empty recorder. Expanded camera tools were at `y = 531`, the shutter
  at `y = 439`, and Close/Tools at `y = 607`. The shutter was disabled because the simulator has
  no camera; this is not a Record/Stop hardware test.
- On the 440 × 956 phone, editor commands remained at `y = 874` in main/edit modes and at the
  largest accessibility text setting. Recording more opened the same project and returned to
  its existing editor. Expanded recorder tools and shutter stayed in the lower half at normal
  and maximum text sizes, and a single-clip native export completed.
- The large phone's denied-camera gate kept Close and Open Settings at the bottom and returned
  to Home through Close. Simulator camera/microphone permissions and text size were restored
  after this check. The large system share sheet also opened and dismissed through its named
  system dismissal region; its lack of a Close/Cancel button remains an OS-owned limitation.

Before is the cached previous #318 simulator build; after is the initial `dce8303` build with
separate lower tool and command rows. Both captures use the same synthetic two-clip draft on the
small phone. These captures are retained as initial-build evidence, separately from the compact
toolbar above.

| Before                                                                        | After                                                                              |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| ![Editor commands at the top](images/one-handed-navigation/editor-before.png) | ![Initial stacked lower commands](images/one-handed-navigation/editor-stacked.png) |

[Expanded lower recorder tools](images/one-handed-navigation/recorder-tools.png) are captured
separately. Android, physical grip/Record/Stop, live screen-recording combinations, caption
keyboard states, real destination sending and the deferred audit surfaces remain acceptance
work. OS-owned share controls retain system placement and dismissal behavior.

## Adding videos and photos in order

The recorder’s **Add a clip** and the editor’s **Insert at playhead** both offer **Videos and photos**.
Tap items in playback order, then confirm the selection once. The system picker owns the thumbnails,
selection badges, Add and Cancel. Pulse shows the import count on the existing **+** button. Undo
removes the clips from that selection together.

On iPhone and iPad, Photos can download selected originals from iCloud while the picker prepares
the files. Large videos may use cellular data depending on device settings. If Photos needs the
original, Pulse suggests opening the item in Photos first. A connection failure has separate
retry guidance. See the [Photos import troubleshooting steps](../pages/support.html#photos-import).

An iPad Pro 11-inch simulator (iPadOS 27.3) added one local three-second video from the recorder
and another from the editor. The timeline contained both clips. An iPhone 16 simulator (iOS 26.0)
rendered the error banner with simulated Photos errors at standard and Accessibility Medium sizes.
Both messages fit. The banners have no required actions. On a physical iPad, the tester confirmed
that the previously failing import worked in Pulse Nearby 2.10.3 build 6. The retest did not
establish whether Photos downloaded the original or used a cached copy. Spoken VoiceOver and
physical reach with either hand on a phone remain unverified.
[Previous message](../screenshots/validation/ordered-media/photos-before.png) ·
[Original in iCloud](../screenshots/validation/ordered-media/photos-after.png) ·
[Connection failure](../screenshots/validation/ordered-media/photos-after-network.png)

On an iPhone 17 Pro simulator running iOS 26.0 at standard text size, deselecting an item updated
the selection numbers. Adding the remaining red video, yellow photo and blue video inserted them
in that order before the existing clip. One Undo removed all three and Redo restored them in order.
At Accessibility Medium text size the editor’s menu opened, the media action was readable and
canceling the picker preserved the timeline. At the same text size, one recorder import created
a draft with the selected green and red videos in tap order. One Undo removed them together and
Redo restored both. The original screenshots came from a development build that also showed a
spotlight placement command.
[Previous video picker](../screenshots/validation/ordered-media/before-picker.jpg) ·
[Numbered selection](../screenshots/validation/ordered-media/after-picker.jpg) ·
[Timeline after Add](../screenshots/validation/ordered-media/after-editor.jpg) ·
[Menu at Accessibility Medium](../screenshots/validation/ordered-media/menu-large.jpg)

Pulse’s editor controls and the picker’s confirmation button responded to accessibility activation.
XCTest could read the system thumbnail labels but direct activation failed, so the simulator check
tapped their reported frames. Retest spoken selection order with VoiceOver and thumb reach with
either hand on an iPhone. Android picker behavior also needs a runtime check.

## Spotlights and caption burn-in

**+ → Add Spotlight** pauses the picture. Tap to follow a target, or choose **Stay fixed** to mark an area for the rest of the beat. **Aim with buttons** and the lower checkmark let you place the mark with one thumb. The same lower controls can move a fixed spotlight. Selecting its timeline entry opens timing controls and the shape picker. To set either boundary without dragging, play the video, pause, and tap **Start here** or **End here**. Shape icons sit below the paused video. The X and checkmark stay together above the keyboard while editing a bubble. The caption burn-in checkbox is in the lower Captions tools and the project’s caption model sheet. Export also offers the setting.

On an iPhone 17 Pro simulator the picker supported the default and XXL text sizes, including bubble entry, and the button-based Move flow worked at XXL. Physical reach with either hand and spoken VoiceOver remain unverified. [Editor and export evidence](testing/callout-prototype.md)

### Follow target

Choose **+ → Add Spotlight** and tap a detail in the paused picture, or use **Aim with buttons**
and the lower checkmark. Pulse follows from that frame and looks for the target through the
end of the beat. For a static callout that's already on the picture, **Follow target** uses its mark
directly. A manually chosen end time is kept. Placement and analysis both offer Cancel.
If a tap lands on an area with too little detail to follow, **Keep here** saves it as fixed,
**Tap again** returns to that frame, and **Cancel** discards the placement.
The selected spotlight displays the current frame’s confidence. **Review loss** seeks to
the next flagged interval, even when the spotlight is hidden. A temporary loss holds the mark for one second, then hides it until the
target returns. The **Keep loss** checkbox in the lower timing controls keeps the mark visible
throughout a temporary loss. If the target is still missing at the end of the beat, the automatic spotlight and
its timeline bar end at the first frame of that final loss. **Retarget** picks a new reference,
including after the detected end. **Stay fixed** keeps the retained position when that point is inside the picture.
Done returns to the editor, where Undo and Redo replay the change. Platform evidence and reach
checks are recorded in [Follow target verification](testing/spotlights.md).

### Stabilizing a recorded beat

On a video beat, pause on the reference frame, open the clip tools, and choose **Stabilize**.
On a photo, the [updated toolbar](../screenshots/validation/post-recording-stabilization/photo-tools-after.png)
omits the [previous Stabilize button](../screenshots/validation/post-recording-stabilization/photo-tools-before.png).
To narrate a photo, use **+ → Narrate** in either view or the microphone in
Tracks. On the iPhone 16e simulator running iOS 26, both opened the same
**This beat** and **Across beats** controls. Selecting the adjacent video
revealed **Stabilize**.

Tap a detail in the timeline preview to apply stabilization immediately. To aim
with buttons, move the yellow ring with the four arrows and choose the checkmark
(**Apply stabilization**). The ring starts at the center. Each press moves it
2.5% of the picture width or height and announces its position. The X cancels
placement, and Cancel remains available while processing. The timeline marks
the beat with a lock and **Stabilized**.

The iOS picker keeps accessibility focus inside the preview. On the iPhone 16e
simulator running iOS 26 at [default text size](../screenshots/validation/post-recording-stabilization/inline-arrows.png)
and [Accessibility Large](../screenshots/validation/post-recording-stabilization/inline-arrows-large.png), the
accessibility tree exposed the picture, instruction, Cancel, four arrows and
Apply. The buttons placed a target 52.5% from the left and 47.5% from the top.
The saved beat retained those coordinates. Cancel restored the editor controls.
Spoken VoiceOver output and the escape gesture still need verification.

Select the beat and choose **Edit stabilization** to compare the pictures side
by side, remove the effect, or restabilize with different settings. Choose **Tracking details** to scrub the confidence timeline and compare the original target with the tracked region. Choose **Save tracking details to beat** to include the measurements in Pulse exports and reuse them when reopening. Beats without saved measurements recalculate them from the retained source. **More options** in Preview contains **Add as a separate beat** and **Remove stabilization**. Apply and Remove support Undo
and Redo. The primary action and Close sit below the scrollable settings.

The iPhone 16e simulator exercised an [off-center tap in the timeline preview](../screenshots/validation/post-recording-stabilization/timeline-point-picker.png), automatic replacement, and reopening the [locked beat](../screenshots/validation/post-recording-stabilization/timeline-stabilized-lock.png). It also exercised preview, [side-by-side comparison](../screenshots/validation/post-recording-stabilization/compare-beat.png), Apply, reopening a stabilized beat, Restabilize and Remove at its default text size. The reorganized [Preview](../screenshots/validation/post-recording-stabilization/organized-preview.png) and [Tracking details](../screenshots/validation/post-recording-stabilization/organized-details.png) share a fixed footer. On the iPhone 16e simulator Close had 43 points below it at default text size in both views and at Accessibility Large in Tracking details. At Accessibility Large, Close also dismissed the settings view. Physical thumb reach and the updated Android flow still need verification.

Earlier simulator checks of the copy-only workflow are recorded below.

The iPhone 16e simulator on iOS 26 exercised point placement using the direction
buttons, Scene mode at 75% strength, comparison, adding a copy, Undo, and Redo.
The saved beat matched the preview MP4 byte for byte. The Add and Close controls
were also exercised or inspected at Accessibility Large. Full large-text and
physical thumb-reach checks are pending. See the [placement](../screenshots/validation/post-recording-stabilization/point-selection.png),
[original](../screenshots/validation/post-recording-stabilization/original.png), and
[stabilized preview](../screenshots/validation/post-recording-stabilization/stabilized.png).

On the Android 16 emulator, both modes rendered at 75% strength. The editor
played the preview, switched between versions, and inserted a two-second
stabilized copy beside the two-second source. The native Media3 test also
checked decoded pixels across a timed crop change. See the
[Android preview](../screenshots/validation/post-recording-stabilization/android-preview.png).

The preview's confidence timeline supports tap-to-seek and adjustable accessibility
actions. Lower **Back 0.5 s** and **Forward 0.5 s** buttons pause and step through the
clip. **Hide points** clears the tracking markers while inspecting the picture.
[Preview with scene landmarks and confidence](../screenshots/validation/post-recording-stabilization/confidence.png).

### Copy and paste a beat

Select the beat and choose **Copy** beside **Duplicate** in the edit toolbar. **Show more tools**
pages through that toolbar. Move the playhead and use **+ → Paste**. The standalone editor also
offers Paste for a system clipboard image or video. Physical thumb reach with either hand,
large text and VoiceOver remain unverified.

On an iPhone 17 Pro simulator running iOS 26 at default text size, accessibility taps reached
[Copy beside Duplicate](../screenshots/validation/copy-beat/duplicate.png) and
[Paste in the + menu](../screenshots/validation/copy-beat/copy.png).
The [pasted sequence](../screenshots/validation/copy-beat/pasted.png) retained the two-second
trim. With simulator pasteboard permission granted, Paste imported an image and an MP4
from another app. Replacing them with plain text hid Paste.
