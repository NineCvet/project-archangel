package com.multimodalapp

import android.graphics.Bitmap
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Tracks location across nearby upright captures after a user confirms a region.
 * Scores describe image continuity. Any failed update ends the session.
 */
internal class ArchangelPhotoTracker {
  data class Region(val x: Double, val y: Double, val width: Double, val height: Double)

  data class Observation(
    val region: Region,
    val confidence: Double,
    val seedSimilarity: Double,
    val ambiguityMargin: Double,
    val elapsedMs: Long,
  )

  companion object {
    const val MAX_FRAME_GAP_MS = 1_400L
    const val MAX_SESSION_MS = 5_000L
    private const val MAX_EDGE = 360
    private const val MIN_PATCH_SIDE = 16
    private const val FRAME_MARGIN = 2
    private const val GRID_SIDE = 12
    private const val GRID_SIZE = GRID_SIDE * GRID_SIDE
    private const val MIN_ENERGY = GRID_SIZE * 12.0 * 12.0
    private const val MIN_ADJACENT_SIMILARITY = 0.88
    private const val MIN_SEED_SIMILARITY = 0.83
    private const val MIN_ALTERNATE_MARGIN = 0.045
    private val localScales = listOf(0.90, 1.0, 1.10)
  }

  private data class GrayFrame(val width: Int, val height: Int, val pixels: IntArray)

  private data class Patch(val x: Int, val y: Int, val width: Int, val height: Int) {
    val centerX: Double get() = x + width / 2.0
    val centerY: Double get() = y + height / 2.0

    fun fits(frame: GrayFrame): Boolean =
      x >= FRAME_MARGIN && y >= FRAME_MARGIN &&
        x + width <= frame.width - FRAME_MARGIN && y + height <= frame.height - FRAME_MARGIN

    fun asRegion(frame: GrayFrame): Region = Region(
      x.toDouble() / frame.width,
      y.toDouble() / frame.height,
      width.toDouble() / frame.width,
      height.toDouble() / frame.height,
    )
  }

  private data class Signature(val centered: DoubleArray, val mean: Double, val energy: Double)

  private data class Session(
    val confirmedAt: Long,
    val lastAt: Long,
    val frame: GrayFrame,
    val patch: Patch,
    val previous: Signature,
    val seed: Signature,
    val seedPatch: Patch,
  )

  private data class Candidate(val patch: Patch, val local: Double, val seed: Double) {
    val score: Double get() = 0.70 * local + 0.30 * seed
  }

  private data class Match(val candidate: Candidate, val margin: Double) {
    fun reliable(): Boolean =
      candidate.local >= MIN_ADJACENT_SIMILARITY &&
        candidate.seed >= MIN_SEED_SIMILARITY && margin >= MIN_ALTERNATE_MARGIN
  }

  private var session: Session? = null

  /** The timestamps for [start] and [update] must use one monotonic capture clock. */
  @Synchronized
  fun start(bitmap: Bitmap, region: Region, atMs: Long): Boolean {
    session = null
    if (atMs < 0 || !region.isValid()) return false
    val frame = grayscale(bitmap) ?: return false
    val patch = region.toPatch(frame)
    if (patch.width < MIN_PATCH_SIDE || patch.height < MIN_PATCH_SIDE || !patch.fits(frame)) return false
    val seed = signature(frame, patch) ?: return false
    session = Session(atMs, atMs, frame, patch, seed, seed, patch)
    return true
  }

