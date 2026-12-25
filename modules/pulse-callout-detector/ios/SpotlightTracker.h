#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

typedef struct SpotlightTracker SpotlightTracker;
typedef struct {
  double x, y, confidence;
  int locked;
} SpotlightPoint;

// Luma is the cropped source plane in its encoded orientation. All coordinates
// use that plane; the decoder adapter maps to/from upright source coordinates.
SpotlightTracker *spotlightCreate(const uint8_t *luma, int width, int height,
                                  int rowStride, int pixelStride, double x,
                                  double y);
SpotlightPoint spotlightLocate(SpotlightTracker *tracker, const uint8_t *luma,
                               int width, int height, int rowStride,
                               int pixelStride, int referenceFrame);
// Immediately after a locate that confirms a return, supplies its preceding
// source picture's validated point. Keep that picture's original timestamp.
int spotlightConfirmedPrevious(SpotlightTracker *tracker,
                               SpotlightPoint *point);
// Source picture that supplied the currently available adaptive template (-1 if absent).
int spotlightRecentFrame(const SpotlightTracker *tracker);
// Similarity motion about the image center, encoded axes, normalized translation.
typedef struct { double dx, dy, roll, scale; int valid; } SpotlightMotion;
SpotlightMotion spotlightSceneMotion(const SpotlightTracker *tracker);
void spotlightDestroy(SpotlightTracker *tracker);
#ifdef __cplusplus
}
#endif
