// Host-only fault injection. Compile the same writer, interrupting the actual publish syscall.
#include <cassert>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <filesystem>
#include <fstream>
#include <sys/wait.h>
#include <unistd.h>

enum Failure { none, failRename, failSync, killBefore, killAfter };
static Failure fault = none;
static bool visible = false;

static int renameWithFault(int from, const char *name, int to, const char *target) {
  if (strcmp(target, "pulse.yaml") != 0) return renameat(from, name, to, target);
  if (fault == failRename) { errno = ENOSPC; return -1; }
  if (fault == killBefore) _exit(71);
  int result = renameat(from, name, to, target);
  if (result == 0) {
    visible = true;
    if (fault == killAfter) _exit(72);
  }
  return result;
}

static int syncWithFault(int fd) {
  if (fault == failSync && visible) { errno = EIO; return -1; }
  return fsync(fd);
}

// Exercise the portable fsync path even on a Mac.
#undef F_FULLFSYNC
#define fsync syncWithFault
#define renameat renameWithFault
#include "../cpp/PulseRevision.cpp"
#undef renameat
#undef fsync

namespace fs = std::filesystem;
static std::string contents(const fs::path &path) {
  std::ifstream file(path);
  assert(file);
  return {std::istreambuf_iterator<char>(file), {}};
}

int main(int argc, char **argv) {
  assert(argc == 2);
  const fs::path root = fs::path(argv[1]) / "project 🎥";
  fs::create_directories(root / "history/one");
  std::ofstream(root / "history/one/delta") << "update";
  fs::create_symlink("one/delta", root / "history/link");
  fs::create_directory_symlink("one", root / "history/folder");
  fs::create_directory_symlink(root, root.parent_path() / "alias");
  std::ofstream(root / "media");
  fs::resize_file(root / "media", 1ULL << 30);
  const auto manifest = root / "pulse.yaml", prior = root / "pulse.yaml.previous";
  auto commit = [&](const char *old, const char *revision, const char *files = "") {
    visible = false;
    return pulseCommitRevision(root.c_str(), old, revision, files);
  };

  assert(commit("missing", "first") == 1);
  assert(commit(nullptr, "first", "history/one/delta") == 0);
  assert(!fs::exists(prior));
  assert(commit(nullptr, "stale") == 1 && commit("First", "stale") == 1);
  for (auto path : {"missing", "history/link", "history/folder/delta", "history/../media",
                    "history//one/delta", "./media", "/media", "history", "pulse.yaml",
                    "history/one/delta\nmissing"}) {
    assert(commit("first", "bad", path) < 0);
    assert(contents(manifest) == "first" && !fs::exists(prior));
  }
  for (auto path : {root.parent_path() / "alias", root / "history/..", root / "history/../."}) {
    assert(pulseCommitRevision(path.c_str(), "first", "bad", "") < 0);
  }
  {
    File holder(open(root.c_str(), O_RDONLY | O_DIRECTORY));
    assert(flock(holder.fd, LOCK_EX) == 0);
    assert(commit("first", "racing") == -EWOULDBLOCK);
  }
  fault = failRename;
  assert(commit("first", "second") == -ENOSPC && contents(manifest) == "first");
  for (auto &entry : fs::directory_iterator(root)) assert(entry.path().extension() != ".part");
  fault = failSync;
  assert(commit("first", "second") == 2);
  assert(contents(manifest) == "second" && contents(prior) == "first");

  for (auto failure : {killBefore, killAfter}) {
    pid_t child = fork();
    assert(child >= 0);
    if (!child) {
      fault = failure;
      commit("second", "third 🧡");
      _exit(1);
    }
    int status = 0;
    assert(waitpid(child, &status, 0) == child);
    assert(WIFEXITED(status) && WEXITSTATUS(status) == (failure == killBefore ? 71 : 72));
    assert(contents(manifest) == (failure == killBefore ? "second" : "third 🧡"));
    assert(contents(prior) == "second");
  }
  fault = none;
  assert(commit("third 🧡", "fourth") == 0 && contents(prior) == "third 🧡");
  assert(commit("third 🧡", "third 🧡") == 1);
  assert(commit("fourth", "fourth", "missing") == -ENOENT);
  assert(commit("fourth", "fourth", "history/one/delta") == 0 && !visible);
  assert(commit("fourth", "fourth") == 0 && !visible);
  assert(contents(manifest) == "fourth" && contents(prior) == "third 🧡");
  assert(fs::file_size(root / "media") == 1ULL << 30);
  fs::remove(manifest);
  assert(commit(nullptr, "overwrite recovery") == 1);
  fs::create_symlink("pulse.yaml.previous", manifest);
  assert(commit("third 🧡", "overwrite link") < 0 && contents(prior) == "third 🧡");
}
