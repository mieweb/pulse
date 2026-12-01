# Return to TimeHuddle after upload

When standalone Pulse opens from a TimeHuddle project, the pairing sheet can offer
**Connect & allow return**. It shows the upload server (including its mount path)
and the exact address of the TimeHuddle build and workflow. **Connect without
return** pairs the upload alone. Once the video uploads to that project's place,
**Back to TimeHuddle** appears on Export. Reopening the project in Pulse keeps the
button available. If the app cannot open, the video stays uploaded and the person
can open that TimeHuddle build manually or watch the video in Pulse.

## Pairing extension for host implementers

`nativeReturn` is an optional, URL-encoded value in the v1 pairing parameters.
The HTTPS link carries it in the fragment. The `pulsecam://?` form carries the
same parameters in its query. A host adds it when pairing directly from its native
app. Mobile web can keep sending `return`, which Pulse offers as an explicit
**Open in browser** action. Desktop QR pairing can omit both fields.

| TimeHuddle workflow | Callback path after `<build-scheme>://open` | Receiver status |
| --- | --- | --- |
| Existing ticket | `/app/tickets/<ticket-id>` | TimeHuddle build 14 implements this route. |
| New ticket without a ticket ID | `/app/tickets/new/<resume-id>` | Proposed for the companion implementation. |
| Summary | `/app/summaries/<resume-id>` | Proposed for the companion implementation. |

For example, a release build can request
`timehuddle://open/app/tickets/ticket42?team=team7`. Branch builds use the exact
scheme produced by TimeHuddle's branch configuration, such as
`timehuddle-dev-feature-a-0123456789`. iOS selects the installed handler for that scheme, so
each build must register a unique one. Each route accepts an optional `?team=<id>`.
IDs contain 1–128 ASCII letters, digits, hyphens or underscores. The callback is at
most 512 characters. Extra query fields, duplicate targets, escapes, credentials
and fragments invalidate the native return. Hosts must supply ordinary workflow
identifiers and keep all authentication and upload capabilities out of those IDs.

The host owns the mapping from a resume ID to a pending workflow, including after
a cold start. It must persist that mapping before opening Pulse, authorize access
in the receiving app, and load the delivered video from the project. The pending
ticket and summary paths are proposals for review with TimeHuddle and PulseVault.
The pinned PulseVault protocol supports the signed place reference and token status
check. Its link builder does not emit this optional field.
[TimeHuddle #903](https://github.com/mieweb/timehuddle/issues/903) ·
[PulseVault pairing discussion](https://github.com/mieweb/pulsevault/issues/83)

## What Pulse registers

1. A pairing token identifies a place by the **full server base URL and signed
   `ref`**. A plain link can still upload. Only a recognized build scheme and
   callback route on a place link qualify for registration.
2. The person approves the displayed address for this project. Even an upload
   server previously marked “Don’t ask again” needs that choice for a new native
   return. Pulse also requires the server to accept the place token before it
   saves the approval. A token check authenticates the place. The explicit choice
   authorizes the unsigned callback. If the server gives no answer, Pulse saves
   nothing, so the same link can be opened again or paired without return. A link
   the place already holds still asks about a callback it has not registered, once.
   After **Connect without return**, reopening that link (or Android relaunching
   Pulse from Recents with it) opens the recorder without asking. A new link for
   the project asks again.
3. Pulse binds the first approved address to the originating draft. Renewing an
   upload link preserves it, including when the replacement omits a callback or
   names a different build. An older link the server still accepts, approved after
   the place received a newer upload-only link, registers its address while the place
   keeps the newer upload. Draft copies and transfers do not carry this permission.
4. On delivery, Pulse compares the claimed server and place with the project's
   origin. On a return tap it reads the draft again, checks the successful delivery
   and validates the stored URL before opening it. A failed or cancelled upload can
   be retried using a new link. Opening a native return never triggers a browser
   fallback.

## Simulator verification

On an iPhone 17 Pro simulator running iOS 26.0, the TimeHuddle release app and
branch build 14 were installed together. The test opened a prototype-format pairing
link with `simctl openurl`, using a real reservation on the development backend and
a two-second synthetic video in the project's clips. Pulse handled pairing, export,
upload and return through its normal controls. The backend confirmed the upload
was attached to the test ticket.

| Check | Observed result |
| --- | --- |
| Pair and approve | The sheet displayed the complete mount and branch callback, including the team ID. All three buttons were accessible at default and maximum accessibility text sizes. [Before](images/native-return/pairing-before.png) · [After](images/native-return/pairing-after.png) · [Maximum text](images/native-return/pairing-large.png) |
| Deliver and reopen Pulse | Back to TimeHuddle appeared after upload and remained available after restarting Pulse and reopening the project. [Export](images/native-return/upload-after.png) |
| Return to backgrounded TimeHuddle | The branch build came forward on the correct ticket. Its player opened the uploaded two-second video. The ticket belonged to the expected team, but the team switcher still showed **Personal**. [Ticket and video](images/native-return/ticket-after.png) |
| Return to terminated TimeHuddle | iOS launched the correct branch build in a new process. Build 14 landed on Dashboard and did not restore the ticket. [Cold launch](images/native-return/cold-host-dashboard.png) |
| Return with only the release app installed | Pulse stayed on Export and explained how to find the uploaded recording. Preview, Share, Save to Photos and Back remained available. [Missing branch app](images/native-return/missing-receiver.png) |

The simulator exercised the Pulse return button and receiver. The native sender's
outbound Universal Link, camera recording, physical thumb reach with either hand,
VoiceOver and RTL remain separate checks. Cold-start routing, team selection and
the two proposed workflow receivers are tracked in [Pulse #350](https://github.com/mieweb/pulse/issues/350)
and [TimeHuddle #903](https://github.com/mieweb/timehuddle/issues/903).
