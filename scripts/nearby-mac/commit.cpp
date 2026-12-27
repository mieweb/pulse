// Keep the compare, file sync, backup rotation and publication rules identical on Mac and iOS.
// Read the UTF-8 arguments over a private pipe. No manifest content travels in argv.
#include "../../modules/pulse-revision/ios/PulseRevision.h"
#include <iostream>
#include <string>
#include <sys/file.h>

int main(int argc, char **argv) {
  // Descriptor 3 is a duplicate of the service's open file description. The
  // flock survives this process and releases when the last writer closes it.
  if (argc == 2 && std::string(argv[1]) == "--lock-library")
    return flock(3, LOCK_EX | LOCK_NB) == 0 ? 0 : 1;
  if (argc != 1) return 1;

  std::string dir, before, next, files;
  if (!std::getline(std::cin, dir, '\0') || !std::getline(std::cin, before, '\0') ||
      !std::getline(std::cin, next, '\0') || !std::getline(std::cin, files, '\0')) return 1;
  std::cout << pulseCommitRevision(dir.c_str(), before.empty() ? nullptr : before.c_str(),
                                   next.c_str(), files.c_str());
}
