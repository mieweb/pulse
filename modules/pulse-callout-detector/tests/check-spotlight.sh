#!/bin/bash
# Runs the actual AVAssetReader and portable matcher. Pass the UDID of a booted
# iOS simulator to exercise that runtime, or omit it to use macOS AVFoundation.
set -e
module=$(cd "$(dirname "$0")/.." && pwd)
root=$(cd "$module/../.." && pwd)
temp=$(mktemp -d)
trap 'rm -r "$temp"' EXIT
build_sdk=macosx
args=()
run=()
if [[ -n "${1:-}" ]]; then
  build_sdk=iphonesimulator
  sdk=$(xcrun --sdk "$build_sdk" --show-sdk-path)
  arch=$(uname -m)
  args=(-target "$arch-apple-ios16.4-simulator")
  swift_sdk=(-sdk "$sdk")
  cpp_sdk=(-isysroot "$sdk")
  run=(xcrun simctl spawn "$1")
else
  cpp_sdk=()
  swift_sdk=()
fi
xcrun --sdk "$build_sdk" clang++ "${args[@]}" "${cpp_sdk[@]}" -std=c++17 -O3 -c "$module/cpp/SpotlightTracker.cpp" -o "$temp/matcher.o"
xcrun --sdk "$build_sdk" swiftc "${args[@]}" "${swift_sdk[@]}" -O -suppress-warnings -import-objc-header "$module/ios/SpotlightTracker.h" "$module/ios/SpotlightVideo.swift" "$module/tests/SpotlightCheck.swift" "$temp/matcher.o" -lc++ -o "$temp/check"
"${run[@]}" "$temp/check" "$root"
