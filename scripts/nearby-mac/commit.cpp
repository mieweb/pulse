// Keep the compare, file sync, backup rotation and publication rules identical on Mac and iOS.
// Read the UTF-8 arguments over a private pipe. No manifest content travels in argv.
#include "../../modules/pulse-revision/ios/PulseRevision.h"
#include <iostream>
#include <string>

int main() {
  std::string dir, before, next, files;
  if (!std::getline(std::cin, dir, '\0') || !std::getline(std::cin, before, '\0') ||
      !std::getline(std::cin, next, '\0') || !std::getline(std::cin, files, '\0')) return 1;
  std::cout << pulseCommitRevision(dir.c_str(), before.empty() ? nullptr : before.c_str(),
                                   next.c_str(), files.c_str());
}