  @Synchronized
  fun update(bitmap: Bitmap, atMs: Long): Observation? {
    val prior = session ?: return null
    session = null
    if (atMs <= prior.lastAt || atMs - prior.lastAt > MAX_FRAME_GAP_MS ||
      atMs - prior.confirmedAt > MAX_SESSION_MS) return null
    val frame = grayscale(bitmap) ?: return null
    if (frame.width != prior.frame.width || frame.height != prior.frame.height) return null
    val forward = search(frame, prior.patch, prior.previous, prior.seed, prior.seedPatch) ?: return null
    if (!forward.reliable()) return null
    val winner = forward.candidate
    val next = signature(frame, winner.patch) ?: return null
    val backward = search(prior.frame, winner.patch, next, prior.seed, prior.seedPatch) ?: return null
    if (!backward.reliable() || !matchesPreviousPosition(backward.candidate.patch, prior.patch)) return null

    session = prior.copy(lastAt = atMs, frame = frame, patch = winner.patch, previous = next)
    return Observation(winner.patch.asRegion(frame), winner.local, winner.seed, forward.margin, atMs - prior.confirmedAt)
  }

  @Synchronized
  fun reset() {
    session = null
  }

  private fun Region.isValid(): Boolean =
    x.isFinite() && y.isFinite() && width.isFinite() && height.isFinite() &&
      x >= 0.0 && y >= 0.0 && width > 0.0 && height > 0.0 &&
      x + width <= 1.0 && y + height <= 1.0 && width * height <= 0.45

  private fun Region.toPatch(frame: GrayFrame): Patch {
    val left = floor(x * frame.width).toInt()
    val top = floor(y * frame.height).toInt()
    val right = ceil((x + width) * frame.width).toInt()
    val bottom = ceil((y + height) * frame.height).toInt()
    return Patch(left, top, right - left, bottom - top)
  }

  private fun grayscale(bitmap: Bitmap): GrayFrame? {
    if (bitmap.isRecycled) return null
    val ratio = minOf(1.0, MAX_EDGE.toDouble() / maxOf(bitmap.width, bitmap.height))
    val width = (bitmap.width * ratio).roundToInt().coerceAtLeast(1)
    val height = (bitmap.height * ratio).roundToInt().coerceAtLeast(1)
    val scaled = Bitmap.createScaledBitmap(bitmap, width, height, true)
    try {
      val readable = if (scaled.config == Bitmap.Config.HARDWARE) scaled.copy(Bitmap.Config.ARGB_8888, false)
        ?: return null else scaled
      try {
        val pixels = IntArray(width * height)
        readable.getPixels(pixels, 0, width, 0, 0, width, height)
        for (i in pixels.indices) {
          val pixel = pixels[i]
          val red = (pixel ushr 16) and 255
          val green = (pixel ushr 8) and 255
          val blue = pixel and 255
          pixels[i] = (red * 77 + green * 150 + blue * 29) ushr 8
        }
        return GrayFrame(width, height, pixels)
      } finally {
        if (readable !== scaled) readable.recycle()
      }
    } finally {
      if (scaled !== bitmap) scaled.recycle()
    }
  }

  private fun offsets(stride: Int, width: Int, height: Int): IntArray =
    IntArray(GRID_SIZE) { index ->
      val x = (2 * (index % GRID_SIDE) + 1) * width / (2 * GRID_SIDE)
      val y = (2 * (index / GRID_SIDE) + 1) * height / (2 * GRID_SIDE)
      y * stride + x
    }

  private fun signature(frame: GrayFrame, patch: Patch): Signature? {
    val begin = patch.y * frame.width + patch.x
    val samples = offsets(frame.width, patch.width, patch.height)
    val mean = samples.sumOf { frame.pixels[begin + it] }.toDouble() / GRID_SIZE
    val centered = DoubleArray(GRID_SIZE) { frame.pixels[begin + samples[it]] - mean }
    val energy = centered.sumOf { it * it }
    return if (energy < MIN_ENERGY) null else Signature(centered, mean, energy)
  }

