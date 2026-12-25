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

  void resizeForSource(int width, int height) {
    double scale = std::min(1., 320. / std::max(width, height));
    w = std::max(2, int(std::round(width * scale)));
    h = std::max(2, int(std::round(height * scale)));
    pixels.resize(size_t(w) * size_t(h));
  }

  void sample(const uint8_t *base, int width, int height, int row, int pixel) {
    resizeForSource(width, height);
    for (int y = 0; y < h; ++y) {
      const uint8_t *line =
          base + size_t((y * int64_t(height) + height / 2) / h) * row;
      for (int x = 0; x < w; ++x) {
        int sx = int((x * int64_t(width) + width / 2) / w);
        pixels[y * w + x] = line[sx * pixel];
      }
    }
  }

  // Average four source pixels per analysis cell for optical flow. The original
  // edge matcher keeps its point-sampled grid for fine screen text.
  void sampleFlow(const uint8_t *base, int width, int height, int row,
                  int pixel) {
    resizeForSource(width, height);
    for (int y = 0; y < h; ++y) {
      auto top = base + size_t((4 * y + 1) * int64_t(height) / (4 * h)) * row;
      auto bottom =
          base + size_t((4 * y + 3) * int64_t(height) / (4 * h)) * row;
      for (int x = 0; x < w; ++x) {
        int a = (4 * x + 1) * int64_t(width) / (4 * w) * pixel,
            b = (4 * x + 3) * int64_t(width) / (4 * w) * pixel;
        pixels[y * w + x] = (top[a] + top[b] + bottom[a] + bottom[b] + 2) / 4;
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
  Patch context, core, coarseContext;
  Signature(const Image &im, int x, int y, float s, int radius)
      : scale(s), context(im, x, y, s, 3 * radius, 5),
        core(im, x, y, s, radius, 4),
        coarseContext(im, x, y, s, 3 * radius, 2) {}
  ScaledMatch match(const Image &im, int x, int y) const {
    float c = context.correlation(im, x, y);
    return {x, y, scale, c >= .45f ? core.correlation(im, x, y) : -1.f, c};
  }
};
// Sparse block-matching optical flow on the analysis grid. Reject flat patches,
// ambiguous displacements and features that fail a return trip to the first
// image.
struct FlowPatch {
  static constexpr int radius = 3, side = 2 * radius + 1, count = side * side;
  float values[count], energy = 0;
  FlowPatch(const Image &im, int x, int y) {
    float sum = 0;
    int i = 0;
    for (int j = -radius; j <= radius; ++j)
      for (int k = -radius; k <= radius; ++k) {
        values[i] = im.at(x + k, y + j);
        sum += values[i++];
      }
    for (auto &v : values) {
      v -= sum / count;
      energy += v * v;
    }
  }
  float score(const Image &im, int x, int y) const {
    if (x < radius || y < radius || x + radius >= im.w || y + radius >= im.h)
      return -1;
    float dot = 0, sum = 0, sq = 0;
    int i = 0;
    for (int j = -radius; j <= radius; ++j) {
      const auto *row = &im.pixels[(y + j) * im.w + x - radius];
      for (int k = 0; k < side; ++k) {
        const float v = row[k];
        dot += values[i++] * v;
        sum += v;
        sq += v * v;
      }
    }
    float variance = sq - sum * sum / count;
    return variance >= count * 36 ? dot / std::sqrt(energy * variance) : -1;
  }
  std::optional<Match> locate(const Image &im, int x, int y, int range) const {
    if (energy < count * 36)
      return {};
    Match best{x, y, -1};
    for (int j = y - range; j <= y + range; ++j)
      for (int i = x - range; i <= x + range; ++i) {
        double q = score(im, i, j);
        if (q > best.score)
          best = {i, j, q};
      }
    if (best.score < .78)
      return {};
    return best;
  }
};

struct FlowMotion {
  double dx, dy, confidence;
};
std::optional<FlowMotion> localFlow(const Image &from, const Image &to, int x,
                                    int y, int guessX, int guessY) {
  if (from.w != to.w || from.h != to.h)
    return {};
  std::vector<FlowMotion> votes;
  for (int j : {-6, -3, 0, 3, 6})
    for (int i : {-6, -3, 0, 3, 6}) {
      int px = x + i, py = y + j;
      FlowPatch patch(from, px, py);
      auto f = patch.locate(to, guessX + i, guessY + j, 5);
      if (!f)
        continue;
      auto back = FlowPatch(to, f->x, f->y).locate(from, px, py, 3);
      if (!back || std::hypot(back->x - px, back->y - py) > 1)
        continue;
      auto refine = [&](int ax, int ay) {
        double l = patch.score(to, f->x - ax, f->y - ay),
               r = patch.score(to, f->x + ax, f->y + ay);
        double curvature = 2 * f->score - l - r;
        return curvature > 0 ? std::clamp(.5 * (r - l) / curvature, -.5, .5)
                             : 0.;
      };
      votes.push_back(
          {f->x - px + refine(1, 0), f->y - py + refine(0, 1), f->score});
    }
  if (votes.size() < 8)
    return {};
  auto mid = [&](bool horizontal) {
    std::vector<double> v;
    for (const auto &p : votes)
      v.push_back(horizontal ? p.dx : p.dy);
    std::nth_element(v.begin(), v.begin() + v.size() / 2, v.end());
    return v[v.size() / 2];
  };
  double dx = mid(true), dy = mid(false);
  FlowMotion sum{};
  size_t n = 0;
  for (const auto &p : votes)
    if (std::hypot(p.dx - dx, p.dy - dy) < 1.25) {
      sum.dx += p.dx;
      sum.dy += p.dy;
      sum.confidence += p.confidence;
      ++n;
    }
  if (n < 8 || n * 3 < votes.size() * 2)
    return {};
  return FlowMotion{sum.dx / n, sum.dy / n, sum.confidence / n};
}
} // namespace

struct SpotlightTracker {
  Image image, previous, beforeLoss, referenceImage, flowImage, pastFlow,
      flowKey;
  double flowKeyX = 0, flowKeyY = 0;
  int flowKeyFrame = -1;
  struct Candidate {
    ScaledMatch match;
    double confidence;
  };
  std::optional<Candidate> pending;
  // Interleave distant sizes across four source pictures; check a pending size
  // and its neighbors every picture so its confirmation is consecutive.
  static constexpr size_t recoveryPhases = 4;
  size_t recoveryPhase = 0, unchangedSearches = 0;
  std::optional<SpotlightPoint> confirmedPrevious;
  SpotlightPoint last{};
  std::vector<Feature> features;
  // Same feature offsets as the immutable tap, with intensities learned on
  // confident unit-scale matches. Never used to search after a loss.
  std::vector<int> recentValues;
  int frameIndex = -1, recentFrame = -1;
  std::vector<Signature> signatures;
  float currentScale = 1;
  double refX, refY, x, y;
  int startX, startY, lastX, lastY;
  bool found = false;

  SpotlightTracker(const uint8_t *base, int w, int h, int row, int pixel,
                   double nx, double ny)
      : refX(nx), refY(ny), x(nx), y(ny) {
    image.sample(base, w, h, row, pixel);
    // Select a descriptor near the tap. Its cell can differ from the exact tap,
    // whose sub-cell offset is preserved when reporting a displacement.
    lastX = startX = int(std::round(nx * (image.w - 1)));
    lastY = startY = int(std::round(ny * (image.h - 1)));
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
    referenceImage.sampleFlow(base, w, h, row, pixel);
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

  SpotlightPoint point(int px, int py, double confidence) const {
    // sample() divides the source into w by h cells, each spanning 1/w or 1/h.
    return {std::clamp(refX + (px - startX) / double(image.w), 0., 1.),
            std::clamp(refY + (py - startY) / double(image.h), 0., 1.),
            confidence, 1};
  }

  SpotlightPoint accept(int px, int py, double confidence, float scale) {
    if (scale == 1 && confidence >= .70) {
      recentFrame = frameIndex;
      recentValues.resize(features.size());
      for (size_t i = 0; i < features.size(); ++i)
        recentValues[i] = image.at(px + features[i].x, py + features[i].y);
    } else if (scale != 1) {
      recentValues.clear();
    }
    auto p = point(px, py, confidence);
    x = p.x;
    y = p.y;
    lastX = px;
    lastY = py;
    found = true;
    currentScale = scale;
    return p;
  }

  // Sample every cell in an 11x11 patch centered on the target. The wider
  // motion and recovery searches can agree on the surrounding texture alone.
  bool matchesDetail(const Image &from, int px, int py, int cx, int cy) const {
    return Patch(from, px, py, 1, 5, 5).correlation(flowImage, cx, cy) >= .55f;
  }

  std::optional<SpotlightPoint> followMotion(const Image &from, int px, int py,
                                             int guessX, int guessY,
                                             double originX, double originY) {
    auto motion = localFlow(from, flowImage, px, py, guessX, guessY);
    // Use a larger neighborhood to disambiguate blurred, fast-moving
    // details. Verify the candidate against the previous frame in reverse.
    if (!motion && &from == &pastFlow) {
      auto locate = [](const Image &source, const Image &destination, int x,
                       int y, int range) -> std::optional<Match> {
        Patch context(source, x, y, 1, 16, 6);
        Match best{x, y, -1};
        for (int j = -range; j <= range; ++j)
          for (int i = -range; i <= range; ++i) {
            int cx = x + i, cy = y + j;
            if (cx < 0 || cy < 0 || cx >= destination.w || cy >= destination.h)
              continue;
            double score = context.correlation(destination, cx, cy);
            if (score > best.score) best = {cx, cy, score};
          }
        if (best.score < .83) return {};
        return best;
      };
      auto candidate = locate(from, flowImage, px, py, 25);
      if (candidate) {
        auto back = locate(flowImage, from, candidate->x, candidate->y, 25);
        if (back && std::hypot(back->x - px, back->y - py) <= 1.5)
          motion = FlowMotion{double(candidate->x - px), double(candidate->y - py),
                              std::min(candidate->score, back->score)};
      }
    }
    if (!motion)
      return {};
    double nx = originX + motion->dx / image.w,
           ny = originY + motion->dy / image.h;
    int cx = startX + int(std::round((nx - refX) * image.w));
    int cy = startY + int(std::round((ny - refY) * image.h));
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1)
      return {};
    // An older, still recognizable patch limits accumulation of fractional
    // errors on a slow pan. Only refine a position supported by adjacent
    // frames.
    if (&from == &pastFlow && flowKeyFrame >= 0 &&
        frameIndex - flowKeyFrame <= 15) {
      int kx = startX + int(std::round((flowKeyX - refX) * image.w));
      int ky = startY + int(std::round((flowKeyY - refY) * image.h));
      auto check = localFlow(flowKey, flowImage, kx, ky, cx, cy);
      if (check) {
        double kdx = (flowKeyX - nx) * image.w + check->dx;
        double kdy = (flowKeyY - ny) * image.h + check->dy;
        if (std::hypot(kdx, kdy) <= 2.) {
          nx += kdx / image.w;
          ny += kdy / image.h;
          cx = startX + int(std::round((nx - refX) * image.w));
          cy = startY + int(std::round((ny - refY) * image.h));
        }
      }
    }
    // Check the final, drift-corrected position before updating either template.
    if (!matchesDetail(from, px, py, cx, cy))
      return {};
    if (flowKeyFrame < 0 || frameIndex - flowKeyFrame >= 15) {
      flowKey = flowImage;
      flowKeyX = nx;
      flowKeyY = ny;
      flowKeyFrame = frameIndex;
    }
    auto p = accept(cx, cy, motion->confidence, currentScale);
    p.x = x = nx;
    p.y = y = ny;
    return p;
  }

  // Bridge a gradual appearance change only near the preceding lock. Score
  // both templates at the same location; a recent lookalike alone is
  // insufficient.
  std::optional<SpotlightPoint> followRecent(int x, int y) {
    if (recentValues.empty())
      return {};
    std::vector<Match> matches;
    for (int py = std::max(0, y - 8); py <= std::min(image.h - 1, y + 8);
         ++py) {
      for (int px = std::max(0, x - 8); px <= std::min(image.w - 1, x + 8);
           ++px) {
        int error = 0;
        for (size_t i = 0; i < features.size(); ++i) {
          const auto &f = features[i];
          error += std::min(
              96, std::abs(image.at(px + f.x, py + f.y) - recentValues[i]));
        }
        double recent = 1. - error / (96. * features.size());
        matches.push_back({px, py, recent});
      }
    }
    const auto best = *std::max_element(
        matches.begin(), matches.end(),
        [](const Match &a, const Match &b) { return a.score < b.score; });
    double other = 0;
    for (const auto &m : matches)
      if (std::max(std::abs(m.x - best.x), std::abs(m.y - best.y)) > 3)
        other = std::max(other, m.score);
    double original = score(image, best.x, best.y, 1);
    double headroom =
        std::min({best.score - .88, best.score - other - .08, original - .60});
    if (headroom < 0)
      return {};
    return accept(best.x, best.y, std::min(1., .5 + headroom / .25), 1);
  }

  // Bound the number of expensive full-patch comparisons at each scale. A
  // whole-frame search uses a sparse 5x5 context patch to propose candidates;
  // both searches refine their best distinct peaks with the full signatures.
  void collectPeaks(const Signature &s, int left, int top, int right,
                    int bottom, bool global, int cx, int cy,
                    std::vector<ScaledMatch> &peaks) const {
    const int step = global ? 3 : 2;
    std::vector<Match> coarse;
    for (int j = top; j <= bottom; j += step) {
      for (int i = left; i <= right; i += step) {
        float quality = global ? s.coarseContext.correlation(image, i, j)
                               : s.match(image, i, j).score();
        if (quality > .40f)
          coarse.push_back({i, j, quality});
      }
    }
    if (!global)
      coarse.push_back({cx, cy, s.match(image, cx, cy).score()});
    for (int n = 0; n < (global ? 8 : 4) && !coarse.empty(); ++n) {
      Match peak = *std::max_element(
          coarse.begin(), coarse.end(),
          [](const auto &a, const auto &b) { return a.score < b.score; });
      auto fine = s.match(image, peak.x, peak.y);
      for (int j = std::max(top, peak.y - step);
           j <= std::min(bottom, peak.y + step); ++j) {
        for (int i = std::max(left, peak.x - step);
             i <= std::min(right, peak.x + step); ++i) {
          auto m = s.match(image, i, j);
          if (m.score() > fine.score())
            fine = m;
        }
      }
      peaks.push_back(fine);
      coarse.erase(std::remove_if(coarse.begin(), coarse.end(),
                                  [&](const auto &m) {
                                    return std::abs(m.x - peak.x) <= 4 &&
                                           std::abs(m.y - peak.y) <= 4;
                                  }),
                   coarse.end());
    }
  }

  std::optional<Candidate>
  strongest(const std::vector<ScaledMatch> &peaks) const {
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
    double confidence = std::min(
        1., .5 + std::min(best.score() - minScore, margin - minMargin) / .4);
    return Candidate{best, confidence};
  }

  std::optional<SpotlightPoint> findScaledTarget(int x, int y, int radius) {
    // Camera zooms on adjacent locked frames have bounded motion and scale.
    std::vector<ScaledMatch> peaks;
    for (const auto &s : signatures) {
      if (s.scale < currentScale * .45f || s.scale > currentScale * 1.8f ||
          (currentScale == 1 && s.scale > .8f && s.scale < 1.2f))
        continue;
      collectPeaks(s, std::max(0, x - radius), std::max(0, y - radius),
                   std::min(image.w - 1, x + radius),
                   std::min(image.h - 1, y + radius), false, x, y, peaks);
    }
    auto candidate = strongest(peaks);
    if (!candidate)
      return {};
    const auto &best = candidate->match;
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
    return accept(best.x, best.y, candidate->confidence, best.scale);
  }

  // After an actual loss, the target can return anywhere and at another size.
  // Compare the original detail AND its surroundings, not just the raw edges.
  std::optional<Candidate> findReturn(int lastX, int lastY) {
    std::vector<ScaledMatch> peaks;
    // Raw edges locate fine UI glyphs that can fall between samples in a
    // coarse full-frame patch search. Verify their positions with the original
    // normalized appearance before using them to recover.
    for (const auto &raw : searchPeaks(0, 0, image.w - 1, image.h - 1)) {
      ScaledMatch peak;
      for (int y = std::max(0, raw.y - 2);
           y <= std::min(image.h - 1, raw.y + 2); ++y)
        for (int x = std::max(0, raw.x - 2);
             x <= std::min(image.w - 1, raw.x + 2); ++x) {
          auto m = signatures.front().match(image, x, y);
          if (m.score() > peak.score())
            peak = m;
        }
      peaks.push_back(peak);
    }
    const float followingScale = pending ? pending->match.scale : currentScale;
    for (size_t i = 0; i < signatures.size(); ++i) {
      const auto &s = signatures[i];
      if (i == 0 || (i - 1) % recoveryPhases == recoveryPhase ||
          (followingScale != 1 && s.scale >= followingScale * .55f &&
           s.scale <= followingScale * 1.8f))
        collectPeaks(s, 0, 0, image.w - 1, image.h - 1, true, 0, 0, peaks);
    }
    recoveryPhase = (recoveryPhase + 1) % recoveryPhases;
    auto candidate = strongest(peaks);
    if (!candidate)
      return {};
    const auto &best = candidate->match;
    // A repeated background must not confirm its own return after a loss.
    if (best.scale == 1 &&
        !matchesDetail(referenceImage, startX, startY, best.x, best.y))
      return {};
    // A newly appearing size needs stronger evidence: a coarse patch shrunk
    // onto unrelated texture can otherwise look alike for successive pictures.
    if ((best.scale < currentScale * .8f ||
         best.scale > currentScale * 1.25f) &&
        (best.core < .76f || best.context < .78f))
      return {};
    if (best.distance(lastX, lastY) > 10 && beforeLoss.w == image.w &&
        beforeLoss.h == image.h) {
      // A lookalike present while the original was still locked cannot be its
      // return. Checking consecutive lost frames here would veto a real return.
      for (const auto &s : signatures) {
        if (s.scale == best.scale &&
            s.match(beforeLoss, best.x, best.y).score() >= .76f)
          return {};
      }
    }
    return candidate;
  }

  SpotlightPoint recover(int lastX, int lastY, bool unchanged) {
    std::optional<Candidate> candidate;
    if (!unchanged)
      unchangedSearches = 0;
    if (unchanged && pending)
      candidate = pending;
    else if (!unchanged || unchangedSearches < recoveryPhases) {
      candidate = findReturn(lastX, lastY);
      if (unchanged)
        ++unchangedSearches;
    }
    if (candidate && pending) {
      const auto &a = pending->match, &b = candidate->match;
      // Require nearby observations on consecutive source pictures. A held
      // picture with another presentation timestamp counts as another picture.
      int maxMotion = std::max(12, std::min(image.w, image.h) / 8);
      if (b.distance(a.x, a.y) <= maxMotion && b.scale >= .5f * a.scale &&
          b.scale <= 2.f * a.scale) {
        confirmedPrevious = point(a.x, a.y, pending->confidence);
        pending.reset();
        return accept(b.x, b.y, candidate->confidence, b.scale);
      }
    }
    pending = candidate;
    return {x, y, 0, 0};
  }

  std::vector<Match> searchPeaks(int left, int top, int right,
                                 int bottom) const {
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
    return refined;
  }

  Match search(int left, int top, int right, int bottom,
               double &runnerUp) const {
    const auto refined = searchPeaks(left, top, right, bottom);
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
  if (!t)
    return {0, 0, 0, 0};
  ++t->frameIndex;
  t->confirmedPrevious.reset();
  if (!luma || w < 2 || h < 2 || row < (w - 1) * int64_t(pixel) + 1 ||
      pixel < 1) {
    t->pending.reset();
    return {0, 0, 0, 0};
  }
  std::swap(t->flowImage, t->pastFlow);
  t->flowImage.sampleFlow(luma, w, h, row, pixel);
  std::swap(t->image, t->previous);
  t->image.sample(luma, w, h, row, pixel);
  // A tap on a featureless reference cannot establish a lock, even on that
  // frame.
  if (t->features.size() < 24)
    return t->last = {t->x, t->y, 0, 0};
  if (referenceFrame) {
    t->pending.reset();
    t->flowKeyFrame = -1;
    t->recentValues.clear();
    t->x = t->refX;
    t->y = t->refY;
    t->lastX = t->startX;
    t->lastY = t->startY;
    t->found = true;
    t->currentScale = 1;
    return t->last = {t->x, t->y, 1, 1};
  }
  const auto &im = t->image;
  bool sameSize = t->previous.w == im.w && t->previous.h == im.h;
  bool unchanged = sameSize && t->previous.pixels == im.pixels;
  // Search from the matched cell, even when the displayed point was clamped
  // at an edge. Keep the seed inside a decoder picture whose size changed.
  int x = std::min(t->lastX, im.w - 1), y = std::min(t->lastY, im.h - 1);
  if (t->found && !t->last.locked)
    return t->last = t->recover(x, y, unchanged);
  if (unchanged)
    return t->last;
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
    if (sameSize && t->last.locked) {
      if (auto p = t->followRecent(x, y))
        return t->last = *p;
      if (auto p = t->followMotion(t->pastFlow, x, y, x, y, t->x, t->y))
        return t->last = *p;
    }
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
  t->recentValues.clear();
  if (!t->found && best.score >= .65) {
    // Before reaching a tap later in the clip, a competing edge peak may be
    // strong. Verify that it cannot also carry the reference neighborhood.
    if (margin < .04) {
      for (const auto &peak : t->searchPeaks(0, 0, im.w - 1, im.h - 1)) {
        if (peak.score < best.score - .04 ||
            std::max(std::abs(peak.x - best.x), std::abs(peak.y - best.y)) <= 5)
          continue;
        auto rival = localFlow(t->referenceImage, t->flowImage, t->startX,
                               t->startY, peak.x, peak.y);
        if (rival && std::hypot(t->startX + rival->dx - best.x,
                                t->startY + rival->dy - best.y) > 5)
          return t->last = {t->x, t->y, confidence, 0};
      }
    }
    if (auto p = t->followMotion(t->referenceImage, t->startX, t->startY,
                                 best.x, best.y, t->refX, t->refY))
      return t->last = *p;
  }
  t->flowKeyFrame = -1;
  if (t->last.locked) {
    t->beforeLoss = t->previous;
    t->unchangedSearches = 0;
  }
  return t->last = {t->x, t->y, confidence, 0};
}

extern "C" int spotlightRecentFrame(const SpotlightTracker *t) {
  return t && !t->recentValues.empty() ? t->recentFrame : -1;
}

extern "C" int spotlightConfirmedPrevious(SpotlightTracker *tracker,
                                          SpotlightPoint *point) {
  if (!tracker || !point || !tracker->confirmedPrevious)
    return 0;
  *point = *tracker->confirmedPrevious;
  return 1;
}

// Match spatially distributed patches and fit a similarity transform. Pair
// hypotheses exclude independent subject motion; the inlier fit refines roll
// below one analysis pixel and avoids mistaking a zoom for translation.
extern "C" SpotlightMotion spotlightSceneMotion(const SpotlightTracker *t) {
  const auto &a = t->pastFlow, &b = t->flowImage;
  SpotlightMotion missing{0, 0, 0, 1, 0};
  if (a.w != b.w || a.h != b.h || a.w < 32 || a.h < 32)
    return missing;
  if (a.pixels == b.pixels)
    return {0, 0, 0, 1, 1};
  struct Pair {
    double x, y, dx, dy;
  };
  std::vector<Pair> matches;
  for (int j = 1; j <= 7; ++j)
    for (int i = 1; i <= 7; ++i) {
      int x = i * a.w / 8, y = j * a.h / 8;
      FlowPatch patch(a, x, y);
      auto f = patch.locate(b, x, y, 9);
      if (!f)
        continue;
      auto back = FlowPatch(b, f->x, f->y).locate(a, x, y, 9);
      if (!back || std::hypot(back->x - x, back->y - y) > 1)
        continue;
      auto sub = [&](int ix, int iy) {
        double l = patch.score(b, f->x - ix, f->y - iy),
               r = patch.score(b, f->x + ix, f->y + iy);
        double k = 2 * f->score - l - r;
        return k > 0 ? std::clamp(.5 * (r - l) / k, -.5, .5) : 0.;
      };
      matches.push_back({x - a.w * .5, y - a.h * .5, f->x - x + sub(1, 0),
                         f->y - y + sub(0, 1)});
    }
  struct Model {
    double u, v, tx, ty;
  };
  auto error = [](const Model &m, const Pair &p) {
    double ex = m.tx + m.u * p.x - m.v * p.y - p.dx,
           ey = m.ty + m.v * p.x + m.u * p.y - p.dy;
    return ex * ex + ey * ey;
  };
  Model best{};
  int support = 0;
  double bestError = 0;
  for (size_t i = 0; i < matches.size(); ++i)
    for (size_t j = 0; j < i; ++j) {
      auto p = matches[i], q = matches[j];
      double x = p.x - q.x, y = p.y - q.y, d = x * x + y * y;
      if (d < std::pow(std::min(a.w, a.h) * .22, 2))
        continue;
      double dx = p.dx - q.dx, dy = p.dy - q.dy;
      double u = (x * dx + y * dy) / d, v = (x * dy - y * dx) / d;
      Model m{u, v, p.dx - u * p.x + v * p.y, p.dy - v * p.x - u * p.y};
      int n = 0;
      double sum = 0;
      for (auto &k : matches) {
        double e = error(m, k);
        if (e < 1.44) {
          ++n;
          sum += e;
        }
      }
      if (n > support || (n == support && sum < bestError)) {
        best = m;
        support = n;
        bestError = sum;
      }
    }
  if (support < 5 || support * 2 < int(matches.size()))
    return missing;
  Pair mean{};
  for (auto &p : matches)
    if (error(best, p) < 1.44) {
      mean.x += p.x;
      mean.y += p.y;
      mean.dx += p.dx;
      mean.dy += p.dy;
    }
  mean.x /= support;
  mean.y /= support;
  mean.dx /= support;
  mean.dy /= support;
  double norm = 0, dot = 0, cross = 0;
  for (auto &p : matches)
    if (error(best, p) < 1.44) {
      double x = p.x - mean.x, y = p.y - mean.y, dx = p.dx - mean.dx,
             dy = p.dy - mean.dy;
      norm += x * x + y * y;
      dot += x * dx + y * dy;
      cross += x * dy - y * dx;
    }
  if (norm <= 0)
    return missing;
  double u = dot / norm, v = cross / norm;
  return {(mean.dx - u * mean.x + v * mean.y) / a.w,
          (mean.dy - v * mean.x - u * mean.y) / a.h, std::atan2(v, 1 + u),
          std::hypot(1 + u, v), 1};
}

extern "C" void spotlightDestroy(SpotlightTracker *tracker) { delete tracker; }
