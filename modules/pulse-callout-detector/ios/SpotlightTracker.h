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
void spotlightDestroy(SpotlightTracker *tracker);
#ifdef __cplusplus
}
#endif
