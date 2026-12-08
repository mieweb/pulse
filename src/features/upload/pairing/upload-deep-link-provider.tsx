import { addEventListener, getInitialURL } from 'expo-linking';
import { router, useRootNavigationState } from 'expo-router';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { AppState, Platform } from 'react-native';

import { addDestination, hasNativeReturnForPlace, placeHoldsLink } from '@/db/destinations';
import { findOpenDraftForContext } from '@/db/drafts';
import { isOnboardingComplete } from '@/db/settings';
import {
  cleanVaultPairings,
  saveVaultPairing,
  vaultPairingReceipt,
  wasLastVaultPairing,
} from '@/db/vault-pairings';
import { flushDraftWrites } from '@/features/editor/draft-writes';
import { offerRecorderPlace } from '@/features/recorder/link-place';
import {
  finalizeRecorders,
  recorderOnScreen,
  recordersGone,
} from '@/features/recorder/recorder-presence';
import { useToast } from '@/features/toast/toast-provider';
import {
  CAPABILITIES_REJECTION_MESSAGE,
  checkCapabilities,
} from '@/features/upload/core/capabilities';
import { expiresAtMs, takesOver } from '@/features/upload/core/capability-token';
import {
  PublishReservationError,
  redeemVaultPairing,
} from '@/features/upload/core/publish-reservation';
import { checkToken } from '@/features/upload/core/token-check';
import { hostOf, shortHost } from '@/utils/format';
import { createPresence } from '@/utils/presence';

import { checkDeferredPairing } from './deferred-pairing';
import {
  type LinkPlace,
  pairingLinkParams,
  parsePairingLink,
  type VaultEnrollment,
  type UploadDeepLink,
} from './deep-link';
import {
  handledLinkOutcome,
  rememberHandledLink,
  rememberReturnDeclined,
  returnDeclined,
} from './handled-links';
import { LINK_HOST } from './link-host';
import {
  linkExpiredToast,
  linkRefusedToast,
  placeCheckingToast,
  placeOpenedToast,
  recorderFailedToast,
  returnUnconfirmedToast,
} from './link-messages';
import { createRecorderOpener, HANDOFF_MS, type RecorderTarget } from './open-recorder';
import {
  answersCurrentRequest,
  createLinkGate,
  createSaveOrder,
  pairingConfirmation,
  pairLink,
  screenLink,
} from './pair-link';
import { isTrustedServer, trustServer } from './trusted-servers';
import { reloadDestinationTokens } from './use-destinations';

const REJECTION_MESSAGE: Record<'unsupported-version' | 'invalid-link', string> = {
  'unsupported-version':
    'This upload link needs a newer version of Pulse. Update the app and try again.',
  'invalid-link': 'This upload link looks damaged. Ask for a new one and try again.',
};

/** What the pairing sheet (`/pair`) is asking. */
export type PairingRequest =
  /**
   * A link was opened: confirm its server before Pulse contacts it (TOFU, PROTOCOL.md §3).
   * `held`: the place already holds this link, and only its new native return is being asked.
   */
  | {
      kind: 'confirm';
      link: UploadDeepLink;
      host: string;
      nativeReturnUrl: string | null;
      held?: boolean;
    }
  | { kind: 'enroll'; link: VaultEnrollment; host: string; receipt?: string }
  /** iOS first launch after a store install: paste the link the `/pulse/open` page copied. */
  | { kind: 'paste' };

type PairingSheet = {
  request: PairingRequest | null;
  /**
   * Confirm: contact the server and add it to the pool; `trust` skips the sheet next time. Returns
   * whether the tap answered the current request (`answersCurrentRequest`); a stale one didn't.
   */
  connect(shown: PairingRequest, trust: boolean, allowReturn?: boolean): boolean;
  /** Paste: pair from the pasted text straight away; the person chose this link on the page. */
  pairPasted(shown: PairingRequest, text: string): boolean;
  enroll(shown: PairingRequest): void;
  enrolling: boolean;
  /** Cancel: close the sheet; nothing was persisted and no request made. */
  cancel(shown: PairingRequest): boolean;
  /** The sheet went away without an answer (swiped down): same as cancel, minus the close. */
  closed(shown: PairingRequest): void;
};

