#include "PulseRevision.h"
#include <cerrno>
#include <jni.h>
#include <string>

static std::string utf8(JNIEnv *env, jbyteArray bytes) {
  std::string value(env->GetArrayLength(bytes), '\0');
  env->GetByteArrayRegion(bytes, 0, value.size(), reinterpret_cast<jbyte *>(value.data()));
  return value;
}

extern "C" JNIEXPORT jint JNICALL
Java_expo_modules_pulserevision_PulseRevisionModule_publish(
    JNIEnv *env, jobject, jbyteArray directory, jbyteArray expected, jbyteArray next, jbyteArray staged) {
  try {
    const std::string old = expected ? utf8(env, expected) : "";
    return pulseCommitRevision(utf8(env, directory).c_str(), expected ? old.c_str() : nullptr,
                               utf8(env, next).c_str(), utf8(env, staged).c_str());
  } catch (const std::bad_alloc &) {
    return -ENOMEM;
  }
}
