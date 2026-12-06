package com.multimodalapp

import android.graphics.Bitmap
import java.util.PriorityQueue
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/** Local, optional corroboration of a photographed mark. The caller owns the input bitmaps. */
internal object ArchangelLogoMatcher {
  private const val MAX_INPUT_PIXELS = 4_000_000
  private const val MAX_SEARCH_EDGE = 1_000
  private const val MAX_POINTS_PER_SCALE = 120
  private const val RESAMPLE_PRECISION = 22
  private const val DESCRIPTOR_SIZE = 128
  private const val FEATURE_MARGIN = 13
  private const val SUPPRESSION_RADIUS = 5
  private const val PEAK_TILE = 16
  private const val MATCH_RATIO = 0.82f
  private const val MIN_INLIERS = 5
  private const val MIN_HORIZONTAL_SPAN = 0.28
  private const val MIN_VERTICAL_SPAN = 0.10
  private const val FULL_TURN = 2 * PI
  private val pyramid = doubleArrayOf(1.0, 0.71, 0.50, 0.35)

  internal class Reference internal constructor(internal val features: FeatureSet)

  data class Evidence(
    val accepted: Boolean,
    val referenceKeypoints: Int,
    val candidateKeypoints: Int,
    val distinctMutualMatches: Int,
    val similarityInliers: Int,
    val referenceSpanX: Double,
    val referenceSpanY: Double,
    val medianReprojectionErrorPx: Double?,
    val matchCenterX: Double?,
    val matchCenterY: Double?,
  )

  fun buildReference(markBitmap: Bitmap): Reference = Reference(features(readPixels(markBitmap)))

  fun match(reference: Reference, candidateBitmap: Bitmap): Evidence {
    val candidate = features(readPixels(candidateBitmap))
    val pairs = correspondences(reference.features.points, candidate.points)
    val fit = bestSimilarity(pairs, reference.features, candidate.width)
    val spanX = fit?.spanX ?: 0.0
    val spanY = fit?.spanY ?: 0.0
    val count = fit?.inliers?.size ?: 0
    return Evidence(
      accepted = count >= MIN_INLIERS && spanX >= MIN_HORIZONTAL_SPAN && spanY >= MIN_VERTICAL_SPAN,
      referenceKeypoints = reference.features.points.size,
      candidateKeypoints = candidate.points.size,
      distinctMutualMatches = pairs.size,
      similarityInliers = count,
      referenceSpanX = spanX,
      referenceSpanY = spanY,
      medianReprojectionErrorPx = fit?.medianError,
      matchCenterX = fit?.inliers?.map { it.candidate.x }?.let(::median)?.div(candidate.width),
      matchCenterY = fit?.inliers?.map { it.candidate.y }?.let(::median)?.div(candidate.height),
    )
  }

  internal data class Keypoint(val x: Double, val y: Double, val descriptor: FloatArray)
  internal data class FeatureSet(val width: Int, val height: Int, val points: List<Keypoint>)
  private data class Picture(val width: Int, val height: Int, val pixels: IntArray)
  private data class Kernel(val start: Int, val weights: IntArray)
  private data class Peak(val tile: Int, val position: Int, val strength: Double)
  private data class Correspondence(val reference: Keypoint, val candidate: Keypoint, val distance: Float)
  private data class Fit(val inliers: List<Correspondence>, val spanX: Double, val spanY: Double, val medianError: Double)

  private fun readPixels(bitmap: Bitmap): Picture {
    val area = bitmap.width.toLong() * bitmap.height
    val source = if (area > MAX_INPUT_PIXELS) {
      val factor = sqrt(MAX_INPUT_PIXELS.toDouble() / area)
      Bitmap.createScaledBitmap(bitmap, (bitmap.width * factor).toInt().coerceAtLeast(1),
        (bitmap.height * factor).toInt().coerceAtLeast(1), true)
    } else bitmap
    try {
      val width = source.width
      val height = source.height
      val pixels = IntArray(width * height)
      source.getPixels(pixels, 0, width, 0, 0, width, height)
      return Picture(width, height, pixels)
    } finally {
      if (source !== bitmap) source.recycle()
    }
  }

