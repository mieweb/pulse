# Endpoint manager and destination plug-ins

Implementation began November 30, 2026 from Pulse main at
[5076d64](https://github.com/mieweb/pulse/commit/5076d6416127492e15f7632f9e4d1161c03b56a4).
Milestones 0–6 are in scope. Checkmarks record implemented and verified work. Open
items under these milestones include external integrations and acceptance checks.

### Where implementation stands

| Milestone                | Delivered                                                                                                                                                                                                | Open                                                                                                |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 0. Contracts             | Inspected the pinned PulseVault server and TimeHuddle reservation issuer. Defined a mountable Instagram service with a host authentication contract.                                                     | A hosting owner, deployed HTTPS service, approved Meta configuration and professional test account. |
| 1. Storage               | Migration 0028, local endpoint and shared grant records, device-bound credentials, durable recovery of in-flight attachment and removal, and carry-forward from older backups.                           | Production recovery with live credentials.                                                          |
| 2. Configuration         | Home → About → Endpoints provides add, rename, check, reconnect, enable, disable and remove. A separate control opens pending upload links.                                                              | Physical reach in either hand and outstanding accessibility checks.                                 |
| 3. PulseVault            | Register by full server URL or upload link. Existing and newly paired servers appear as **Upload link only**. Protocol checks and the existing named-place reservation flow work with the pinned server. | A reusable account authorization API supplied by the host.                                          |
| 4. Authorization service | The server can mount in an existing signed-in host. Its iOS client uses the system browser, one-use proof-bound callbacks, SecureStore and account-scoped attachment recovery.                           | Hosting integration and deployment.                                                                 |
| 5. Instagram             | A configured iOS build resolves professional accounts, saves a selected account and checks its permissions. The server holds Meta credentials.                                                           | Live Meta login, approved dashboard permissions, public rollout and provider verification.          |
| 6. YouTube               | A configured iOS build obtains read-only channel access directly from Google and keeps the grant on this iPhone.                                                                                         | A real Google iOS client, live test-channel acceptance and public consent verification.             |

### Using this build

1. On Home, tap the **About** icon and choose **Endpoints**. Choose
   **Add endpoint → PulseVault**, then enter a server address or paste a Pulse upload
   link. Review the full address before continuing.
2. Choose the verified server to save it. Open the saved row to rename, disable,
   check or remove it. Enable/disable is an endpoint preference. Existing upload
   links still reach the ticket or check-in their host assigned.
3. On an iOS build configured for Instagram, choose **Instagram**, review the requested
   access, sign in through the system browser, and select a professional account.
   An unconfigured build explains why sign-in is unavailable. Signing out hides
   that owner’s private connections. Signing back in restores their view.
4. **Remove endpoint** forgets this device’s selection. To end Meta access, remove
   the integration in Meta Business Settings and use **Verify access ended** in
   Pulse. Pulse checks the saved token and updates the affected local rows.
5. On an iOS build configured for YouTube, choose **YouTube**. Review the read-only
   access request, sign in with Google and select the channel to save. Check or
   reconnect it from the saved row. **Remove endpoint** forgets the selection on
   this iPhone. **Revoke Google access** ends this Google account’s authorization
   across the Pulse Google Cloud project after confirmation.

The Instagram server code and deployment contract are in [services/social-broker](../services/social-broker/README.md).
The pinned [PulseVault protocol](../pulsevault-mieweb/PROTOCOL.md) exposes a public
compatibility check and per-upload capabilities. TimeHuddle checks the signed-in
user’s rights before issuing a link for one target. It verifies those rights again
at delivery. Its [destination registry at 8948165d](https://github.com/mieweb/timehuddle/blob/8948165d/meteor-backend/server/pulse-destinations.js)
covers tickets and clock actions. Neither inspected revision supplies persistent
PulseVault account authorization to the standalone app.

Standalone iPhone is the validation target. Instagram and YouTube setup are gated off on Android
and web. PulseKit uses its existing host-owned routes and accounts. The existing
Apple share sheet is available from Export. Direct publishing belongs to a later phase.

### Verification

An iPhone 17 Pro simulator running iOS 26.0 registered and checked the pinned
PulseVault server. It also exercised the system-browser sign-in and the actual
broker with a fixture host and two fixture Instagram accounts. The run covered
consent denial, account selection, sign-out, relaunch, ending access and removing
one shared-grant account while keeping the other. For YouTube, the simulator
opened Apple’s sign-in prompt from a configured build, cancelled it, and showed
setup as unavailable in a build without a public client ID. The review controls
were checked at Large and Accessibility Extra Large text sizes. Live Google
authorization remains open. [Simulator evidence and screenshots](../screenshots/validation/endpoint-manager/README.md)

On Node 24.18.0, `PULSE_INTEGRATION=1 npm test -- --runInBand` passed all 186
suites with the pinned PulseVault built from its lockfile. All six Instagram service tests
passed with `node --test services/social-broker/*.test.mjs`. Root and embed
TypeScript, lint, generated protocol checks and the iOS/Android embed bundles passed.

## Outcome and scope

Build an **Endpoints** configuration screen where a person can add, identify,
authorize, rename, enable/disable, reconnect and remove destinations. Implement
providers in this order: **PulseVault, Instagram, YouTube**. Each registered
PulseVault is presented as an endpoint alongside the social accounts; PulseVault
is the name used throughout this plan.

The eventual publishing experience is: author a video/post once, select endpoints,
and let each provider module deliver it. This first release delivers useful
endpoint management and real authorization, without publishing posts. It must
distinguish account connection from publishing permission and delivery readiness.
Existing export, Apple Share, Photos and upload behavior continue working.

Default to one cohesive Pulse PR for this plan. Milestones are implementation and
evidence checkpoints, not instructions to create a branch or PR per milestone.
If a required service change lives in another repository, link that dependency,
explain why it is needed and state deployment order. Do not mark a live integration
complete based only on mocks or an undeployed server contract.

Not included in the initial release: posting, scheduling, simultaneous cross-posts,
caption rendering changes, a ticket/check-in search UI, LinkedIn, downloadable
executable plug-ins, or changes to PulseKit's host-owned account model.

## Starting points to read

These are the existing integration points for this implementation.

| Existing code/document                                                                                                                                                                                      | Why it matters                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [Architecture](architecture.md)                                                                                                                                                                             | Standalone and embedded shells, allowed imports and dependency classification.                             |
| [Persistence](persistence.md)                                                                                                                                                                               | Migration, archive/restore, credential isolation and media retention rules.                                |
| [Destination storage](../src/db/destinations.ts) and [secure tokens](../src/db/secure-token.ts)                                                                                                             | Existing destinations are single-use upload reservations; bearer tokens are stored separately.             |
| [Destination sheet](../src/features/upload/pairing/destinations-sheet.tsx)                                                                                                                                  | Existing view/delete UI; it closes when empty, so it cannot be reused unchanged as the manager.            |
| [Pairing provider](../src/features/upload/pairing/upload-deep-link-provider.tsx), [link parser](../src/features/upload/pairing/deep-link.ts) and [trust](../src/features/upload/pairing/trusted-servers.ts) | Existing link ownership, server consent and named-place behavior. Host trust is not account authorization. |
| [Capabilities](../src/features/upload/core/capabilities.ts)                                                                                                                                                 | Protocol compatibility check; currently not account login or destination-catalog discovery.                |
| [Target provider](../src/features/upload/core/target-provider.tsx) and [export contract](../src/features/export/contract.ts)                                                                                | Boundaries to reuse when publishing is added later.                                                        |
| [Embedded types](../embed/packages/pulse-embed/src/types.ts) and [uploads](embedding/uploads.md)                                                                                                            | Existing host-supplied upload types, contexts, credential refresh and check-in confirmation.               |
| [Project/archive scopes](../src/db/project.ts)                                                                                                                                                              | New endpoint/grant metadata must be classified explicitly as device-local.                                 |

## Design to implement

### Shared vocabulary

| Concept             | Meaning and identity                                                                                                                                                   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider module     | Shipped code registered once under a stable ID: pulsevault, instagram or youtube. Implements the same configuration/authorization lifecycle.                           |
| Endpoint            | One chosen provider resource: a PulseVault server/account, an Instagram account, or a YouTube channel. Has a local UUID and a verified remote identity when available. |
| Authorization grant | Permission to access provider resources. Several endpoints may share one grant; removing one endpoint must not silently revoke the others.                             |
| Target context      | A ticket, check-in, huddle or other place inside an endpoint. Separate from server/account identity.                                                                   |
| Upload reservation  | A short-lived artifact ID and scoped upload capability for one delivery. Never treated as a permanent account login.                                                   |

For PulseVault, retain the full validated server base URL, including scheme, port
and path prefix. The account authority may be TimeHuddle or another host that
issues PulseVault capabilities; record that authority separately from the storage
server when necessary. Do not infer either identity from an unsigned link label.
Do not collapse two servers to the same hostname for deduplication.

Implement a small provider registry and a common lifecycle: begin connection,
complete/cancel connection, inspect identity and permissions, check access,
reconnect, detach endpoint and revoke grant where supported. Provider-specific
forms and API calls belong in the provider module; the common list/detail screen
must not branch on provider names. Use the interface in real configuration flows;
do not add an unused publish method or a general plug-in loading framework.

Each provider exposes supported account types and configuration capabilities.
Track granted permissions separately from capabilities the provider could support.
A connection validated for account identification is not yet authorized or
implemented for publishing.

### Authorization boundary

Use direct PulseVault/host authorization only through a documented server
contract. Instagram uses the **social authorization service** in this repository.
Deploy it under an existing, product-owned HTTPS service that already signs in
users. YouTube uses Google’s native iOS authorization flow directly on the phone.

The Instagram broker handles Meta token exchange, storage and identity lookup. The app stores its broker session credential in SecureStore and
keeps non-secret endpoint/grant IDs in device-local storage. Social credentials
must never be sent to an arbitrary registered PulseVault. Meta explicitly
requires server-side exchange and storage for Unified Login tokens; see
[Meta authentication](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication).

Before integrating the broker, its owner must specify the user/session identity,
connection ownership, environments and callback URLs. Do not substitute an
unauthenticated connection ID for ownership checks or silently invent a new Pulse
account system inside the mobile screen.

The [broker contract](../services/social-broker/README.md) defines the implemented
browser and app operations. Shared resources are returned when the app completes
the authorized connection. Attachments bind the verified owner, installation, grant,
and resource. The provider’s grant management UI handles revocation, and the broker
can verify when the saved credential has stopped working.

### Storage and visible state

Store endpoint metadata in a new device-local table: local ID, provider ID, service
base URL/authority where applicable, remote resource ID, grant reference, nickname,
enabled flag, verified permission summary and last successful check time. Store
grant metadata separately when multiple endpoints share authorization. Never put
tokens, authorization codes or client secrets in SQLite, logs, analytics or
portable draft/library archives.

Expose these states consistently:

| State                        | User meaning                                                                        |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| Saved / authorization needed | Address or resource is saved; account access has not been verified.                 |
| Connecting                   | A bounded authorization attempt is active; Cancel is available.                     |
| Connected                    | Identity and the permissions needed for this configuration release were verified.   |
| Reconnect required           | Credentials are missing, expired without recovery, revoked or lack required access. |
| Temporarily unavailable      | A network/service check failed; retain identity and previous successful check time. |
| Upload link only             | Legacy PulseVault access is limited to an existing reservation.                     |

Enabled/disabled is a separate user preference. Provider setup limitations are
separate from these states. Never label a row Ready to publish in this release.

## Milestone 0 — Confirm contracts and development setup

Owner: implementing developer, with a maintainer/backend owner for service work.

- [x] Create a clean implementation checkout from current main; inspect status,
      submodules and package scripts before edits. Use Node 24 meeting the engine
      requirement, npm and the root lockfile.
- [x] Read the starting-point documents and inspect current PulseVault/host server
      repositories. Record the actual server revisions and supported auth flow.
- [ ] Identify the backend owner for persistent PulseVault authorization: verified
      account identity, scope, expiry, refresh/reconnect, revocation and optional
      target-discovery capability. Do not assume PulseVault supports OAuth.
- [x] Record the contract for older PulseVaults that support only upload links.
      Those remain usable through the existing reservation flow.
- [ ] Identify the social broker repository/owner and its existing sign-in or
      authenticated session mechanism. Define the mobile-to-broker ownership and
      callback contract before implementing provider login.
- [ ] Obtain provider development projects, approved redirect URLs and dedicated
      test accounts through the project owner. Keep secrets in the server's secret
      store; document environment variable names without secret values.
- [x] Record supported launch platforms. Prioritize iPhone; explicitly record
      Android callback/setup coverage and any web limitations.

Exit evidence: linked server/broker contracts, named owners, test-account setup,
callback matrix and an explicit list of external prerequisites. UI and local
storage work can proceed against fixtures while services are prepared; live auth
milestones cannot be declared complete until their services are available.

## Milestone 1 — Provider contract and durable endpoint records

Suggested files: new lifecycle/registry types under src/features/endpoints/;
database-only record types under src/core/types/ if needed;
src/db/endpoints.ts, a focused credential helper, schema and generated migration.

- [x] Define typed provider descriptors, endpoint/grant records, connection results
      and actionable error categories. Keep database code independent of feature
      imports and shell/browser APIs behind injected ports.
- [x] Register PulseVault and Instagram in one registry. Include a visible YouTube
      provider descriptor with its setup gate through milestone 5. Unknown or removed
      providers remain locally removable without displaying private account metadata.
- [ ] Use stable remote IDs for deduplication: full PulseVault service/authority
      plus verified subject, Instagram asset ID, YouTube channel ID. Names and
      nicknames are display data, not identity.
- [x] Add endpoint/grant metadata tables and classify them in LOCAL_TABLES. Update
      schema coverage, backup exclusion, import refusal and local restore/carry
      behavior. Preserve this device's connections during library restore.
- [x] Preserve connections when restoring a backup made before these tables
      existed. Inspect the validated staged-upgrade/carry order: the current
      carryLocalTables helper drops local rows whose tables are absent from the
      staged backup. Add a pre-feature backup fixture and fix that case explicitly.
- [x] Make local-table deletion and reinsertion respect any grant/endpoint foreign
      keys. Test clear/carry/restore with two endpoints sharing one grant.
- [x] Store direct server/session credentials only through SecureStore. Bind each
      credential reference to its provider, authority, owner/resource and generation.
      Provider tokens held by the broker must not be copied to the phone.
- [x] Handle interrupted metadata/credential writes: missing or mismatched secrets
      require reconnection; they must never authorize another endpoint. Make
      removal and targeted orphan-credential cleanup retryable.
- [x] Test duplicate additions, separate servers/accounts, unknown providers,
      failed secure-store writes, interrupted saves/removals and restore with
      missing credentials. Use isolated databases and fake credentials.
- [x] Keep the current connection intact until replacement authorization and remote
      identity are verified. Test cancelled/failed reconnect and a wrong-account
      response; none may silently replace a working endpoint.

Exit evidence: persistence and adapter-contract tests pass; no endpoint records or
credentials travel in a .pulse file/library backup or bind to a different server
after recovery.

## Milestone 2 — Endpoint list, detail and add flows

Suggested files: src/features/endpoints/ screens and contract; thin standalone
route src/app/endpoints.tsx and a menu item under the About icon on Home.

- [x] Make Endpoints available with zero connections. Show an empty state and
      lower Add endpoint action; removing the last row keeps this screen usable.
- [x] Build Add endpoint → choose provider → provider setup → verify identity →
      save. Display unavailable provider setup honestly rather than faking success.
- [x] Show provider, nickname, server/account/channel, enabled state, access status
      and last checked time on list/detail views. Keep secret values out of the UI.
- [x] Add Rename, Enable/Disable, Check connection, Reconnect and Remove endpoint.
      Keep pending legacy upload links visibly separate from reusable connections.
- [x] Distinguish Remove endpoint from Revoke provider access. Before grant-wide
      revocation, show all affected endpoints. Local removal must remain possible
      offline; report remote revocation as unconfirmed until verified.
- [ ] Exercise the real screen/lifecycle using fixture adapters for success,
      cancellation, denial, missing permissions, revoked access, offline, timeout
      and service errors. Fixtures are test-only, not shipping Connected rows.
- [ ] Keep Back/Close/Cancel and primary actions reachable in the lower half,
      including keyboard/loading/error states. Add labels, roles, state and focus
      announcements; check large text, light/dark appearance and RTL layouts.

Exit evidence: simulator screenshots and an accessible end-to-end manager flow
cover empty state, addition, error recovery, reconnect and removal. No provider
publishing controls or media uploads are introduced.

## Milestone 3 — PulseVault provider and legacy-link coexistence

- [x] Accept a server base URL or an existing supported upload link. Validate the
      parsed address, preserve path prefixes and require HTTPS in production;
      retain only explicitly supported local development exceptions.
- [x] Show server identity/consent before contacting an unfamiliar server. Reuse
      existing pairing behavior for legacy links; host trust does not grant account
      access or authorize redirects to another authority.
- [ ] Reuse protocol compatibility checks. Separately validate persistent account
      authorization through the Milestone 0 server/host contract, where supported.
- [ ] Implement connect, check, reconnect, identity verification and removal using
      that contract. Reflect unsupported reusable auth as Upload link only or
      Authorization needed, with a concrete route back to the server for a link.
- [x] Register reusable server/account metadata independently of upload reservations.
      Keep old artifact IDs/tokens in their existing pool; do not reserve another
      artifact merely because a supplied link already contains one.
- [x] Route incoming links through the existing standalone pairing boundary.
      Reuse its parser and validation; do not add a second global link listener.
      Labels and return URLs cannot select credentials or override signed routing.
- [ ] Verify two PulseVaults, two base-path services on one host, repeated links,
      expired links, account changes and incompatible servers. Reconnecting as a
      different account requires an explicit new endpoint/replacement choice.
- [x] Verify removing/disabling a connection does not delete drafts, spend unrelated
      links, cancel existing uploads or silently change a ticket/check-in target.

Exit evidence: real test-server connection lifecycle plus legacy-link regressions.
If only legacy authorization is available, record that limitation; do not check off
reusable account authorization as complete.

## Milestone 4 — Social authorization service and browser handoff

Owner: backend developer for service code; mobile developer for adapter integration.

- [ ] Implement the agreed authenticated broker contract, resource ownership checks,
      provider-grant storage and permitted resource listing. Use separate test and
      production credentials/callbacks and protect server-held secrets/tokens.
- [x] Implement a system-browser authorization port. Provider login must not run
      inside an app-owned WebView; reuse existing browser tooling or add only the
      necessary Expo-compatible dependency.
- [x] Bind both app-to-broker and broker-to-provider transactions to the initiating
      user/session, provider, expected callback and short-lived single-use state.
      Use PKCE where supported by the selected flow, including app handoff where
      applicable. Return a bound one-use result, never provider tokens in a URL.
- [x] Coordinate callback routing at the existing standalone shell/pairing boundary:
      broker/OAuth returns must reach their auth transaction, not the upload-link
      parser or its duplicate-link gate. Preserve ordinary pairing and its single
      listener. Inspect src/app/+native-intent.tsx and pairing's handleUrl for both
      cold and warm launches; update boundary/lint regressions for deliberate changes.
- [ ] Cover cold/warm callbacks, browser Cancel, denial, timeout, process restart,
      replayed/mismatched state and late return after cancellation. Interrupted
      attempts restart safely rather than creating a connected row.
- [ ] Return verified identities, granted permissions, expiry/status and opaque
      grant IDs. Check endpoint ownership on every broker operation, not just login.
- [ ] Implement refresh/check and grant revocation server-side. Distinguish retryable
      failures from revoked/insufficient access; avoid endless refresh retries.
- [x] Define broker sign-out/session expiry behavior: lock access to its endpoints
      until the same owner signs in again. Another broker user must not inherit
      credentials, displayed private account data or connections.
- [x] Test removal/revocation with a grant shared by two endpoints, including
      provider-wide revocation and offline removal. Forget locally without
      claiming remote revocation succeeded.
- [x] Retain a device-local pending-detach marker for offline/failed broker removal
      and reconcile it on reconnect. Broker listing must not resurrect the removed
      endpoint; test eventual detach while another endpoint retains the grant.

Exit evidence: authenticated broker integration tests and a native browser round
trip using a test provider setup. Provider tokens and app secrets remain on the
broker; its mobile session credential is stored only in SecureStore. Codes and
credentials do not appear in ordinary storage, logs, analytics or archives.

## Milestone 5 — Instagram registration and authorization

Use **Unified Login** for this new integration. It supports professional accounts
and requires a business portfolio; a Facebook Page is not required. Customer
access beyond development roles requires the appropriate Advanced Access, App
Review and Business Verification. These are release dependencies, not mobile-code
tasks that mocks can satisfy. See the
[current Instagram overview](https://developers.facebook.com/documentation/instagram-platform/overview).

- [ ] Configure the Meta app and Unified Login configuration with the backend owner.
      Keep this login flow's permissions/token handling together; do not mix it
      with Instagram Login's different permission family or token-expiry rules.
- [ ] Document the exact supported dashboard permission set and why each permission
      is needed. The current default setup requires instagram_basic and
      instagram_manage_messages; remove unrelated optional permissions. If using
      Meta's token-management API, account for business_management. Do not assume
      a basic-only configuration works; document a supported alternative login
      flow with the maintainer if the required permissions do not fit this scope.
      See [setup](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started)
      and [permissions](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions).
- [x] Connect through the broker and implement the Instagram adapter using the same
      manager lifecycle as PulseVault.
- [ ] Request the minimum supported setup/account/health permissions from the
      documented configuration, and explain any mandatory broader permissions.
      Keep content-publication permission as a later authorization step when a
      working publish feature can use it; show current permission status clearly.
- [x] Have the broker resolve allowed Instagram assets, then let the person select
      one. Persist the verified Instagram account ID and display identity; do not
      mistake the Unified Login system-user identity for the Instagram account.
- [x] Retain business/configuration IDs and provider token lifecycle on the broker.
      Map revoked access, removed assets and insufficient permissions to a clear
      reconnect or unsupported-account explanation.
- [ ] Test an eligible professional account, ineligible personal account/no eligible
      asset, multiple allowed assets, denied permissions, account switching,
      refresh/reconnect and removal.
- [x] Record development-role coverage separately from public-customer access.
      Leave public rollout unchecked until the required Meta access is granted.

Exit evidence: live eligible test-account registration, verified selected identity,
relaunch/check/reconnect/removal and honest permission display. Nothing is posted.

## Milestone 6 — YouTube registration and authorization

Pulse is a public iOS OAuth client. The iPhone opens Google in the system browser,
exchanges the returned code using PKCE, and contacts YouTube directly. The Google
account that grants access and the YouTube channel the user selects have separate
identities. The app keeps the former’s credentials in this iPhone’s Keychain.
[Google client-side API access](https://developers.google.com/identity/sign-in/ios/api-access)

### Configure once for a Pulse build

1. In a Google Cloud project for Pulse, enable **YouTube Data API v3**. Under
   **Google Auth Platform**, configure branding and audience. For an external
   app in **Testing**, add the Google account that owns the test channel.
   [YouTube Data API in Cloud Console](https://console.cloud.google.com/apis/library/youtube.googleapis.com) ·
   [Google Auth Platform](https://console.cloud.google.com/auth/overview)
2. Under **Data Access**, configure `openid` to identify the authorizing account
   and `https://www.googleapis.com/auth/youtube.readonly` to list its channels.
   A video upload will need separate consent when publishing is implemented.
3. Under **Clients**, create an **iOS** OAuth client for bundle ID
   `com.mieweb.pulse`. Set the public client ID as
   `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` before running Expo prebuild and bundling
   the app. For the TestFlight workflow, set the same GitHub Actions repository
   variable. Rebuild the native iOS app whenever the ID changes. Expo registers
   the reversed client ID as an iOS URL scheme, for example
   `com.googleusercontent.apps.123-example:/oauthredirect`.
   [Google’s iOS client setup](https://developers.google.com/identity/sign-in/ios/start-integrating)
   This client uses PKCE. A project enforcing Firebase App Check for its iOS
   client also needs an App Check integration before sign-in can succeed.
   [Google’s App Check enforcement guide](https://developers.google.com/identity/sign-in/ios/appcheck/enable-enforcement)
4. With a test channel, run **About → Endpoints → Add endpoint → YouTube**. Verify
   channel ID and title, relaunch, check access and reconnect. For a disposable
   Google account, verify revocation separately after reviewing its project-wide
   impact. External **Testing** refresh tokens with the YouTube scope expire in
   seven days. Review Google’s verification requirements before public launch.
   [Token expiration](https://developers.google.com/identity/protocols/oauth2#expiration) ·
   [Sensitive-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification)

### Acceptance checklist

- [ ] Configure a real iOS OAuth client, test user and channel in Google Cloud.
- [x] Register YouTube through the same manager lifecycle as PulseVault and Instagram.
- [x] Request only account identification and read-only YouTube access.
- [x] Resolve channels with `channels.list(mine=true)`, display eligible resources
      and persist the selected canonical channel ID and title. Explain an empty list.
      [Channel lookup](https://developers.google.com/youtube/data/reference/rest/v3/channels/list)
- [x] Store credentials in device-only Keychain, refresh access, retain the verified
      account’s existing refresh token if Google omits a replacement, and require
      reconnect after access ends.
- [x] Test cancellation, missing permission, empty and multiple channels, expiry,
      wrong-account reconnect, relaunch and removal.
- [x] Explain and confirm Google project-wide revocation and reflect its outcome
      on the affected local channels. [Revocation](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke)
- [ ] Verify live test-channel registration, identity, check, reconnect, removal
      and revocation. Record public-release approval separately.

Fixture tests exercise the Google responses and the real endpoint manager with
SQLite and a Keychain stand-in. They cover denied consent, channel selection,
wrong-account reconnect, missing and rotated refresh tokens, relaunch, interrupted
writes, removing a single channel, and project-wide revocation. The unchecked
items above require Google Cloud configuration and a live Google account.

## Milestone 7 — Integration, documentation and release acceptance

- [ ] Confirm Instagram and YouTube additions required no provider-name branches in
      the common manager and no new runtime publish scaffolding.
- [ ] Re-run legacy pairing, destination selection, uploads, Share/Photos and
      embedded host-service regressions. Preserve host policies and check-in
      confirmation; configuration checks must never perform a check-in action.
- [ ] Update architecture/persistence docs and endpoint user instructions. Add
      before/after native screenshots and an evidence table: provider, environment,
      account type, action, platform, result and remaining release dependencies.
- [ ] Record source checks against the actual PR contents/base using Node 24:

  ```sh
  npx tsc --noEmit
  npm run lint
  npm test -- --runInBand
  node scripts/gen-protocol-types.mjs --check
  npx tsc --noEmit -p embed
  npx tsc --noEmit -p embed/packages/pulse-embed
  npm run check:embed
  ```

- [ ] Run focused database/migration/archive and provider lifecycle regressions
      during development. Check formatting only for changed files and run
      git diff --check. Report skipped integration tests as skipped.
- [ ] If adding a native dependency, classify it in embed/deps.json, include it in
      embed/package.json only if PulseKit needs it, and verify the embed bundles do
      not accidentally include standalone authorization/browser code.
- [ ] Verify actual iOS simulator navigation, keyboard, browser return, light/dark,
      large text, accessibility labels/focus and RTL; record Android results or
      explicit gaps. Screenshots alone do not establish either-hand thumb reach.
- [ ] Use live provider test accounts for authorization smoke checks. Never claim
      publication worked from a successful login or account lookup.
- [ ] If a physical iPhone/iPad check becomes necessary, first follow the shared
      iOS testing skill at ~/.codex/skills/ios-testing/SKILL.md and its
      device-session guard. Build and prepare app-visible notes first; acquire
      the global lease, verify cleanup
      and release before further work/handoff.
- [ ] Complete the repository PR scope checklist. State phone-flow changes, backend
      dependencies/deployment order, verified provider access and remaining public
      rollout gates. Keep unverified milestones unchecked.

Initial release is done when a person can manage real PulseVault connections,
an eligible Instagram account and a YouTube channel through the same screen;
identity, permission and reconnection states survive relaunch; credentials remain
isolated; and existing export/upload flows pass their relevant regressions.
Public release additionally requires provider access/verification prerequisites.

## Follow-on plan — Author once, publish to selected endpoints

These are requirements for a subsequent publishing plan, not implementation tasks
for the configuration-only release.

- [ ] Define one authored content model: immutable video revision, title/body,
      captions, thumbnail and per-provider overrides. Preserve the authored source
      when a provider requires conversion or has different limits.
- [ ] Extend the proven provider lifecycle with capability-driven validate/publish/
      status/cancel behavior. Add publishing permission through explicit consent
      when it is used. A fourth provider should register a module without changes
      to the common composer or manager.
- [ ] Add endpoint selection and explicit audience review; workplace ticket/check-in
      content is never silently cross-posted to social accounts.
- [ ] Persist an independent delivery job and remote IDs for each endpoint. Handle
      partial success and reconcile uncertain outcomes before retrying posts.
- [ ] Hold the frozen export until all chosen sends finish or are cancelled. The
      embedded outbox currently has one job per draft and retires media after the
      first host outcome; it cannot support cross-posting unchanged.
- [ ] Preserve idempotent ticket/check-in business actions separately from video
      delivery. Retrying an upload must not repeat a clock/check-in action.
- [ ] Make captions in exported media match the preview and each provider's
      supported caption path. Separate Uploaded, Processing, Published and Handed
      to app; retain Apple's share sheet as an independent handoff option.
- [ ] Plan LinkedIn as an additional provider after the first three, using the same
      extension boundary and provider-specific account/permission requirements.
