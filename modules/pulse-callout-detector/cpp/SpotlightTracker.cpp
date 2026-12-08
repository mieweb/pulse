#include "../ios/SpotlightTracker.h"
#include <algorithm>
#include <cmath>
#include <optional>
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
  float interpolate(float u, float v) const {
    int i = int(std::floor(u)), j = int(std::floor(v));
    float fx = u - i, fy = v - j;
    return (1 - fy) * ((1 - fx) * at(i, j) + fx * at(i + 1, j)) +
           fy * ((1 - fx) * at(i, j + 1) + fx * at(i + 1, j + 1));
  }
};

struct Feature {
  int x, y, value;
};
struct Match {
  int x, y;
  double score;
};
// At a new zoom, compare both the mark under the tap and its surroundings with
// the original reference. Cache a sparse, antialiased patch for each scale.
struct Patch {
  struct Point {
    int x, y;
    float value;
  };
  std::vector<Point> points;
  float mean = 0, norm = 0;

  Patch(const Image &ref, int x, int y, float scale, int radius, int steps) {
    int extent = std::max(2, int(std::round(radius * scale)));
    int stride = std::max(1, int(std::ceil(float(extent) / steps)));
    for (int dy = -extent; dy <= extent; dy += stride) {
      for (int dx = -extent; dx <= extent; dx += stride) {
        float value = 0;
        for (float oy : {-.33f, .33f}) {
          for (float ox : {-.33f, .33f}) {
            value +=
                ref.interpolate(x + (dx + ox) / scale, y + (dy + oy) / scale);
          }
        }
        points.push_back({dx, dy, value / 4});
        mean += value / 4;
      }
    }
    mean /= points.size();
    for (auto &p : points) {
      p.value -= mean;
      norm += p.value * p.value;
    }
  }

  float correlation(const Image &im, int x, int y) const {
    // Normalized cross-correlation tolerates exposure shifts. Flat reference
    // patches
    // (<6 luma units RMS) or nearly blank candidates cannot identify a target.
    if (norm < points.size() * 36.f)
      return -1;
    float dot = 0, sum = 0, squared = 0;
    for (const auto &p : points) {
      float v = im.at(x + p.x, y + p.y);
      dot += v * p.value;
      sum += v;
      squared += v * v;
    }
    float centered = squared - sum * sum / points.size();
    if (centered < norm * .16f || std::abs(sum / points.size() - mean) > 40)
      return -1;
    return dot / std::sqrt(norm * centered);
  }
};

struct ScaledMatch {
  int x = 0, y = 0;
  float scale = 1, core = -1, context = -1;
  float score() const { return .65f * context + .35f * core; }
  int distance(int px, int py) const {
    return std::max(std::abs(x - px), std::abs(y - py));
  }
  static bool weaker(const ScaledMatch &a, const ScaledMatch &b) {
    return a.score() < b.score();
  }
};

struct Signature {
  float scale;
  Patch context, core;
  Signature(const Image &im, int x, int y, float s, int radius)
      : scale(s), context(im, x, y, s, 3 * radius, 5),
        core(im, x, y, s, radius, 4) {}
  ScaledMatch match(const Image &im, int x, int y) const {
    float c = context.correlation(im, x, y);
    return {x, y, scale, c >= .45f ? core.correlation(im, x, y) : -1.f, c};
  }
};
} // namespace

struct SpotlightTracker {
  Image image, previous;
  SpotlightPoint last{};
  std::vector<Feature> features;
  std::vector<Signature> signatures;
  float currentScale = 1;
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
    int radius = std::clamp(std::min(image.w, image.h) / 15, 9, 15);
    for (float scale : {1.f, .25f, .30f, .36f, .43f, .52f, .62f, .74f, .87f,
                        1.18f, 1.40f, 1.65f, 2.f})
      signatures.emplace_back(image, startX, startY, scale, radius);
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

  SpotlightPoint accept(int px, int py, double confidence, float scale) {
    // Keep the original tap's subpixel offset rather than snapping to the luma
    // grid.
    x = std::clamp(refX + (px - startX) / double(image.w - 1), 0., 1.);
    y = std::clamp(refY + (py - startY) / double(image.h - 1), 0., 1.);
    found = true;
    currentScale = scale;
    return {x, y, confidence, 1};
  }