  private fun features(source: Picture): FeatureSet {
    val baseScale = min(1.0, MAX_SEARCH_EDGE.toDouble() / maxOf(source.width, source.height))
    val points = ArrayList<Keypoint>(pyramid.size * MAX_POINTS_PER_SCALE)
    for (factor in pyramid) {
      val scale = factor * baseScale
      val width = Math.rint(source.width * scale).toInt()
      val height = Math.rint(source.height * scale).toInt()
      if (min(width, height) < 30) continue
      val pixels = resize(source, width, height)
      val gray = DoubleArray(pixels.size) { i ->
        val pixel = pixels[i]
        val r = pixel ushr 16 and 255
        val g = pixel ushr 8 and 255
        val b = pixel and 255
        ((19595 * r + 38470 * g + 7471 * b + 32768) shr 16) / 255.0
      }
      val gx = DoubleArray(gray.size)
      val gy = DoubleArray(gray.size)
      for (y in 0 until height) for (x in 0 until width) {
        val at = y * width + x
        val left = (x - 1).coerceAtLeast(0)
        val right = (x + 1).coerceAtMost(width - 1)
        val above = (y - 1).coerceAtLeast(0)
        val below = (y + 1).coerceAtMost(height - 1)
        gx[at] = (gray[y * width + right] - gray[y * width + left]) / (right - left)
        gy[at] = (gray[below * width + x] - gray[above * width + x]) / (below - above)
      }
      val response = cornerResponse(gx, gy, width, height)
      for (position in pickPeaks(response, width, height)) {
        val x = position % width
        val y = position / width
        points.add(Keypoint(x / scale, y / scale, describe(gx, gy, width, x, y)))
      }
    }
    return FeatureSet(source.width, source.height, points)
  }

  private fun resize(source: Picture, width: Int, height: Int): IntArray {
    if (width == source.width && height == source.height) return source.pixels
    val xTaps = kernels(source.width, width)
    val yTaps = kernels(source.height, height)
    // Preserve the vertical-first order used by the fixture benchmark.
    val vertical = IntArray(source.width * height)
    for (y in 0 until height) for (x in 0 until source.width) {
      val taps = yTaps[y]
      vertical[y * source.width + x] = filterPixel(source.pixels, taps.start * source.width + x,
        source.width, taps.weights)
    }
    val result = IntArray(width * height)
    for (y in 0 until height) for (x in 0 until width) {
      val taps = xTaps[x]
      result[y * width + x] = filterPixel(vertical, y * source.width + taps.start, 1, taps.weights)
    }
    return result
  }

  private fun kernels(input: Int, output: Int): Array<Kernel> {
    val ratio = input.toDouble() / output
    val scale = maxOf(1.0, ratio)
    val support = 3 * scale
    return Array(output) { i ->
      val center = (i + 0.5) * ratio
      val left = (center - support + 0.5).toInt().coerceAtLeast(0)
      val right = (center + support + 0.5).toInt().coerceAtMost(input)
      val weights = DoubleArray(right - left) { j ->
        val x = (left + j + 0.5 - center) / scale
        when {
          x == 0.0 -> 1.0
          abs(x) >= 3 -> 0.0
          else -> (sin(PI * x) / (PI * x)) * (sin(PI * x / 3) / (PI * x / 3))
        }
      }
      val sum = weights.sum()
      // Match the reference implementation's 8-bit Lanczos rounding between both passes.
      val coefficients = IntArray(weights.size) { j ->
        val fixed = weights[j] / sum * (1 shl RESAMPLE_PRECISION)
        (fixed + if (fixed < 0) -0.5 else 0.5).toInt()
      }
      Kernel(left, coefficients)
    }
  }

  private fun filterPixel(pixels: IntArray, start: Int, stride: Int, weights: IntArray): Int {
    val round = 1L shl (RESAMPLE_PRECISION - 1)
    var red = round
    var green = round
    var blue = round
    for (i in weights.indices) {
      val pixel = pixels[start + i * stride]
      red += (pixel ushr 16 and 255) * weights[i]
      green += (pixel ushr 8 and 255) * weights[i]
      blue += (pixel and 255) * weights[i]
    }
    return ((red shr RESAMPLE_PRECISION).toInt().coerceIn(0, 255) shl 16) or
      ((green shr RESAMPLE_PRECISION).toInt().coerceIn(0, 255) shl 8) or
      (blue shr RESAMPLE_PRECISION).toInt().coerceIn(0, 255)
  }

  private fun cornerResponse(gx: DoubleArray, gy: DoubleArray, width: Int, height: Int): DoubleArray {
    val stride = width + 1
    val xx = DoubleArray(stride * (height + 1))
    val yy = DoubleArray(xx.size)
    val xy = DoubleArray(xx.size)
    for (y in 0 until height) {
      var rowXX = 0.0
      var rowYY = 0.0
      var rowXY = 0.0
      for (x in 0 until width) {
        val pos = y * width + x
        val sum = (y + 1) * stride + x + 1
        rowXX += gx[pos] * gx[pos]
        rowYY += gy[pos] * gy[pos]
        rowXY += gx[pos] * gy[pos]
        xx[sum] = xx[sum - stride] + rowXX
        yy[sum] = yy[sum - stride] + rowYY
        xy[sum] = xy[sum - stride] + rowXY
      }
    }
    fun window(values: DoubleArray, left: Int, right: Int, top: Int, bottom: Int): Double =
      values[bottom + right] - values[bottom + left] - values[top + right] + values[top + left]
    val response = DoubleArray(gx.size)
    for (y in FEATURE_MARGIN until height - FEATURE_MARGIN) {
      val top = (y - 2) * stride
      val bottom = (y + 3) * stride
      for (x in FEATURE_MARGIN until width - FEATURE_MARGIN) {
        val left = x - 2
        val right = x + 3
        val sumXX = window(xx, left, right, top, bottom)
        val sumYY = window(yy, left, right, top, bottom)
        val sumXY = window(xy, left, right, top, bottom)
        val trace = sumXX + sumYY
        response[y * width + x] = sumXX * sumYY - sumXY * sumXY - 0.045 * trace * trace
      }
    }
    return response
  }

