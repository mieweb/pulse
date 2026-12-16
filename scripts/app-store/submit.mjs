import { appendFileSync } from 'node:fs';
import { createClient } from './client.mjs';
import { generateNotes } from './notes.mjs';

const APP = '6748621024';
const APP_PATH = `/v1/apps/${APP}`;
const app = { data: { type: 'apps', id: APP } };
const storeUrl = `https://appstoreconnect.apple.com/apps/${APP}/distribution`;
const queued = ['WAITING_FOR_REVIEW', 'IN_REVIEW'];
const editable = ['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW'];

function requireThat(ok, message) {
  if (!ok) throw new Error(message);
}

function singlePage(response) {
  requireThat(!response.links?.next, 'More results than expected. Check App Store Connect.');
  return response.data;
}

async function findBuild(request, version, build) {
  const query = new URLSearchParams({
    'filter[app]': APP,
    'filter[preReleaseVersion.platform]': 'IOS',
    'filter[preReleaseVersion.version]': version,
    'filter[version]': build,
    include: 'preReleaseVersion',
  });
  const response = await request('GET', `/v1/builds?${query}`);
  const builds = singlePage(response);
  requireThat(builds.length === 1, `Expected one Pulse iOS build for ${version} (${build}).`);
  const [candidate] = builds;
  const info = candidate.attributes;
  const train = response.included?.find(
    (item) =>
      item.type === 'preReleaseVersions' &&
      item.id === candidate.relationships.preReleaseVersion.data.id,
  )?.attributes;
  requireThat(
    train?.platform === 'IOS' && train.version === version && info.version === build,
    'Apple returned a different platform, version or build.',
  );
  requireThat(
    info.processingState === 'VALID' &&
      info.buildAudienceType === 'APP_STORE_ELIGIBLE' &&
      info.expired === false,
    'Choose a processed, unexpired TestFlight build eligible for the App Store.',
  );
  // Pulse declares ITSAppUsesNonExemptEncryption=false. Never answer compliance questions here.
  requireThat(
    info.usesNonExemptEncryption === false,
    'Check export compliance in App Store Connect.',
  );
  return candidate.id;
}

async function localization(request, id) {
  const locales = singlePage(
    await request('GET', `/v1/appStoreVersions/${id}/appStoreVersionLocalizations`),
  );
  requireThat(
    locales.length === 1 && locales[0].attributes.locale === 'en-US',
    'Expected one en-US localization. Check the version and its translations in App Store Connect.',
  );
  return locales[0];
}

async function checkItems(request, reviewId, versionId) {
  const items = singlePage(
    await request('GET', `/v1/reviewSubmissions/${reviewId}/items?include=appStoreVersion`),
  );
  if (items.length === 0) return false;
  requireThat(
    items.length === 1 &&
      versionId &&
      items[0].attributes.state === 'READY_FOR_REVIEW' &&
      items[0].relationships.appStoreVersion?.data?.id === versionId,
    'Review draft contains other items or a different version. Inspect it in App Store Connect.',
  );
  return true;
}

async function checkVersion(request, id, version, buildId, notes, state) {
  const { data } = await request('GET', `/v1/appStoreVersions/${id}?include=build`);
  const attrs = data.attributes;
  requireThat(
    data.id === id &&
      attrs.versionString === version &&
      attrs.platform === 'IOS' &&
      attrs.reviewType === 'APP_STORE' &&
      attrs.releaseType === 'MANUAL' &&
      attrs.appVersionState === state &&
      data.relationships.build.data?.id === buildId,
    'Could not confirm the selected build, manual release and version state. Check App Store Connect.',
  );
  const locale = await localization(request, id);
  requireThat(
    locale.attributes.whatsNew === notes,
    "What's New changed. Inspect the draft before retrying.",
  );
}

