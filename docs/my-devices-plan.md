# Pulse My Devices plan

Link your own devices once and choose what each can sync. The goal is for an iPhone, iPad, Android
phone or tablet, Mac or Windows PC to sync directly with another linked device over the local
network. Phones and tablets work together without a desktop.

**Available now.** [Link your own devices](persistence.md#link-your-own-devices) by comparing
six digits. Each pair reconnects directly when both apps are open. Phones and tablets can
[browse each other’s drafts](persistence.md#browse-a-linked-device) and introduce other trusted
devices. Use [Collaborate](persistence.md#set-up-a-shared-draft) for a guest or a single draft.

**Mac test build.** [Link Pulse Desktop](persistence.md#record-a-linked-mac-display) once to
make **+ → Mac display** available automatically. Each linked phone or tablet can preview and
record the selected frame. Pause this permission per device on the Mac. For a project invitation,
use [Shared Pulses → Join a Pulse](../src/features/collab/README.md#shared-pulses-in-pulse-desktop).
Guests get no remote access. Browsing a desktop library and Windows support are still planned.

**Planned.** Add automatic sync settings for selected projects or all owned projects, including
new ones. [Replying](../README.md#publish--pairing) starts a separate draft from a published video.

## Browse and pull from a linked device

Record on an iPhone, open **Home → + → Browse devices** on an iPad, choose the phone and tap
a Pulse. The iPad joins that same draft. The phone can stay in Pulse without someone handling
a second invitation or comparing codes again. Both apps must be open.

- [x] **Browse after pairing.** Start browsing in both directions on new links. Explain
      the scope at code comparison. Offer one visible setup action for older links and keep
      explicit stops intact.
- [x] **Pair each device once.** Exchange public contacts over confirmed, trusted links.
      Each new pair establishes its own connection. Verify offline recovery, independent
      transfers, and that an unlinked pair stays removed through reconnects.
- [x] **Use the Home directory.** Reuse the scrolling list and draft cards, including
      cover images, titles, clip counts, durations and relative dates. Support search,
      refresh and opening a draft without an invitation.
- [x] **Protect the catalog.** Require a completed, authenticated pair and a current grant
      for both listing and joining. Exclude guest projects. Keep draft details and credentials
      out of discovery, logs, the clipboard and other peers. Clear stale lists on disconnect
      or revocation and reject stale requests.
- [x] **Pull into the existing editor.** Start or reuse collaboration on the owner, enroll
      only the requesting editor and resume through normal Sharing. Avoid duplicate drafts
      and preserve ongoing edits, downloads and unrelated invitations.
- [ ] **Check connectivity.** Exercise local Wi-Fi and the Apple peer-to-peer path when no
      access point is available. Wi-Fi must be enabled for direct Apple connections. Keep
      Android interoperability on a shared network and report its separate limitations.
- [x] **Verify and document.** Record automated checks, phone and tablet UI evidence,
      accessibility coverage and remaining hardware checks in the PR. Document how to stop
      browsing separately from revoking an existing editor.

The [device-link tests](../src/features/collab/device-links.test.ts) cover per-peer permissions,
cancellation and stale replies. [Room tests](../src/features/collab/room.test.ts) check the
selected project, owner and grant at admission. [Working document tests](../src/features/collab/working-documents.test.ts)
check the catalog. [Simulator results and UI evidence](one-handed-navigation.md#browse-a-linked-device)
cover upgrading, new pairings, direct transfer while the introducing app is closed,
playback, revocation, unlinking, repeat opening and offline editing. The Android emulator check reached discovery but could not complete pairing.
[RouteCheck](../modules/pulse-nearby/tests/RouteCheck.swift) exercises Apple fallback with the
LAN result hidden on loopback. Physical radio checks remain open.

### Acceptance checks

- [x] Automated checks cover unapproved links, an extra peer, pre-confirmation requests and
      guest project exclusion. Revocation and unlinking cancel unclaimed requests. An editor
      already admitted by the owner keeps project membership until separately removed.
- [x] Pull a private draft and an already shared draft. Edit on both sides, reconnect after
      offline changes and confirm a single shared timeline and playable recordings.
- [ ] On a real iPhone and iPad, repeat pairing, browse, pull and sync on shared Wi-Fi and
      with Wi-Fi enabled but no access point. Check both hands and large text.
- [ ] Check Android and iOS on a shared network. Record any unverified combination explicitly.

## Two ways to connect

Choose by the access you want to grant. For example, link
your personal Mac under **My Devices** or invite a studio computer to one draft through
**Collaborate**. Neither choice gives the desktop control of another device. An existing
Desktop remote pairing keeps its original permissions.

**My Devices** links devices you own. They reconnect automatically on the local network until
you unlink them. Each device has separate access settings.

- **On demand** is the default for new links. Only drafts you open start syncing.
- **Stop browsing** blocks new pulls on that link. Revoke existing editors in Sharing.
- **Selected projects (planned).** Choose which projects this device syncs.
- **All my projects (planned).** Sync every project you own, including ones you create later. Exclude
  projects someone else shared with you.

The Mac enables **Remote recording** for personal links by default, including trusted
introductions. Linking alone starts no preview or recording. Project sync does not change
recording permissions. Model access would need its own approval.

**Collaborate** invites a guest to [edit one Pulse](persistence.md#edit-a-pulse-together).
The planned access choices are one session, until a date or until revoked. Guests can’t browse the
library, control devices or run models. When access ends, syncing stops. Guests can keep
recordings they already received.

## Milestones

- [ ] **Link once.** Add nearby discovery and six-digit confirmation to My Devices on iPhone,
      iPad and Android. Keep QR pairing as a fallback.
  - [x] [Verify linking, relaunch, automatic reconnection and unlinking on iPhone and iPad simulators](one-handed-navigation.md#my-devices).
  - [ ] Verify linking and reconnection between Android and iOS over a local network.
  - [ ] Add QR linking for personal devices and test it with nearby discovery unavailable.
- [ ] **Integrate Pulse Desktop.** Support both personal and guest access on Mac, then Windows.
      Preserve existing [Desktop remote pairings](../remote%20plan.md#lan-pairing-and-recording)
      and pending takes independently of new personal links.
  - [x] [Verify personal Mac linking, automatic preview access, clip import, pause and unlink](one-handed-navigation.md#record-a-linked-mac-display) with a simulator and generated media.
- [ ] **Manage access.** Add per-device sync settings under My Devices. Add guest
      expiration and revocation under Collaborate. Verify that automatic sync skips guest projects.
- [ ] **Capture from the Mac.** In an iPhone project, choose **+ → Mac display**, preview the
      selected region and hold to narrate. Verify that the [recorded take](../remote%20plan.md)
      appears once on each timeline and plays with narration, even after a transfer retry.
- [ ] **Edit across devices.** Check playback, trimming, reordering, narration and undo. Disconnect,
      edit offline and reconnect. Verify the same cut and audio on each authorized device.
- [ ] **Enable Mac processing.** Run Qwen3-TTS and LLM jobs locally on the Mac. Let Astra propose
      edits through MCP only for an authorized project. Preview each proposal and require approval
      before changing the timeline.

## Acceptance tests for planned automatic sync and desktop support

- [ ] **Mobile only.** Link an iPhone, iPad and Galaxy. Verify that no projects sync by default.
      Sync all owned projects to the iPad and only one to the Galaxy. Record in that project on
      iPhone. Once both devices have the take, take the iPhone offline and trim on iPad.
      Verify the Galaxy receives the trim directly from the iPad and sees only the selected
      project. Reconnect the iPhone and verify the trim there.
      Create another project on iPhone and join one as a guest. Only the new project you own
      should appear on the iPad. Neither should appear on the Galaxy.
- [ ] **Desktop access.** Run each case separately with two projects on iPhone and an iPad
      linked to both. Start with a desktop that has no access to either project.
  - [ ] **Personal desktop.** Link it in **My Devices**. Verify that nothing syncs until you
        select the first project. Check that **Mac display** is available before sync,
        pausing it leaves sync active and model access stays off. Unlink the desktop in **My Devices**.
  - [ ] **Guest desktop.** Invite it to the first project through **Collaborate**. Check that
        it can edit that project but cannot browse the library, control a device or run
        models. End its guest access in **Collaborate**. Repeat with guest access that expires on a chosen date.
  - In each case, verify that the second project stays private throughout. After access ends,
    reconnect the desktop and record a new take in the first project on iPhone. The iPad should
    receive it. The desktop may keep earlier recordings but should receive nothing new.