  private fun pickPeaks(response: DoubleArray, width: Int, height: Int): List<Int> {
    val across = (width + PEAK_TILE - 1) / PEAK_TILE
    val down = (height + PEAK_TILE - 1) / PEAK_TILE
    val peaks = arrayOfNulls<Peak>(across * down)
    val queue = PriorityQueue(compareByDescending<Peak> { it.strength }.thenBy { it.position })
    fun refresh(tile: Int) {
      val x = (tile % across) * PEAK_TILE
      val y = (tile / across) * PEAK_TILE
      var position = -1
      var max = 0.0
      for (row in y until min(y + PEAK_TILE, height)) for (column in x until min(x + PEAK_TILE, width)) {
        val i = row * width + column
        if (response[i] > max) {
          max = response[i]
          position = i
        }
      }
      val peak = if (position >= 0) Peak(tile, position, max) else null
      peaks[tile] = peak
      if (peak != null) queue.add(peak)
    }
    for (tile in peaks.indices) refresh(tile)
    val cutoff = maxOf(1e-7, (queue.peek()?.strength ?: 0.0) * 0.007)
    val coordinates = ArrayList<Int>(MAX_POINTS_PER_SCALE)
    while (coordinates.size < MAX_POINTS_PER_SCALE) {
      val peak = queue.poll() ?: break
      if (peak !== peaks[peak.tile]) continue
      if (peak.strength < cutoff) break
      coordinates.add(peak.position)
      val x = peak.position % width
      val y = peak.position / width
      val left = x - SUPPRESSION_RADIUS
      val right = x + SUPPRESSION_RADIUS
      val top = y - SUPPRESSION_RADIUS
      val bottom = y + SUPPRESSION_RADIUS
      for (row in top..bottom) response.fill(0.0, row * width + left, row * width + right + 1)
      for (row in top / PEAK_TILE..bottom / PEAK_TILE) for (col in left / PEAK_TILE..right / PEAK_TILE) {
        val tile = row * across + col
        val previous = peaks[tile]
        if (previous != null && response[previous.position] == 0.0) refresh(tile)
      }
    }
    return coordinates
  }

  private fun describe(gx: DoubleArray, gy: DoubleArray, width: Int, x: Int, y: Int): FloatArray {
    val histogram = DoubleArray(36)
    for (row in y - 6..y + 6) for (col in x - 6..x + 6) {
      val i = row * width + col
      val bin = (positiveAngle(atan2(gy[i], gx[i])) * 36 / FULL_TURN).toInt() % 36
      histogram[bin] += hypot(gx[i], gy[i])
    }
    val orientation = histogram.indices.maxBy { histogram[it] }
    val angle = (orientation + 0.5) * FULL_TURN / 36
    val cos = cos(angle)
    val sin = sin(angle)
    val descriptor = DoubleArray(DESCRIPTOR_SIZE)
    for (row in -8..7) for (col in -8..7) {
      val u = x + cos * col - sin * row
      val v = y + sin * col + cos * row
      val dx = sample(gx, width, u, v)
      val dy = sample(gy, width, u, v)
      val weight = hypot(dx, dy) * exp(-(col * col + row * row) / 128.0)
      val bin = positiveAngle(atan2(dy, dx) - angle) * 8 / FULL_TURN
      val lower = bin.toInt()
      val fraction = bin - lower
      val start = (((row + 8) / 4) * 4 + (col + 8) / 4) * 8
      descriptor[start + lower % 8] += weight * (1 - fraction)
      descriptor[start + (lower + 1) % 8] += weight * fraction
    }
    val total = descriptor.sum().coerceAtLeast(1e-8)
    return FloatArray(DESCRIPTOR_SIZE) { sqrt(descriptor[it] / total).toFloat() }
  }

  private fun positiveAngle(angle: Double): Double {
    val turn = angle % FULL_TURN
    return if (turn < 0) turn + FULL_TURN else turn
  }