// Every read before the preview return also runs on submit. Never retry an ambiguous write.
export async function run(
  { version, build, mode = 'preview', whatsNew = '' },
  request,
  makeNotes = generateNotes,
) {
  requireThat(
    /^\d+\.\d+\.\d+$/.test(version) && /^[1-9]\d*$/.test(build),
    'Enter X.Y.Z and a positive integer build number.',
  );
  requireThat(['preview', 'submit'].includes(mode), 'Choose preview or submit.');
  const { data: pulse } = await request('GET', APP_PATH + '?fields[apps]=bundleId');
  requireThat(
    pulse.id === APP && pulse.attributes.bundleId === 'com.mieweb.pulse',
    'Unexpected App Store app.',
  );
  const buildId = await findBuild(request, version, build);
  const versions = await request(
    'GET',
    APP_PATH +
      '/appStoreVersions?filter[platform]=IOS&include=build&fields[builds]=version&limit=200',
  );
  const current = singlePage(versions).filter(
    (v) => v.attributes.appVersionState !== 'REPLACED_WITH_NEW_VERSION',
  );
  const target = current.find((v) => v.attributes.versionString === version);
  const state = target?.attributes.appVersionState;
  if (target) {
    requireThat(target.attributes.reviewType === 'APP_STORE', 'Expected an App Store version.');
    const attached = target.relationships.build.data?.id;
    requireThat(
      !attached || attached === buildId,
      'A different build is attached. Resolve it in App Store Connect.',
    );
    if (
      queued.includes(state) ||
      ['PENDING_DEVELOPER_RELEASE', 'READY_FOR_DISTRIBUTION'].includes(state)
    ) {
      requireThat(attached === buildId, 'Cannot confirm the build on this version.');
      requireThat(
        state === 'READY_FOR_DISTRIBUTION' || target.attributes.releaseType === 'MANUAL',
        'This build is already submitted without confirmed manual release. Check the release setting in App Store Connect immediately.',
      );
      return { status: `Already ${state}. No changes made.`, url: storeUrl };
    }
    requireThat(editable.includes(state), `Cannot edit version in state ${state}.`);
  }

  const live = current.filter((v) => v.attributes.appVersionState === 'READY_FOR_DISTRIBUTION');
  requireThat(
    live.length === 1 && current.every((v) => v === live[0] || v === target),
    'Expected one live iOS release and no competing version in progress.',
  );
  const liveVersion = live[0].attributes.versionString;
  requireThat(
    version.localeCompare(liveVersion, 'en', { numeric: true }) > 0,
    `Choose a version newer than ${liveVersion}.`,
  );

  const reviews = singlePage(
    await request(
      'GET',
      APP_PATH +
        '/reviewSubmissions?filter[platform]=IOS&filter[state]=READY_FOR_REVIEW,WAITING_FOR_REVIEW,IN_REVIEW,UNRESOLVED_ISSUES,CANCELING,COMPLETING',
    ),
  );
  requireThat(
    reviews.length === 0 ||
      (reviews.length === 1 && reviews[0].attributes.state === 'READY_FOR_REVIEW'),
    'Another iOS submission needs attention in App Store Connect.',
  );
  let review = reviews[0];
  const linked = review ? await checkItems(request, review.id, target?.id) : false;
  requireThat(
    linked === (state === 'READY_FOR_REVIEW'),
    'Version and submission draft disagree. Check App Store Connect.',
  );
  let locale = await localization(request, (target ?? live[0]).id);
  const liveBuildId = live[0].relationships?.build?.data?.id;
  const liveBuild = versions.included?.find(
    (resource) => resource.type === 'builds' && resource.id === liveBuildId,
  )?.attributes.version;
  const notes =
    whatsNew.trim() || (await makeNotes({ version, build, liveVersion, liveBuild })).trim();
  requireThat(
    notes.length > 0 && notes.length <= 4000,
    "Supply What's New with 1–4,000 characters.",
  );
  const saved = target && locale.attributes.whatsNew;
  if (linked) {
    requireThat(
      target.attributes.releaseType === 'MANUAL' &&
        target.relationships.build.data?.id === buildId &&
        saved === notes,
      'Ready draft must already match manual release, build and notes.',
    );
  } else if (saved && saved !== notes && !whatsNew.trim()) {
    throw new Error("Draft has different What's New. Supply explicit notes to replace it.");
  }
  if (mode === 'preview') {
    return {
      status: `Preview from ${liveVersion}. No changes made. Submission will use manual release.`,
      notes,
      url: storeUrl,
    };
  }

  let listing = target;
  if (!linked) {
    const buildLink = { data: { type: 'builds', id: buildId } };
    if (!listing) {
      ({ data: listing } = await request('POST', '/v1/appStoreVersions', {
        data: {
          type: 'appStoreVersions',
          attributes: {
            platform: 'IOS',
            versionString: version,
            reviewType: 'APP_STORE',
            releaseType: 'MANUAL',
          },
          relationships: { app, build: buildLink },
        },
      }));
      // Apple copies the previous listing, including its screenshots.
      locale = await localization(request, listing.id);
    } else if (listing.attributes.releaseType !== 'MANUAL' || !listing.relationships.build.data) {
      await request('PATCH', `/v1/appStoreVersions/${listing.id}`, {
        data: {
          type: 'appStoreVersions',
          id: listing.id,
          attributes: { releaseType: 'MANUAL' },
          relationships: { build: buildLink },
        },
      });
    }
    if (locale.attributes.whatsNew !== notes) {
      await request('PATCH', `/v1/appStoreVersionLocalizations/${locale.id}`, {
        data: {
          type: 'appStoreVersionLocalizations',
          id: locale.id,
          attributes: { whatsNew: notes },
        },
      });
    }
    await checkVersion(request, listing.id, version, buildId, notes, 'PREPARE_FOR_SUBMISSION');
    if (!review) {
      ({ data: review } = await request('POST', '/v1/reviewSubmissions', {
        data: {
          type: 'reviewSubmissions',
          attributes: { platform: 'IOS' },
          relationships: { app },
        },
      }));
    }
    await request('POST', '/v1/reviewSubmissionItems', {
      data: {
        type: 'reviewSubmissionItems',
        relationships: {
          reviewSubmission: { data: { type: 'reviewSubmissions', id: review.id } },
          appStoreVersion: { data: { type: 'appStoreVersions', id: listing.id } },
        },
      },
    });
  }

  await checkVersion(request, listing.id, version, buildId, notes, 'READY_FOR_REVIEW');
  requireThat(await checkItems(request, review.id, listing.id), 'Missing review item.');
  const { data } = await request('PATCH', `/v1/reviewSubmissions/${review.id}`, {
    data: { type: 'reviewSubmissions', id: review.id, attributes: { submitted: true } },
  });
  requireThat(
    data.id === review.id && queued.includes(data.attributes.state),
    'Submission sent but queue status is unconfirmed. Check App Store Connect before retrying.',
  );
  return {
    status: `${data.attributes.state}. Manual release after approval.`,
    notes,
    url: `${storeUrl}/reviewsubmissions/details/${review.id}`,
  };
}

if (import.meta.main) {
  const version = process.env.PULSE_VERSION;
  const build = process.env.PULSE_BUILD;
  const mode = process.env.PULSE_MODE;
  const whatsNew = process.env.PULSE_WHATS_NEW;
  const summary = process.env.GITHUB_STEP_SUMMARY;
  try {
    const result = await run({ version, build, mode, whatsNew }, createClient());
    const title = `Pulse-Camera ${version} (${build})`;
    console.log(title, result.status, result.url);
    if (summary) {
      // PR titles are untrusted. Render them as indented text, never as workflow commands.
      const notes = result.notes
        ? "\n\n### What's New\n\n" + result.notes.replace(/^/gm, '    ')
        : '';
      appendFileSync(summary, `## [${title}](${result.url})\n\n${result.status}${notes}\n`);
    } else if (result.notes) console.log(result.notes);
  } catch (error) {
    console.error('App Store submission stopped.', error.message.replace(/\s+/g, ' '));
    process.exitCode = 1;
  }
}