  private fun search(
    frame: GrayFrame,
    neighbor: Patch,
    previous: Signature,
    seed: Signature,
    seedPatch: Patch,
  ): Match? {
    val radiusX = (frame.width * 0.13).roundToInt().coerceIn(6, 42)
    val radiusY = (frame.height * 0.13).roundToInt().coerceIn(6, 42)
    val candidates = ArrayList<Candidate>()
    val shapes = localScales.mapNotNull { scale ->
      val width = (neighbor.width * scale).roundToInt()
      val height = (neighbor.height * scale).roundToInt()
      if (width < MIN_PATCH_SIDE || height < MIN_PATCH_SIDE ||
        width !in (seedPatch.width * 0.72).roundToInt()..(seedPatch.width * 1.39).roundToInt() ||
        height !in (seedPatch.height * 0.72).roundToInt()..(seedPatch.height * 1.39).roundToInt()
      ) null else Patch(0, 0, width, height) to offsets(frame.width, width, height)
    }
    for ((shape, offsets) in shapes) {
      val x = (neighbor.centerX - shape.width / 2.0).roundToInt()
      val y = (neighbor.centerY - shape.height / 2.0).roundToInt()
      for (dx in -radiusX..radiusX step 3) {
        for (dy in -radiusY..radiusY step 3) {
          val patch = shape.copy(x = x + dx, y = y + dy)
          score(frame, patch, offsets, previous, seed)?.let(candidates::add)
        }
      }
      score(frame, shape.copy(x = x, y = y), offsets, previous, seed)?.let(candidates::add)
    }

    val coarse = candidates.maxByOrNull { it.score } ?: return null
    val rival = strongestDistinctCandidate(candidates, coarse)
    // Refine the rival too, so the search grid alone cannot create a confidence margin.
    for (peak in listOfNotNull(coarse, rival)) {
      for ((shape, offsets) in shapes) {
        val x = (peak.patch.centerX - shape.width / 2.0).roundToInt()
        val y = (peak.patch.centerY - shape.height / 2.0).roundToInt()
        for (dx in -2..2) {
          for (dy in -2..2) {
            val patch = shape.copy(x = x + dx, y = y + dy)
            score(frame, patch, offsets, previous, seed)?.let(candidates::add)
          }
        }
      }
    }
    val best = candidates.maxBy { it.score }
    val alternate = strongestDistinctCandidate(candidates, best) ?: return null
    return Match(best, best.score - alternate.score)
  }

  private fun strongestDistinctCandidate(candidates: List<Candidate>, best: Candidate): Candidate? {
    val distance = maxOf(5.0, minOf(best.patch.width, best.patch.height) * 0.40)
    return candidates.asSequence()
      .filter { centerDistanceSquared(best.patch, it.patch) >= distance * distance }
      .maxByOrNull { it.score }
  }

  private fun score(
    frame: GrayFrame,
    patch: Patch,
    offsets: IntArray,
    previous: Signature,
    seed: Signature,
  ): Candidate? {
    if (!patch.fits(frame)) return null
    val start = patch.y * frame.width + patch.x
    var sum = 0
    var squares = 0
    var adjacentProduct = 0.0
    var seedProduct = 0.0
    for (i in offsets.indices) {
      val value = frame.pixels[start + offsets[i]]
      sum += value
      squares += value * value
      adjacentProduct += value * previous.centered[i]
      seedProduct += value * seed.centered[i]
    }
    val mean = sum.toDouble() / GRID_SIZE
    val energy = squares - mean * sum
    if (energy < MIN_ENERGY || abs(mean - seed.mean) > 38 || abs(mean - previous.mean) > 26) return null
    return Candidate(
      patch,
      (adjacentProduct / sqrt(energy * previous.energy)).coerceIn(-1.0, 1.0),
      (seedProduct / sqrt(energy * seed.energy)).coerceIn(-1.0, 1.0),
    )
  }

  private fun matchesPreviousPosition(actual: Patch, expected: Patch): Boolean =
    centerDistanceSquared(actual, expected) <= 16.0 &&
      abs(actual.width - expected.width) <= maxOf(2.0, expected.width * 0.12) &&
      abs(actual.height - expected.height) <= maxOf(2.0, expected.height * 0.12)

  private fun centerDistanceSquared(a: Patch, b: Patch): Double {
    val dx = a.centerX - b.centerX
    val dy = a.centerY - b.centerY
    return dx * dx + dy * dy
  }
}
