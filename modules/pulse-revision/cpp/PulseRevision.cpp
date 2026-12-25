#include "../ios/PulseRevision.h"

#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <string>
#include <string_view>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

namespace {
constexpr char current[] = "pulse.yaml";
constexpr char previous[] = "pulse.yaml.previous";
constexpr int readFlags = O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK;

struct File {
  int fd;
  explicit File(int descriptor) : fd(descriptor) {
    if (fd < 0) throw errno;
  }
  File(const File &) = delete;
  File(File &&other) noexcept : fd(other.fd) { other.fd = -1; }
  ~File() { if (fd >= 0) close(fd); }

  off_t regularSize() const {
    struct stat info;
    if (fstat(fd, &info) != 0) throw errno;
    if (!S_ISREG(info.st_mode)) throw EINVAL;
    return info.st_size;
  }

  void sync() const {
#ifdef F_FULLFSYNC
    // Flush the drive cache on Apple filesystems that support it.
    if (fcntl(fd, F_FULLFSYNC) == 0) return;
    if (errno != EINVAL && errno != ENOTSUP) throw errno;
#endif
    if (fsync(fd) != 0) throw errno;
  }
};

bool matches(int dir, const char *expected) {
  int fd = openat(dir, current, readFlags);
  if (fd < 0 && errno == ENOENT) return expected == nullptr;
  File manifest(fd);
  if (!expected) return false;
  const size_t length = strlen(expected);
  if (manifest.regularSize() != static_cast<off_t>(length)) return false;
  char bytes[8192];
  size_t offset = 0;
  while (offset < length) {
    ssize_t n = read(fd, bytes, sizeof(bytes));
    if (n < 0) throw errno;
    if (!n || size_t(n) > length - offset || memcmp(expected + offset, bytes, n)) return false;
    offset += n;
  }
  return true;
}

// Pin every path component with openat. No following symlinks, and no opening media
// outside this document. Sync from the leaf up so a crash cannot strand a staged file.
void syncStaged(int root, std::string_view path) {
  if (path == current || path == previous || path.find_first_of("\\\r") != path.npos) throw EINVAL;
  std::vector<File> parents;
  int dir = root;
  for (;;) {
    const size_t slash = path.find('/');
    std::string name(path.substr(0, slash));
    if (name.empty() || name == "." || name == "..") throw EINVAL;
    if (slash == path.npos) {
      File file(openat(dir, name.c_str(), readFlags));
      file.regularSize();
      file.sync();
      break;
    }
    parents.push_back(File(openat(dir, name.c_str(), readFlags | O_DIRECTORY)));
    dir = parents.back().fd;
    path.remove_prefix(slash + 1);
  }
  for (auto it = parents.rbegin(); it != parents.rend(); ++it) it->sync();
}

// Both temp files are siblings of the manifest. Only unlink files this call created.
struct Pending {
  int dir;
  char name[48];
  bool created = false;
  explicit Pending(int directory) : dir(directory) {
    snprintf(name, sizeof(name), ".pulse-%08x%08x.part", arc4random(), arc4random());
  }
  ~Pending() { if (created) unlinkat(dir, name, 0); }

  void prepare(const char *contents) {
    File file(openat(dir, name, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0600));
    created = true;
    size_t remaining = strlen(contents);
    while (remaining) {
      ssize_t n = write(file.fd, contents, remaining);
      if (n < 0) throw errno;
      if (!n) throw EIO;
      contents += n;
      remaining -= n;
    }
    file.sync();
    const int fd = file.fd;
    file.fd = -1;
    if (close(fd) != 0) throw errno;
  }

  void publish(const char *destination) {
    if (renameat(dir, name, dir, destination) != 0) throw errno;
    created = false;
  }
};
} // namespace

int pulseCommitRevision(const char *directory, const char *expected, const char *next,
                        const char *staged) {
  bool published = false;
  try {
    if (!directory || *directory != '/' || !next || !*next || !staged) return -EINVAL;
    std::string_view path(directory);
    if (path.back() == '/' || path.find("/../") != path.npos || path.find("/./") != path.npos ||
        path.substr(path.rfind('/')) == "/.." || path.substr(path.rfind('/')) == "/.") return -EINVAL;
    File root(open(directory, readFlags | O_DIRECTORY));
    // Each writer opens its own directory descriptor. Never wait on a suspended peer.
    if (flock(root.fd, LOCK_EX | LOCK_NB) != 0) throw errno;
    if (!matches(root.fd, expected)) return 1;
    struct stat info;
    if (fstatat(root.fd, previous, &info, AT_SYMLINK_NOFOLLOW) == 0) {
      if (!S_ISREG(info.st_mode)) return -EINVAL;
      if (!expected) return 1; // A missing manifest with recovery data is not a new document.
    } else if (errno != ENOENT) throw errno;

    std::string_view paths(staged);
    while (!paths.empty()) {
      size_t end = paths.find('\n');
      syncStaged(root.fd, paths.substr(0, end));
      if (end == paths.npos) break;
      paths.remove_prefix(end + 1);
    }
    // A duplicate update or receipt must still compare under the lock. Retain the
    // earlier recovery point, including when new media arrived for this same cut.
    if (expected && strcmp(expected, next) == 0) {
      if (*staged) root.sync();
      return 0;
    }
    if (!expected) File(openat(root.fd, "..", readFlags | O_DIRECTORY)).sync();
    Pending candidate(root.fd), backup(root.fd);
    candidate.prepare(next);
    if (expected) {
      backup.prepare(expected);
      backup.publish(previous);
    }
    root.sync(); // Make staged entries and the recovery point durable before publishing.
    candidate.publish(current);
    published = true;
    root.sync();
    return 0;
  } catch (int error) {
    return published ? 2 : -error;
  } catch (...) {
    return published ? 2 : -ENOMEM;
  }
}
