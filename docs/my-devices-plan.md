# Pulse My Devices plan

Link your own devices once and choose what each can sync. The goal is for an iPhone, iPad, Android
phone or tablet, Mac or Windows PC to sync directly with another linked device over the local
network. Phones and tablets work together without a desktop. Pulse Desktop will join the same
group on Mac first, then on Windows.

**Available now.** [Link two phones or tablets](persistence.md#link-your-own-devices) by
comparing six digits. Each pair reconnects when both apps are open. Links start private.
[Allow browsing](persistence.md#browse-a-linked-device) to open your drafts on demand from a
specific device. Use [Collaborate](persistence.md#set-up-a-shared-draft) for a guest or a single
draft. Neither choice grants capture or model access.

**Planned.** Add automatic sync settings for selected projects or all owned projects, including
new ones. [Replying](../README.md#publish--pairing) starts a separate draft from a published video.

## Browse and pull from a linked device

Record on an iPhone, open **Home → + → Browse devices** on an iPad, choose the phone and tap
a Pulse. The iPad joins that same draft. The phone can stay in Pulse without someone handling
a second invitation or comparing codes again. Both apps must be open.

- [x] **Grant access once per direction.** Keep new and existing links private by default.
      Let the owner allow a specific linked device to browse and join owned drafts. Explain
      that editors can receive originals and saved history, including deleted footage.
- [x] **Browse from Home.** Show connected devices and their available Pulses, with clear
      offline, empty, denied, incompatible and retry states. Keep access controls reachable.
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
cover the existing and newly linked pairs, pull, playback, revocation, unlinking, repeat opening
and offline editing. The Android emulator check reached discovery but could not complete pairing.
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

Choose by the access you want to grant. Pulse Desktop will support both choices. For example, link
your personal Mac under **My Devices** or invite a studio computer to one draft through
**Collaborate**. Neither choice gives the desktop control of another device. An existing
Desktop remote pairing keeps its original permissions.

**My Devices** links devices you own. They reconnect automatically on the local network until
you unlink them. Each device has separate access settings.

- **No projects** is the default. Linking alone shares no projects.
- **On demand.** Allow browsing. Only drafts you open on that device begin syncing.
- **Selected projects (planned).** Choose which projects this device syncs.
- **All my projects (planned).** Sync every project you own, including ones you create later. Exclude
  projects someone else shared with you.

Grant capture and model access separately. Enabling project sync grants neither permission.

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
      and pending takes without granting new permissions.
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

## Acceptance tests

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
        select the first project. Check that capture and model access still require separate
        grants. Unlink the desktop in **My Devices**.
  - [ ] **Guest desktop.** Invite it to the first project through **Collaborate**. Check that
        it can edit that project but cannot browse the library, control a device or run
        models. End its guest access in **Collaborate**. Repeat with guest access that expires on a chosen date.
  - In each case, verify that the second project stays private throughout. After access ends,
    reconnect the desktop and record a new take in the first project on iPhone. The iPad should
    receive it. The desktop may keep earlier recordings but should receive nothing new.
