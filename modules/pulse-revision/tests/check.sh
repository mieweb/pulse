#!/bin/bash
# Host filesystem and process-interruption checks. All test data stays under mktemp.
set -eu
module=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
"${CXX:-c++}" -std=c++17 -Wall -Wextra -Werror "$module/tests/commit.cpp" -o "$work/commit"
"$work/commit" "$work"
echo 'Pulse revision commit checks passed'