  private fun sample(field: DoubleArray, width: Int, x: Double, y: Double): Double {
    val left = x.toInt()
    val top = y.toInt()
    val dx = x - left
    val dy = y - top
    val at = top * width + left
    return (1 - dx) * ((1 - dy) * field[at] + dy * field[at + width]) +
      dx * ((1 - dy) * field[at + 1] + dy * field[at + width + 1])
  }

  private fun correspondences(reference: List<Keypoint>, candidate: List<Keypoint>): List<Correspondence> {
    if (reference.size < 2 || candidate.size < 2) return emptyList()
    val reverseIndices = IntArray(candidate.size)
    val reverseDistances = FloatArray(candidate.size) { Float.POSITIVE_INFINITY }
    val forwardIndices = IntArray(reference.size)
    val forwardDistances = FloatArray(reference.size)
    val runnerDistances = FloatArray(reference.size)
    for (i in reference.indices) {
      val left = reference[i].descriptor
      var best = Float.POSITIVE_INFINITY
      var next = Float.POSITIVE_INFINITY
      for (j in candidate.indices) {
        val right = candidate[j].descriptor
        var dot = 0f
        for (k in 0 until DESCRIPTOR_SIZE) dot += left[k] * right[k]
        val distance = (2f - 2f * dot).coerceAtLeast(0f)
        if (distance < best) {
          next = best
          best = distance
          forwardIndices[i] = j
        } else if (distance < next) {
          next = distance
        }
        if (distance < reverseDistances[j]) {
          reverseDistances[j] = distance
          reverseIndices[j] = i
        }
      }
      forwardDistances[i] = best
      runnerDistances[i] = next
    }
    val pairs = reference.indices.mapNotNull { i ->
      val j = forwardIndices[i]
      if (reverseIndices[j] == i && forwardDistances[i] < MATCH_RATIO * MATCH_RATIO * runnerDistances[i]) {
        Correspondence(reference[i], candidate[j], forwardDistances[i])
      } else null
    }.sortedBy { it.distance }
    val distinct = ArrayList<Correspondence>(pairs.size)
    for (pair in pairs) {
      if (distinct.none {
        hypot(it.reference.x - pair.reference.x, it.reference.y - pair.reference.y) < 8 ||
          hypot(it.candidate.x - pair.candidate.x, it.candidate.y - pair.candidate.y) < 3
      }) distinct.add(pair)
    }
    return distinct
  }

  private fun bestSimilarity(pairs: List<Correspondence>, reference: FeatureSet, candidateWidth: Int): Fit? {
    var best: Fit? = null
    val tolerance = (0.023 * candidateWidth).coerceIn(2.5, 8.0)
    val toleranceSquared = tolerance * tolerance
    for (i in pairs.indices) for (j in i + 1 until pairs.size) {
      val anchor = pairs[i]
      val other = pairs[j]
      val ax = other.reference.x - anchor.reference.x
      val ay = other.reference.y - anchor.reference.y
      val norm = ax * ax + ay * ay
      if (norm < 18 * 18) continue
      val bx = other.candidate.x - anchor.candidate.x
      val by = other.candidate.y - anchor.candidate.y
      val real = (bx * ax + by * ay) / norm
      val imaginary = (by * ax - bx * ay) / norm
      if (hypot(real, imaginary) !in 0.08..2.3 || abs(atan2(imaginary, real)) > 65 * PI / 180) continue
      val inliers = ArrayList<Correspondence>()
      val errors = ArrayList<Double>()
      for (pair in pairs) {
        val x = pair.reference.x - anchor.reference.x
        val y = pair.reference.y - anchor.reference.y
        val dx = real * x - imaginary * y + anchor.candidate.x - pair.candidate.x
        val dy = imaginary * x + real * y + anchor.candidate.y - pair.candidate.y
        val squaredError = dx * dx + dy * dy
        if (squaredError <= toleranceSquared) {
          inliers.add(pair)
          errors.add(sqrt(squaredError))
        }
      }
      val current = best
      if (inliers.size < 2 || current != null && inliers.size < current.inliers.size) continue
      val spanX = (inliers.maxOf { it.reference.x } - inliers.minOf { it.reference.x }) / reference.width
      val spanY = (inliers.maxOf { it.reference.y } - inliers.minOf { it.reference.y }) / reference.height
      if (current == null || inliers.size > current.inliers.size ||
        spanX > current.spanX || spanX == current.spanX && spanY > current.spanY) {
        best = Fit(inliers, spanX, spanY, median(errors))
      }
    }
    return best
  }

  private fun median(values: List<Double>): Double {
    val sorted = values.sorted()
    return (sorted[(sorted.size - 1) / 2] + sorted[sorted.size / 2]) / 2
  }
}