  std::optional<SpotlightPoint> findScaledTarget(int x, int y, int radius) {
    // Camera zooms move adjacent frames continuously. Limit this more expensive
    // search to the last known neighborhood and plausible frame-to-frame
    // scales.
    int left = std::max(0, x - radius),
        right = std::min(image.w - 1, x + radius);
    int top = std::max(0, y - radius),
        bottom = std::min(image.h - 1, y + radius);
    std::vector<ScaledMatch> peaks;
    for (const auto &s : signatures) {
      if (s.scale < currentScale * .45f || s.scale > currentScale * 1.8f ||
          (currentScale == 1 && s.scale > .8f && s.scale < 1.2f))
        continue;
      std::vector<ScaledMatch> coarse;
      for (int j = top; j <= bottom; j += 2) {
        for (int i = left; i <= right; i += 2) {
          auto m = s.match(image, i, j);
          if (m.score() > .40f)
            coarse.push_back(m);
        }
      }
      // A stationary or gently moving target may fall between coarse grid
      // points.
      coarse.push_back(s.match(image, x, y));
      for (int n = 0; n < 4 && !coarse.empty(); ++n) {
        auto best =
            std::max_element(coarse.begin(), coarse.end(), ScaledMatch::weaker);
        ScaledMatch peak = *best, fine = peak;
        for (int j = std::max(top, peak.y - 2);
             j <= std::min(bottom, peak.y + 2); ++j) {
          for (int i = std::max(left, peak.x - 2);
               i <= std::min(right, peak.x + 2); ++i) {
            auto m = s.match(image, i, j);
            if (m.score() > fine.score())
              fine = m;
          }
        }
        peaks.push_back(fine);
        coarse.erase(std::remove_if(coarse.begin(), coarse.end(),
                                    [&](const auto &m) {
                                      return m.distance(peak.x, peak.y) <= 4;
                                    }),
                     coarse.end());
      }
    }
    if (peaks.empty())
      return {};
    auto best =
        *std::max_element(peaks.begin(), peaks.end(), ScaledMatch::weaker);
    float other = 0;
    for (const auto &m : peaks)
      if (m.distance(best.x, best.y) > 4)
        other = std::max(other, m.score());
    float margin = best.score() - other;
    // The wider patch estimates camera zoom. The tap's own patch must still
    // match after a disappearance. Reject ties with a spatially separate peak.
    constexpr float minScore = .68f, minMargin = .065f;
    if (best.core < .55f || best.context < .66f || best.score() < minScore ||
        margin < minMargin)
      return {};
    // Switching away from the ordinary matcher requires a visibly better fit
    // than the same patch at its reference size.
    if (currentScale == 1 &&
        best.score() <
            signatures.front().match(image, best.x, best.y).score() + .07f)
      return {};
    // A similar object already visible elsewhere hasn't moved here since the
    // last frame.
    if (best.distance(x, y) > 8 && previous.w == image.w &&
        previous.h == image.h) {
      for (const auto &s : signatures) {
        if (s.scale == best.scale &&
            s.match(previous, best.x, best.y).score() >= .76f)
          return {};
      }
    }
    double confidence = std::min(
        1., .5 + std::min(best.score() - minScore, margin - minMargin) / .4);
    return accept(best.x, best.y, confidence, best.scale);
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
  // A tap on a featureless reference cannot establish a lock, even on that frame.
  if (t->features.size() < 24)
    return t->last = {t->x, t->y, 0, 0};
  if (referenceFrame) {
    t->x = t->refX;
    t->y = t->refY;
    t->found = true;
    t->currentScale = 1;
    return t->last = {t->x, t->y, 1, 1};
  }
  const auto &im = t->image;
  bool sameSize = t->previous.w == im.w && t->previous.h == im.h;
  if (sameSize && t->previous.pixels == im.pixels)
    return t->last;
  int x = int(std::round(t->x * (im.w - 1))),
      y = int(std::round(t->y * (im.h - 1)));
  int radius = std::max(24, std::min(im.w, im.h) / 5);
  bool scaledFirst = t->found && t->currentScale != 1;
  if (scaledFirst) {
    if (auto p = t->findScaledTarget(x, y, radius))
      return t->last = *p;
  }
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
    if (!scaledFirst) {
      if (auto p = t->findScaledTarget(x, y, radius))
        return t->last = *p;
    }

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
  if (reliable)
    return t->last = t->accept(best.x, best.y, confidence, 1);
  return t->last = {t->x, t->y, confidence, 0};
}

extern "C" void spotlightDestroy(SpotlightTracker *tracker) { delete tracker; }
