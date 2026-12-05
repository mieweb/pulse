#include "../ios/SpotlightTracker.h"
#include <algorithm>
#include <cmath>
#include <utility>
#include <vector>

namespace {
struct Image {
  int w = 0, h = 0;
  std::vector<uint8_t> pixels;

  void sample(const uint8_t *base, int width, int height, int row, int pixel) {
    double scale = std::min(1., 320. / std::max(width, height));
    w = std::max(2, int(std::round(width * scale)));
    h = std::max(2, int(std::round(height * scale)));
    pixels.resize(w * h);
    for (int y = 0; y < h; ++y) {
      const uint8_t *line =
          base + size_t((y * int64_t(height) + height / 2) / h) * row;
      for (int x = 0; x < w; ++x) {
        int sx = int((x * int64_t(width) + width / 2) / w);
        pixels[y * w + x] = line[sx * pixel];
      }
    }
  }

  int at(int x, int y) const {
    return pixels[std::clamp(y, 0, h - 1) * w + std::clamp(x, 0, w - 1)];
  }
};

struct Feature {
  int x, y, value;
};
struct Match {
  int x, y;
  double score;
};
} // namespace

struct SpotlightTracker {
  Image image, previous;
  SpotlightPoint last{};
  std::vector<Feature> features;
  double refX, refY, x, y;
  int startX, startY;
  bool found = false;

  SpotlightTracker(const uint8_t *base, int w, int h, int row, int pixel,
                   double nx, double ny)
      : refX(nx), refY(ny), x(nx), y(ny) {
    image.sample(base, w, h, row, pixel);
    startX = int(std::round(nx * (image.w - 1)));
    startY = int(std::round(ny * (image.h - 1)));
    // Use edge-rich cells near the target so a surrounding screen change does
    // not dominate the match. Expand once if the center is an empty button.
    for (int radius : {std::max(7, std::min(image.w, image.h) / 24),
                       std::max(13, std::min(image.w, image.h) / 13)}) {
      features.clear();
      int cell = std::max(2, radius / 4);
      for (int top = -radius; top <= radius; top += cell) {
        for (int left = -radius; left <= radius; left += cell) {
          int strength = 20, bestX = 0, bestY = 0;
          for (int dy = top; dy < top + cell; ++dy) {
            for (int dx = left; dx < left + cell; ++dx) {
              int px = startX + dx, py = startY + dy;
              if (px < 1 || px + 1 >= image.w || py < 1 || py + 1 >= image.h)
                continue;
              int edge = std::abs(image.at(px + 1, py) - image.at(px - 1, py)) +
                         std::abs(image.at(px, py + 1) - image.at(px, py - 1));
              if (edge > strength) {
                strength = edge;
                bestX = dx;
                bestY = dy;
              }
            }
          }
          if (strength > 20) {
            // Sample the two sides of each edge. This keeps a template entirely
            // inside a flat-color UI from acquiring another flat area by
            // chance.
            for (auto offset :
                 {std::pair<int, int>{-1, 0}, {1, 0}, {0, -1}, {0, 1}}) {
              int dx = bestX + offset.first, dy = bestY + offset.second;
              features.push_back({dx, dy, image.at(startX + dx, startY + dy)});
            }
          }
        }
      }
      if (features.size() >= 40)
        break;
    }
    image = {}; // The reference need not precede the first frame to be tracked.
  }

  double score(const Image &grid, int cx, int cy, int stride) const {
    int error = 0, count = 0;
    for (size_t i = 0; i < features.size(); i += stride) {
      const Feature &f = features[i];
      error += std::min(96, std::abs(grid.at(cx + f.x, cy + f.y) - f.value));
      ++count;
    }
    return 1. - double(error) / (96 * count);
  }

  Match search(int left, int top, int right, int bottom,
               double &runnerUp) const {
    // Keep several distinct coarse peaks; a 1px move can greatly alter glyph
    // edges. Fine-score each and use the next spatially distinct peak to reject
    // two similar icons. Short movements stay in a bounded local search.
    std::vector<Match> peaks;
    const int step = 2;
    for (int py = top; py <= bottom; py += step)
      for (int px = left; px <= right; px += step)
        peaks.push_back({px, py, score(image, px, py, 4)});
    std::vector<Match> refined;
    for (int n = 0; n < 10 && !peaks.empty(); ++n) {
      auto it = std::max_element(
          peaks.begin(), peaks.end(),
          [](const Match &a, const Match &b) { return a.score < b.score; });
      Match peak = *it, best{peak.x, peak.y, -1.};
      for (int py = std::max(top, peak.y - step);
           py <= std::min(bottom, peak.y + step); ++py)
        for (int px = std::max(left, peak.x - step);
             px <= std::min(right, peak.x + step); ++px) {
          double quality = score(image, px, py, 1);
          if (quality > best.score)
            best = {px, py, quality};
        }
      refined.push_back(best);
      peaks.erase(std::remove_if(peaks.begin(), peaks.end(),
                                 [&](const Match &m) {
                                   return std::abs(m.x - peak.x) <= 4 &&
                                          std::abs(m.y - peak.y) <= 4;
                                 }),
                  peaks.end());
    }
    auto best = *std::max_element(
        refined.begin(), refined.end(),
        [](const Match &a, const Match &b) { return a.score < b.score; });
    runnerUp = 0;
    for (const auto &m : refined)
      if (std::max(std::abs(m.x - best.x), std::abs(m.y - best.y)) > 5)
        runnerUp = std::max(runnerUp, m.score);
    return best;
  }
};

