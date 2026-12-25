#pragma once
#ifdef __cplusplus
extern "C" {
#endif

// UTF-8 strings. Null expected means creation. Staged names are relative, separated by LF.
// 0 = committed, 1 = stale, 2 = visible but durability uncertain, negative errno = failed.
int pulseCommitRevision(const char *directory, const char *expected, const char *next,
                        const char *staged);

#ifdef __cplusplus
}
#endif
