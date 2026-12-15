#include "SpotlightTracker.h"
#include <jni.h>

namespace {
const uint8_t *plane(JNIEnv *env, jobject buffer, int offset, int w, int h,
                     int row, int pixel) {
  int64_t bytes = int64_t(h - 1) * row + int64_t(w - 1) * pixel + 1;
  auto *base = static_cast<uint8_t *>(env->GetDirectBufferAddress(buffer));
  return base && w > 1 && h > 1 && offset >= 0 && pixel > 0 && row > 0 &&
                 offset + bytes <= env->GetDirectBufferCapacity(buffer)
             ? base + offset
             : nullptr;
}
} // namespace

extern "C" JNIEXPORT jlong JNICALL
Java_expo_modules_pulsecallout_SpotlightMatcher_create(
    JNIEnv *env, jobject, jobject buffer, jint offset, jint w, jint h, jint row,
    jint pixel, jdouble x, jdouble y) {
  return reinterpret_cast<jlong>(spotlightCreate(
      plane(env, buffer, offset, w, h, row, pixel), w, h, row, pixel, x, y));
}

extern "C" JNIEXPORT jdoubleArray JNICALL
Java_expo_modules_pulsecallout_SpotlightMatcher_locate(
    JNIEnv *env, jobject, jlong handle, jobject buffer, jint offset, jint w,
    jint h, jint row, jint pixel, jboolean reference) {
  auto *base = plane(env, buffer, offset, w, h, row, pixel);
  if (!base)
    return nullptr;
  auto *matcher = reinterpret_cast<SpotlightTracker *>(handle);
  auto point = spotlightLocate(matcher, base, w, h, row, pixel, reference);
  SpotlightPoint previous{};
  bool confirmed = spotlightConfirmedPrevious(matcher, &previous);
  const jdouble values[]{
      point.x,    point.y,    point.confidence,    double(point.locked),
      previous.x, previous.y, previous.confidence, double(previous.locked)};
  const jsize count = confirmed ? 8 : 4;
  auto result = env->NewDoubleArray(count);
  if (result)
    env->SetDoubleArrayRegion(result, 0, count, values);
  return result;
}

extern "C" JNIEXPORT jint JNICALL
Java_expo_modules_pulsecallout_SpotlightMatcher_recentFrame(JNIEnv *, jobject,
                                                            jlong handle) {
  return spotlightRecentFrame(reinterpret_cast<SpotlightTracker *>(handle));
}

extern "C" JNIEXPORT jdoubleArray JNICALL
Java_expo_modules_pulsecallout_SpotlightMatcher_sceneMotion(JNIEnv *env,
                                                            jobject,
                                                            jlong handle) {
  auto m = spotlightSceneMotion(reinterpret_cast<SpotlightTracker *>(handle));
  double values[] = {m.dx, m.dy, m.roll, m.scale, double(m.valid)};
  auto result = env->NewDoubleArray(5);
  if (result)
    env->SetDoubleArrayRegion(result, 0, 5, values);
  return result;
}

extern "C" JNIEXPORT void JNICALL
Java_expo_modules_pulsecallout_SpotlightMatcher_destroy(JNIEnv *, jobject,
                                                        jlong handle) {
  spotlightDestroy(reinterpret_cast<SpotlightTracker *>(handle));
}