extern "C" SpotlightTracker *spotlightCreate(const uint8_t *luma, int w, int h,
                                             int row, int pixel, double x,
                                             double y) {
  if (!luma || w < 2 || h < 2 || pixel < 1 ||
      row < (w - 1) * int64_t(pixel) + 1 ||
      !(x >= 0 && x <= 1 && y >= 0 && y <= 1))
    return nullptr;
  auto *tracker = new SpotlightTracker(luma, w, h, row, pixel, x, y);
  return tracker;
}

extern "C" SpotlightPoint spotlightLocate(SpotlightTracker *t,
                                          const uint8_t *luma, int w, int h,
                                          int row, int pixel,
                                          int referenceFrame) {
  if (!t || !luma || w < 2 || h < 2 || row < (w - 1) * int64_t(pixel) + 1 ||
      pixel < 1)
    return {0, 0, 0, 0};
  std::swap(t->image, t->previous);
  t->image.sample(luma, w, h, row, pixel);
  if (referenceFrame) {
    t->x = t->refX;
    t->y = t->refY;
    t->found = true;
    return t->last = {t->x, t->y, 1, 1};
  }
  if (t->features.size() < 24)
    return t->last = {t->x, t->y, 0, 0};
  const auto &im = t->image;
  bool sameSize = t->previous.w == im.w && t->previous.h == im.h;
  if (sameSize && t->previous.pixels == im.pixels)
    return t->last;
  int x = int(std::round(t->x * (im.w - 1))),
      y = int(std::round(t->y * (im.h - 1)));
  int radius = std::max(24, std::min(im.w, im.h) / 5);
  auto fullSearch = [&](double &other) {
    return t->search(0, 0, im.w - 1, im.h - 1, other);
  };
  double other;
  Match best = t->found
                   ? t->search(std::max(0, x - radius), std::max(0, y - radius),
                               std::min(im.w - 1, x + radius),
                               std::min(im.h - 1, y + radius), other)
                   : fullSearch(other);
  double margin = best.score - other;
  double qualityFloor = .78, marginFloor = .055;
  bool reliable = best.score >= qualityFloor && margin >= marginFloor;
  if (t->found && !reliable) {
    // A scroll or transition may move the original beyond the local radius.
    // Require stronger appearance and uniqueness for a discontinuous jump.
    best = fullSearch(other);
    margin = best.score - other;
    qualityFloor = .90;
    marginFloor = .10;
    reliable = best.score >= qualityFloor && margin >= marginFloor;
  }
  // A second, stationary lookalike may become the only strong peak after loss.
  // If it was already here while the target was elsewhere, it cannot be the
  // target arriving at this position. Keep the last reliable point.
  bool preexisting =
      t->found && sameSize &&
      std::max(std::abs(best.x - x), std::abs(best.y - y)) > 10 &&
      t->score(t->previous, best.x, best.y, 1) >= .78;
  if (preexisting)
    reliable = false;
  // Confidence expresses distance from the two lock thresholds, with .5 at
  // the decision boundary. It is a matching score, not a calibrated
  // probability.
  double confidence = preexisting
                          ? 0.
                          : std::clamp(.5 + std::min(best.score - qualityFloor,
                                                     margin - marginFloor) /
                                                .24,
                                       0., 1.);
  if (reliable) {
    // Retain the tap's subpixel offset (including edges) rather than snapping
    // a stationary annotation to the downsample grid.
    t->x =
        std::clamp(t->refX + (best.x - t->startX) / double(im.w - 1), 0., 1.);
    t->y =
        std::clamp(t->refY + (best.y - t->startY) / double(im.h - 1), 0., 1.);
    t->found = true;
  }
  return t->last = {t->x, t->y, confidence, int(reliable)};
}

extern "C" void spotlightDestroy(SpotlightTracker *tracker) { delete tracker; }
