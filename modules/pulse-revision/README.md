# Committing a Pulse revision

Both app shells autolink this Expo module. Rebuild the native app after adding it.
[The synchronous caller](../../src/core/commit-pulse-revision.ts) supplies a trusted, app-owned
local directory, the exact verified manifest text (or null on creation), replacement text and
the names of any new immutable files already staged under that directory. The caller owns
validation and must retain files referenced by either manifest. Other drafts' sources and
unchanged media stay out of the staging list.

Rebuild both native targets for `hashFileSync`. The [recording writer](../../src/features/collab/originals.ts)
stages new files in `media/`, verifies a complete copy, and uses the native SHA-256 digest to name
each recording. Apple and Android read 256 KiB at a time. The synchronous path blocks the caller
during copy and verification, so reuse existing file mappings for unchanged recordings. A damaged
original stays in place for recovery and prevents staging another file under that name.

The [shared writer](cpp/PulseRevision.cpp) locks the directory, compares the current manifest,
syncs staged files and directories, retains the verified text as `pulse.yaml.previous` and
atomically renames a synced sibling file to `pulse.yaml`. Passing identical old and new text
still checks freshness and syncs staged files while preserving the earlier backup.
A failed final directory sync leaves
the new manifest visible with durability uncertain. Reopen and validate before retrying or
cleaning up. An interruption can leave hidden `.pulse-*.part` files. They are never commits.

Run `modules/pulse-revision/tests/check.sh` with a C++17 compiler on a Mac or Linux host
(also Swift on a Mac for the recording hash checks) and
`npm test -- --runInBand src/core/commit-pulse-revision.test.ts src/features/collab/originals.test.ts`
from the repository root.
The host harness injects I/O failures and exits a child process on both sides of the rename.
It does not establish power-loss behavior on a phone.