const PairingSheetContext = createContext<PairingSheet>({
  request: null,
  connect: () => false,
  pairPasted: () => false,
  enroll: () => {},
  enrolling: false,
  cancel: () => false,
  closed: () => {},
});

/** The pairing sheet's request and actions, for the `/pair` route. */
export function usePairingSheet(): PairingSheet {
  return useContext(PairingSheetContext);
}

/** The pairing sheet (`/pair`) while mounted, which lasts until its closing animation ends. */
export const pairingSheetPresence = createPresence();

/** Longest a link's recorder waits for a closing screen; past it, it goes ahead. */
const SCREEN_GONE_TIMEOUT_MS = 1500;

/** How long a place paired during the welcome screen waits for the first recording, at most. */
const WELCOME_OFFER_MS = 30 * 60_000;

/**
 * How long "Checking with …" stays up unless an answer replaces it: a little past the longest the
 * two requests it waits for can take (each gives up after 8 s, and they go out together).
 */
const CHECKING_TOAST_MS = 9000;

/** A link for a place. */
type PlaceLink = UploadDeepLink & { place: LinkPlace };

/** Opens the recorder for a link's place, one link at a time (see `showRecorder`). */
const openRecorder = createRecorderOpener({
  sheetGone: () => pairingSheetPresence.whenGone(SCREEN_GONE_TIMEOUT_MS),
  finalizeRecorders,
  flushDraftWrites,
  findOpenDraft: findOpenDraftForContext,
  recorderOnScreen,
  canDismiss: () => router.canDismiss(),
  dismissAll: () => router.dismissAll(),
  recordersGone: () => recordersGone(SCREEN_GONE_TIMEOUT_MS),
  offerPlace: (place) => offerRecorderPlace(place, Date.now() + HANDOFF_MS),
  // `forLink` only marks the recorder as a link's; its place is handed over in memory.
  push: (draftId) =>
    router.push({
      pathname: '/recorder',
      params: { ...(draftId ? { draftId } : {}), forLink: '1' },
    }),
});

/**
 * Mounts the single global pairing-link listener (`pulsecam://` and the https link form, #252)
 * for the app's lifetime, matching `TranscriptionProvider`'s pattern — a provider rather than a
 * bare hook, so it's guaranteed to subscribe exactly once regardless of where it's rendered,
 * avoiding duplicate-listener bugs.
 *
 * A recognized link opens the pairing sheet (`/pair`), which asks the user to confirm the
 * server's origin (TOFU) before anything is fetched from it. Confirming adds the destination to
 * the device-wide pool (db/destinations.ts) and toasts — it does NOT pick a draft. Any draft (a
 * fresh recording or an existing one) can select it later from its export screen, and several
 * servers can be paired at once. A single-upload link drops out of the pool once a draft claims
 * its artifact ID or the user deletes it. A reusable link prompts for consent and exchanges
 * its code for a device grant that can reserve new posts until the server's expiry.
 *
 * A link that names the place its upload is for (`ref`, deep-link.ts) does more. It is refused
 * when it has already expired; one the place already holds opens its recorder at once, with
 * nothing to pair; and an old launch link handed to the app again is never paired a second time
 * (`screenLink`). Otherwise its server is asked to accept its token (`pairLink`): until a draft
 * claims it the place has one destination, which only a newer link the server accepted replaces.
 * And the recorder opens for it — on the place's unsent draft, or a new one named with the link's
 * `name` (`showRecorder`). That waits for the server's answers, which a toast says; with no
 * connection the link isn't paired and no recorder opens.
 *
 * On the first launch after a store install it also picks up the link the `/pulse/open` page
 * handed over (deferred-pairing.ts): Android's install referrer goes through the same
 * confirmation; iOS shows the sheet's paste variant.
 *
 * The upload manager is started by the shell (`startUploads`), not here.
 */
export function UploadDeepLinkProvider({ children }: { children: React.ReactNode }) {
  // Which deliveries of a link are acted on: not one reported twice at once, nor a plain link
  // opened again (its row may be spent).
  const [gate] = useState(() => createLinkGate());
  // Links are stored in the order they arrive, though each pairing waits on its own server.
  const [saveOrder] = useState(() => createSaveOrder());
  const { showToast } = useToast();
  const [request, setRequestState] = useState<PairingRequest | null>(null);
  // The current request for `closed`, which can run before this render's effects would update a
  // mirror: kept in step at every set instead.
  const requestRef = useRef<PairingRequest | null>(null);
  const setRequest = useCallback((next: PairingRequest | null) => {
    requestRef.current = next;
    setRequestState(next);
  }, []);
  const linkVersion = useRef(0);
  const enrollmentVersion = useRef(0);
  const redemption = useRef<AbortController | null>(null);
  const [enrolling, setEnrolling] = useState(false);
  const stopEnrollment = useCallback(() => {
    redemption.current?.abort();
    redemption.current = null;
    setEnrolling(false);
  }, []);
  useEffect(() => {
    const clean = () => void cleanVaultPairings().catch(() => {});
    clean();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') clean();
    });
    return () => {
      subscription.remove();
      redemption.current?.abort();
    };
  }, []);
  const sheetOpen = useRef(false);
  // Bumped when the sheet goes away while a newer request waits, so the effect below shows it.
  const [sheetGone, bumpSheetGone] = useReducer((n: number) => n + 1, 0);
  const navigationReady = !!useRootNavigationState()?.key;
  // A place link's recorder, opened once the navigator can take it (see the effect below).
  const recorderTarget = useRef<RecorderTarget | null>(null);
  const [recorderAsked, askRecorder] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const target = recorderTarget.current;
    if (!target || !navigationReady) return;
    recorderTarget.current = null;
    openRecorder(target);
  }, [recorderAsked, navigationReady]);

  // Show the sheet for a request once the navigator can take a push (a cold-start link arrives
  // before it's mounted). A second link while it's open replaces what the open sheet shows; one
  // that arrives as the sheet is swiped away opens it again (`closed`), as does one that needs a
  // taller sheet than Android opened (the sheet closes itself to reopen: `PairingSheet`).
  useEffect(() => {
    // The newest request, not this render's: an answer can run after a render commits and before
    // this effect does (on Android a Connect tap on the replacement sheet lands there). It closes
    // the sheet and clears the request, so pushing for the render's request would open an empty
    // sheet that, dismissed unanswered with nothing shown, never reports `closed`, leaving
    // `sheetOpen` set and every later link without a sheet.
    const current = requestRef.current;
    if (!current || sheetOpen.current || !navigationReady) return;
    sheetOpen.current = true;
    // Its presentation is decided as it opens (`pairingSheetOptions`).
    const nativeReturn =
      current.kind === 'enroll' || (current.kind === 'confirm' && !!current.nativeReturnUrl);
    router.push({ pathname: '/pair', params: nativeReturn ? { nativeReturn: '1' } : {} });
  }, [request, navigationReady, sheetGone]);

  const closeSheet = useCallback(() => {
    if (sheetOpen.current && router.canGoBack()) router.back();
    sheetOpen.current = false;
    setRequest(null);
  }, [setRequest]);

  // Open the recorder for a link's place: on the place's unsent draft, or a new one named by the
  // link (`showRecorder`). Resolves whether it did. While the welcome screen is up it stays up,
  // and the destination waits in the pool like any other — but the place waits too, for the first
  // recording made after it (Continue goes straight to the recorder), while the link still works.
  const openPlace = useCallback(
    async (link: PlaceLink, trustNotSaved = false): Promise<boolean> => {
      const { place } = link;
      const host = shortHost(hostOf(link.server));
      const opened = (draftId: string | null) =>
        showToast({
          kind: 'info',
          ...placeOpenedToast({
            label: place.label,
            host,
            draftOpen: draftId !== null,
            trustNotSaved,
          }),
        });
      if (await isOnboardingComplete().catch(() => true)) {
        recorderTarget.current = {
          server: link.server,
          ref: place.ref,
          name: place.name,
          description: place.description,
          opened,
          failed: () => showToast({ kind: 'error', ...recorderFailedToast(host) }),
        };
        askRecorder();
        return true;
      }
      offerRecorderPlace(
        {
          context: { server: link.server, ref: place.ref },
          name: place.name,
          description: place.description,
          onTaken: () => opened(null),
        },
        Math.min(expiresAtMs(link.token) ?? Infinity, Date.now() + WELCOME_OFFER_MS),
      );
      return false;
    },
    [showToast],
  );

  const addToPool = useCallback(
    // `trusted`: paired without the sheet. `trustNotSaved`: "Don't ask again" was ticked but
    // didn't save.
    (
      link: UploadDeepLink,
      {
        trusted = false,
        trustNotSaved = false,
        approvedReturn = null,
      }: {
        trusted?: boolean;
        trustNotSaved?: boolean;
        approvedReturn?: string | null;
      } = {},
    ) => {
      const host = shortHost(hostOf(link.server));
      const { place } = link;
      // A place's recorder waits for its server's answers, a few seconds at most on a slow
      // connection: say so, and which server is being asked.
      if (place) {
        showToast({
          kind: 'info',
          duration: CHECKING_TOAST_MS,
          ...placeCheckingToast({ label: place.label, host }),
        });
      }
      // Added to the device-wide pool (not a single slot) — any draft can pick it at upload
      // time, and several servers can be paired at once. A place has one row there, which a
      // newer link takes over: of two that expire in the same second, the one received last.
      const turn = saveOrder.join();
      void pairLink(link, {
        checkCapabilities,
        checkToken: (asked) =>
          checkToken({ server: asked.server, artifactId: asked.artifactId, token: asked.token }),
        save: (paired, accepted) =>
          turn.save(() =>
            addDestination(
              { server: paired.server, token: paired.token, artifactId: paired.artifactId },
              paired.place && {
                ref: paired.place.ref,
                label: paired.place.label,
                app: paired.place.app,
                returnUrl: paired.place.returnUrl,
                nativeReturnUrl: accepted ? approvedReturn : null,
              },
              // Only a link its server accepted, and the newer of the two, replaces the link the
              // place holds; a place that holds none takes any (PROTOCOL.md §5.6).
              (stored) => takesOver({ token: paired.token, accepted }, stored, Date.now()),
            ),
          ),
        remember: rememberHandledLink,
        returnApproved: !!approvedReturn,
      })
        .finally(turn.leave)
        .then(async (result) => {
          if (!result.ok) {
            // The link came to nothing: the same one opened again, even at once, is a new try.
            gate.release();
            if (result.reason === 'refused') {
              showToast({ kind: 'error', ...linkRefusedToast({ label: place?.label, host }) });
              return;
            }
            if (result.reason === 'unconfirmed') {
              showToast({ kind: 'error', ...returnUnconfirmedToast(host) });
              return;
            }
            showToast({
              kind: 'error',
              title: 'Couldn’t connect',
              message:
                CAPABILITIES_REJECTION_MESSAGE[
                  result.reason === 'not-saved' ? 'unreachable' : result.reason
                ],
            });
            return;
          }
          // The same link (or place) again keeps its row id: open screens reload its fresh token.
          reloadDestinationTokens();
          // A link for a place opens the recorder on it, whichever link the place now holds.
          if (place && (await openPlace({ ...link, place }, trustNotSaved))) return;
          // A trusted server pairs without the sheet, so the toast says why nothing asked.
          showToast({
            kind: trusted ? 'info' : 'success',
            title: `Connected to ${host}`,
            message: trusted
              ? 'You chose not to be asked for this server. Pick it when you upload.'
              : trustNotSaved
                ? 'Pick it when you upload. Pulse couldn’t save “Don’t ask again”, so its next link asks first.'
                : 'Pick it when you upload.',
          });
        })
        .catch(() => {
          // Let the same link be retried — silently swallowing this would leave the user stuck
          // with no path forward but to restart the app.
          gate.release();
          showToast({
            kind: 'error',
            title: 'Couldn’t connect',
            message: CAPABILITIES_REJECTION_MESSAGE.unreachable,
          });
        });
    },
    [gate, saveOrder, openPlace, showToast],
  );

  // A link in either form (`pulsecam://` or the https link): validate it, then ask the sheet to
  // confirm its server, unless the person ticked "Don't ask again" for it. Linking links and
  // Android's install referrer share it. `launch`: it is the link the app was launched with.
  const confirmLink = useCallback(
    (result: ReturnType<typeof parsePairingLink>, launch = false) => {
      // Failures that leave nothing to decide are toasts; only the pairing itself asks (the sheet).
      if (!result.ok) {
        showToast({
          kind: 'error',
          title: 'Couldn’t open this link',
          message: REJECTION_MESSAGE[result.reason],
        });
        return;
      }
      const version = ++linkVersion.current;
      stopEnrollment();
      if ('enrollment' in result) {
        enrollmentVersion.current = version;
        // Even a trusted host needs explicit consent to save credentials for future uploads.
        const { enrollment } = result;
        const showEnrollment = (receipt?: string) => {
          if (
            linkVersion.current !== version ||
            (launch && receipt && wasLastVaultPairing(receipt))
          )
            return;
          setRequest({
            kind: 'enroll',
            link: enrollment,
            host: hostOf(enrollment.server),
            receipt,
          });
        };
        if (Platform.OS === 'android' && launch) {
          void vaultPairingReceipt(enrollment.server, enrollment.pairingCode)
            .then(showEnrollment)
            .catch(() => showEnrollment());
        } else showEnrollment();
        return;
      }
      if (requestRef.current?.kind === 'enroll') closeSheet();
      const { link } = result;
      const { place } = link;
      void screenLink(link, {
        // Only Android hands an old launch link back (a relaunch after the process died gets the
        // intent that first started the app). Elsewhere a launch link is the person's own tap.
        launch: launch && Platform.OS === 'android',
        nowMs: Date.now(),
        holds: async () =>
          !!place &&
          placeHoldsLink(
            { server: link.server, token: link.token, artifactId: link.artifactId },
            place.ref,
          ),
        hasNativeReturn: hasNativeReturnForPlace,
        returnDeclined,
        outcome: handledLinkOutcome,
      })
        .then((screened) => {
          if (enrollmentVersion.current > version) return;
          const from = { label: place?.label, host: shortHost(hostOf(link.server)) };
          switch (screened) {
            // A launch link whose upload was used, handed back: nothing to do, nothing to say.
            case 'replayed':
              return;
            case 'expired':
              return showToast({ kind: 'error', ...linkExpiredToast(from) });
            case 'refused':
              return showToast({ kind: 'error', ...linkRefusedToast(from) });
            // The place holds this very link: nothing to pair, nobody to ask.
            case 'held':
              return place ? void openPlace({ ...link, place }) : undefined;
            // The place holds this very link, but its native return was never approved or declined:
            // ask about the return alone. The recorder opens either way (`connect`).
            case 'held-new-return':
              return setRequest({
                kind: 'confirm',
                link,
                host: hostOf(link.server),
                nativeReturnUrl: place?.nativeReturnUrl ?? null,
                held: true,
              });
            default:
              return pairingConfirmation(link, { isTrustedServer, hasNativeReturnForPlace }).then(
                ({ required, nativeReturnUrl }) => {
                  if (enrollmentVersion.current > version) return;
                  if (required)
                    setRequest({
                      kind: 'confirm',
                      link,
                      host: hostOf(link.server),
                      nativeReturnUrl,
                    });
                  else addToPool(link, { trusted: true });
                },
              );
          }
        })
        .catch(() => {});
    },
    [addToPool, closeSheet, openPlace, setRequest, showToast, stopEnrollment],
  );

  const handleUrl = useCallback(
    (url: string, launch = false) => {
      const params = pairingLinkParams(url, LINK_HOST);
      if (params === null) return;
      // A link for a place opened again reopens that place's recorder. A plain link opened again
      // in this session is ignored, as before (cancel or a failure clears that).
      const parsed = parsePairingLink(url, LINK_HOST);
      const linkKey =
        parsed.ok && 'enrollment' in parsed
          ? JSON.stringify([parsed.enrollment.server, parsed.enrollment.pairingCode])
          : url;
      if (!gate.admit(linkKey, parsed.ok && 'link' in parsed && !!parsed.link.place)) return;
      // Bare `pulsecam://` (Android's upload notification opens it) only brings the app forward.
      if (params === '') return;
      // Development only: `pulsecam://bench?...` opens the git-excluded bench screen (.devrun/), a
      // route rather than a pairing link, which the parser would reject and toast on.
      if (__DEV__ && url.startsWith('pulsecam://bench')) return;

      // `+native-intent` keeps the router on the current screen for both link forms, so the sheet
      // opens over whatever is up (recorder, export, onboarding…) and closing it returns there.
      confirmLink(parsed, launch);
    },
    [confirmLink, gate],
  );

  // Every link opened while the app runs, each time — the same URL again included, which a link
  // for a place needs (`useLinkingURL` only reports a change).
  useEffect(() => {
    const sub = addEventListener('url', ({ url }) => handleUrl(url));
    return () => sub.remove();
  }, [handleUrl]);

  // The link the app was launched with, once. Then, on the first launch after a store install, the
  // pairing link the `/pulse/open` page handed over — skipped when this launch came from a pairing
  // link, which already carries the pairing.
  const launchChecked = useRef(false);
  useEffect(() => {
    if (launchChecked.current) return;
    launchChecked.current = true;
    const onLaunch = linkVersion.current;
    void getInitialURL()
      .catch(() => null)
      .then((initial) => {
        if (initial && onLaunch === linkVersion.current) handleUrl(initial, true);
        return checkDeferredPairing(!!initial && !!pairingLinkParams(initial, LINK_HOST));
      })
      .then((found) => {
        if (onLaunch !== linkVersion.current) return;
        if (found?.kind === 'link') handleUrl(found.url);
        if (found?.kind === 'pasteboard') setRequest({ kind: 'paste' });
      })
      .catch(() => {});
  }, [handleUrl, setRequest]);

  const sheet = useMemo<PairingSheet>(
    () => ({
      request,
      connect: (shown, trust, allowReturn = false) => {
        // A second incoming link may replace the one whose button was tapped. Saying so keeps the
        // sheet from counting the tap as its answer: the replacement is still open and unanswered.
        if (!answersCurrentRequest(shown, requestRef.current)) return false;
        const { link } = shown;
        const approvedReturn = allowReturn ? shown.nativeReturnUrl : null;
        // "Connect without return" answers this link's return for good: reopening it, or Android
        // handing its launch intent back, opens it without asking again (`screenLink`).
        if (shown.nativeReturnUrl && !approvedReturn) {
          void rememberReturnDeclined(link.artifactId).catch(() => {});
        }
        closeSheet();
        // Without the return, a link the place holds has nothing to pair: it opens at once, as
        // it would have without asking, offline included.
        if (shown.held && !approvedReturn && link.place) {
          void openPlace({ ...link, place: link.place });
          return true;
        }
        if (!trust) {
          addToPool(link, { approvedReturn });
          return true;
        }
        // Pairs either way; a failed save is said in the "Connected" toast, which would cover a
        // toast of its own.
        void trustServer(link.server).then(
          () => addToPool(link, { approvedReturn }),
          () => addToPool(link, { approvedReturn, trustNotSaved: true }),
        );
        return true;
      },
      enrolling,
      enroll: (shown) => {
        if (shown.kind !== 'enroll' || shown !== requestRef.current || redemption.current) return;
        const controller = new AbortController();
        redemption.current = controller;
        setEnrolling(true);
        const { server, pairingCode } = shown.link;
        const receipt =
          Platform.OS === 'android' && !shown.receipt
            ? vaultPairingReceipt(server, pairingCode).catch(() => undefined)
            : shown.receipt;
        void Promise.all([redeemVaultPairing(server, pairingCode, controller.signal), receipt])
          .then(([grant, redeemedLink]) => {
            if (controller.signal.aborted) return;
            if (grant.server !== server) throw new Error('Unexpected Vault.');
            return saveVaultPairing(grant, controller.signal, redeemedLink);
          })
          .then(() => {
            if (controller.signal.aborted) return;
            closeSheet();
            showToast({
              kind: 'success',
              title: 'Vault connected',
              message: `Choose ${shown.host} in Publish when you want to send a Pulse.`,
            });
          })
          .catch((error: unknown) => {
            if (controller.signal.aborted) return;
            gate.release();
            closeSheet();
            showToast({
              kind: 'error',
              title: 'Couldn’t connect this Vault',
              message:
                error instanceof PublishReservationError
                  ? error.message
                  : 'Get a new pairing link from this Vault and try again.',
            });
          })
          .finally(() => {
            if (redemption.current === controller) {
              redemption.current = null;
              setEnrolling(false);
            }
          });
      },
      pairPasted: (shown, text) => {
        if (shown.kind !== 'paste' || shown !== requestRef.current) return false;
        const url = text.trim();
        const result = parsePairingLink(url, LINK_HOST);
        if (result.ok && 'enrollment' in result) {
          handleUrl(url);
          return false;
        }
        const pastedAt = ++linkVersion.current;
        closeSheet();
        if (result.ok && result.link.place?.nativeReturnUrl) {
          // Paste authorizes pairing, not registering an app. Screen a native link just like a
          // tap, including held/expired links, once the paste sheet has left the navigator.
          void pairingSheetPresence.whenGone(SCREEN_GONE_TIMEOUT_MS).then(() => {
            if (linkVersion.current === pastedAt) confirmLink(result);
          });
          return true;
        }
        if (result.ok) addToPool(result.link);
        else
          showToast({
            kind: 'error',
            title: 'No Pulse link found',
            message: 'What you copied isn’t a Pulse link. Scan the code or open the link again.',
          });
        return true;
      },
      cancel: (shown) => {
        if (shown !== requestRef.current) return false;
        stopEnrollment();
        // Let the same link be scanned/opened again if the user changes their mind.
        gate.release();
        closeSheet();
        return true;
      },
      closed: (shown) => {
        // The route is gone either way.
        sheetOpen.current = false;
        // A request that replaced the one it was showing stays, and gets the sheet again.
        if (requestRef.current !== shown) {
          bumpSheetGone();
          return;
        }
        stopEnrollment();
        gate.release();
        setRequest(null);
      },
    }),
    [
      request,
      gate,
      closeSheet,
      addToPool,
      openPlace,
      confirmLink,
      handleUrl,
      setRequest,
      showToast,
      enrolling,
      stopEnrollment,
    ],
  );

  return <PairingSheetContext.Provider value={sheet}>{children}</PairingSheetContext.Provider>;
}
