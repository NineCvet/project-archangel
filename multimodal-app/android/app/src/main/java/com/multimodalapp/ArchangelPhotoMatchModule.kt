package com.multimodalapp

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Rect
import android.graphics.RectF
import android.net.Uri
import android.os.SystemClock
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.WritableMap
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.components.containers.Embedding
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.imageembedder.ImageEmbedder
import com.google.mediapipe.tasks.vision.objectdetector.ObjectDetector
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import org.json.JSONObject
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** D1 compares saved object photos against bounded crops of one captured scene on device. */
class ArchangelPhotoMatchModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private companion object {
    const val MAX_REFERENCES = 3
    const val MAX_DECODED_EDGE = 1536
    const val MAX_CANDIDATES = 34
    const val MIN_TILED_EDGE = 480
    const val TILE_FRACTION = 0.66f
    const val MAX_PROPOSALS_PER_TILE = 2
    const val MATCH_THRESHOLD = 0.82
    const val MARK_CANDIDATE_THRESHOLD = 0.65
    const val MAX_MARK_CROP_EDGE = 1024
    const val MAX_LOGO_SOURCE_EDGE = 2048
    const val MIN_LOGO_PHOTO_SIMILARITY = 0.42
  }

  private val executor = Executors.newSingleThreadExecutor()
  private val markReader = ArchangelVisibleMarkReader()
  private val tracker = ArchangelPhotoTracker()
  private var trackingSession: String? = null
  private var embedder: ImageEmbedder? = null
  private var detector: ObjectDetector? = null

  override fun getName(): String = "ArchangelPhotoMatch"

  @ReactMethod
  fun matchImage(referenceUri: String, sceneUri: String, targetName: String, promise: Promise) {
    match(listOf(referenceUri), sceneUri, targetName, "", false, promise)
  }

  @ReactMethod
  fun matchImages(
    referenceUris: ReadableArray,
    sceneUri: String,
    targetName: String,
    diagnosticRegionJson: String,
    logCandidates: Boolean,
    promise: Promise,
  ) = matchImageList(referenceUris, sceneUri, targetName, diagnosticRegionJson, logCandidates, "", promise)

  @ReactMethod
  fun matchImagesWithMark(
    referenceUris: ReadableArray,
    sceneUri: String,
    targetName: String,
    diagnosticRegionJson: String,
    logCandidates: Boolean,
    referenceMarkJson: String,
    promise: Promise,
  ) = matchImageList(referenceUris, sceneUri, targetName, diagnosticRegionJson, logCandidates, referenceMarkJson, promise)

  private fun matchImageList(
    referenceUris: ReadableArray,
    sceneUri: String,
    targetName: String,
    diagnosticRegionJson: String,
    logCandidates: Boolean,
    referenceMarkJson: String,
    promise: Promise,
  ) {
    val references = try {
      require(referenceUris.size() in 1..MAX_REFERENCES) { "Provide one to $MAX_REFERENCES saved item photos." }
      List(referenceUris.size()) { index ->
        referenceUris.getString(index)?.takeIf { it.isNotBlank() }
          ?: throw IllegalArgumentException("Every saved item photo needs a URI.")
      }
    } catch (error: Exception) {
      promise.reject("ERR_PHOTO_MATCH", error.message ?: "Invalid saved item photos.", error)
      return
    }
    match(references, sceneUri, targetName, diagnosticRegionJson, logCandidates, promise, referenceMarkJson)
  }

  private fun match(
    references: List<String>,
    sceneUri: String,
    targetName: String,
    diagnosticRegionJson: String,
    logCandidates: Boolean,
    promise: Promise,
    referenceMarkJson: String = "",
  ) {
    val request = Runnable {
      var scene: Bitmap? = null
      try {
        val started = SystemClock.elapsedRealtime()
        val diagnosticRegion = readDiagnosticRegion(diagnosticRegionJson)
        val referenceMark = readNormalizedRegion(referenceMarkJson)
        val sceneBitmap = decode(sceneUri) ?: throw IllegalArgumentException("The camera image could not be opened.")
        scene = sceneBitmap
        val imageEmbedder = embedder ?: createEmbedder().also { embedder = it }
        val objectDetector = detector ?: createDetector().also { detector = it }
        val labels = labelsForTarget(targetName)
        val referencePhotos = references.map { uri ->
          loadReference(uri, objectDetector, imageEmbedder, labels)
        }
        val candidates = buildCandidates(sceneBitmap, objectDetector, labels).map { candidate ->
          scoreCrop(sceneBitmap, candidate, imageEmbedder, referencePhotos)
        }
        val winner = candidates.maxBy { it.score }
        val secondScore = candidates.filter { it !== winner }.maxOfOrNull { it.score } ?: -1.0
        val referenceBox = referencePhotos[winner.referenceIndex].box
        val possibleMatch = winner.score >= MATCH_THRESHOLD
        val matchMs = (SystemClock.elapsedRealtime() - started).toDouble()
        val markStarted = SystemClock.elapsedRealtime()
        val photographedMark = referenceMark?.let {
          comparePhotographedMark(it, references.first(), sceneUri, winner, candidates, possibleMatch)
        }
        val markMs = (SystemClock.elapsedRealtime() - markStarted).toDouble()
        val trackingRegion = when {
          possibleMatch -> winner.proposal.objectBox
          photographedMark?.advisory == true -> photographedMark.proposal.objectBox
          else -> null
        }
        // The labeled crop diagnoses scoring independently of the candidate search.
        val oracleScore = diagnosticRegion?.let {
          scoreCrop(sceneBitmap, Proposal(it, "diagnostic"), imageEmbedder, referencePhotos).score
        }
        // Keep the OCR experiment in replay until it demonstrates a gain on photographed marks.
        val identityEvidence = if (logCandidates) readIdentityEvidence(
          targetName, references[winner.referenceIndex], referencePhotos[winner.referenceIndex],
          sceneUri, winner, diagnosticRegion,
        ) else null

        promise.resolve(Arguments.createMap().apply {
          putDouble("score", winner.score)
          putDouble("secondScore", secondScore)
          putBoolean("possibleMatch", possibleMatch)
          putBoolean("visibleMarkMatch", !possibleMatch && identityEvidence?.visibleMarkMatch == true)
          if (identityEvidence != null) putMap("identityEvidence", identityEvidence.toMap())
          if (photographedMark != null) putMap("photographedMark", photographedMark.toMap(markMs))
          trackingRegion?.let { region -> putMap("trackingRegion", Arguments.createMap().apply { putBox(region) }) }
          putBox(winner.proposal.box)
          putDouble("referenceX", referenceBox.x.toDouble())
          putDouble("referenceY", referenceBox.y.toDouble())
          putDouble("referenceWidth", referenceBox.width.toDouble())
          putDouble("referenceHeight", referenceBox.height.toDouble())
          putInt("referenceIndex", winner.referenceIndex)
          putInt("candidateCount", candidates.size)
          putDouble("inferenceMs", matchMs + markMs + (identityEvidence?.inferenceMs ?: 0.0))
          putString("model", "MobileNet V3 Small image embedder + EfficientDet proposals")
          if (oracleScore != null) putDouble("oracleScore", oracleScore)
          if (logCandidates) {
            putArray("candidates", Arguments.createArray().apply {
              candidates.forEach { candidate ->
                pushMap(Arguments.createMap().apply {
                  putBox(candidate.proposal.box)
                  putDouble("score", candidate.score)
                  putString("source", candidate.proposal.source)
                })
              }
            })
          }
        })
      } catch (error: Exception) {
        promise.reject("ERR_PHOTO_MATCH", error.message ?: "Photo comparison failed.", error)
      } finally {
        scene?.recycle()
      }
    }
    submit(request, promise)
  }

  private fun submit(request: Runnable, promise: Promise) {
    try {
      synchronized(this) { executor.execute(request) }
    } catch (error: RejectedExecutionException) {
      promise.reject("ERR_PHOTO_MATCH", "The photo matcher is closed.", error)
    }
  }

  @ReactMethod
  fun startPhotoTracking(uri: String, regionJson: String, atMs: Double, sessionId: String, promise: Promise) {
    submit(Runnable {
      try {
        tracker.reset()
        trackingSession = null
        val box = readDiagnosticRegion(regionJson) ?: throw IllegalArgumentException("Select a valid starting region.")
        require(atMs.isFinite() && atMs >= 0 && sessionId.isNotBlank())
        val bitmap = decode(uri) ?: throw IllegalArgumentException("Could not open the starting image.")
        val started = try {
          tracker.start(bitmap, ArchangelPhotoTracker.Region(box.x.toDouble(), box.y.toDouble(), box.width.toDouble(), box.height.toDouble()), atMs.toLong())
        } finally { bitmap.recycle() }
        if (started) trackingSession = sessionId
        promise.resolve(started)
      } catch (error: Exception) {
        promise.reject("ERR_PHOTO_TRACK", error.message ?: "Could not start tracking.", error)
      }
    }, promise)
  }

  @ReactMethod
  fun updatePhotoTracking(uri: String, atMs: Double, sessionId: String, promise: Promise) {
    submit(Runnable {
      try {
        if (trackingSession != sessionId) {
          promise.resolve(null)
          return@Runnable
        }
        require(atMs.isFinite() && atMs >= 0)
        val bitmap = decode(uri) ?: throw IllegalArgumentException("Could not open the next image.")
        val observation = try { tracker.update(bitmap, atMs.toLong()) } finally { bitmap.recycle() }
        if (observation == null) trackingSession = null
        promise.resolve(observation?.let { sighting -> Arguments.createMap().apply {
          val box = sighting.region
          putDouble("x", box.x)
          putDouble("y", box.y)
          putDouble("width", box.width)
          putDouble("height", box.height)
          putDouble("confidence", sighting.confidence)
          putDouble("seedSimilarity", sighting.seedSimilarity)
          putDouble("ambiguityMargin", sighting.ambiguityMargin)
          putDouble("elapsedMs", sighting.elapsedMs.toDouble())
        } })
      } catch (error: Exception) {
        tracker.reset()
        trackingSession = null
        promise.reject("ERR_PHOTO_TRACK", error.message ?: "Could not track the next image.", error)
      }
    }, promise)
  }

  @ReactMethod
  fun stopPhotoTracking(sessionId: String, promise: Promise) {
    submit(Runnable {
      if (trackingSession == sessionId) {
        tracker.reset()
        trackingSession = null
      }
      promise.resolve(null)
    }, promise)
  }

  private data class ReferencePhoto(val box: Box, val objectBox: Box?, val embedding: Embedding)
  private data class Proposal(val box: Box, val source: String, val objectBox: Box? = null)
  private data class ScoredProposal(
    val proposal: Proposal,
    val score: Double,
    val referenceIndex: Int,
    val firstReferenceScore: Double,
  ) {
    val markSimilarity get() = firstReferenceScore.takeIf {
      it.isFinite() && proposal.objectBox != null && (proposal.source == "detector" || proposal.source == "tile-detector")
    }
  }

  private data class PhotographedMark(
    val geometry: ArchangelLogoMatcher.Evidence?,
    val photoSimilarity: Double?,
    val proposal: Proposal,
    val crop: String = "enclosing",
    val fallbackAttempted: Boolean = false,
    val evidenceRegion: Box? = null,
    val rawObjectAttempted: Boolean = false,
  ) {
    val advisory get() = geometry?.accepted == true && photoSimilarity != null && photoSimilarity >= MIN_LOGO_PHOTO_SIMILARITY
  }

  private fun PhotographedMark.toMap(ms: Double) = Arguments.createMap().apply {
    putBoolean("advisory", advisory)
    putString("status", if (geometry == null) "unavailable" else "checked")
    putBoolean("fallbackAttempted", fallbackAttempted)
    putBoolean("rawObjectAttempted", rawObjectAttempted)
    putString("candidateSource", proposal.source)
    putMap("candidateRegion", Arguments.createMap().apply { putBox(proposal.box) })
    evidenceRegion?.let { region -> putMap("evidenceRegion", Arguments.createMap().apply { putBox(region) }) }
    if (geometry != null) putString("crop", crop)
    putDouble("inferenceMs", ms)
    photoSimilarity?.let { putDouble("photoSimilarity", it) }
    geometry?.let { result ->
      putBoolean("accepted", result.accepted)
      putInt("referenceKeypoints", result.referenceKeypoints)
      putInt("candidateKeypoints", result.candidateKeypoints)
      putInt("distinctMutualMatches", result.distinctMutualMatches)
      putInt("similarityInliers", result.similarityInliers)
      putDouble("referenceSpanX", result.referenceSpanX)
      putDouble("referenceSpanY", result.referenceSpanY)
      result.medianReprojectionErrorPx?.let { putDouble("medianReprojectionErrorPx", it) }
      result.matchCenterX?.let { putDouble("matchCenterX", it) }
      result.matchCenterY?.let { putDouble("matchCenterY", it) }
    }
  }

  private fun comparePhotographedMark(
    mark: NormalizedRegion,
    referenceUri: String,
    sceneUri: String,
    winner: ScoredProposal,
    candidates: List<ScoredProposal>,
    possibleMatch: Boolean,
  ): PhotographedMark {
    return runCatching {
      val referenceCrop = decodePhotographedCrop(referenceUri, mark)
        ?: return@runCatching PhotographedMark(null, winner.markSimilarity, winner.proposal)
      val reference = try { ArchangelLogoMatcher.buildReference(referenceCrop) } finally { referenceCrop.recycle() }
      val primary = comparePhotographedCandidate(reference, sceneUri, winner)
      if (possibleMatch || primary.advisory) return@runCatching primary

      // The enrolled mark belongs to the first photo, so rank the single fallback against that photo.
      val fallback = candidates.asSequence()
        .filter { it !== winner && (it.markSimilarity ?: -1.0) >= MIN_LOGO_PHOTO_SIMILARITY }
        .maxByOrNull { it.firstReferenceScore }
      val grid = winner.proposal.box
      if (winner.proposal.source == "grid" && primary.geometry?.accepted == true &&
        fallback?.proposal?.objectBox?.contains(grid) == true) {
        // Every point used by the accepted grid fit lies inside the raw detector region.
        return@runCatching primary.copy(photoSimilarity = fallback.markSimilarity, proposal = fallback.proposal,
          crop = "contained-grid", fallbackAttempted = true, evidenceRegion = grid)
      }
      val checked = if (fallback == null) primary else {
        val alternative = comparePhotographedCandidate(reference, sceneUri, fallback)
        (if (alternative.advisory) alternative else primary).copy(fallbackAttempted = true)
      }
      if (checked.advisory) return@runCatching checked

      // Retry the detector box when surrounding pixels may have dominated the match.
      val rawProposal = winner.takeIf { (it.markSimilarity ?: -1.0) >= MIN_LOGO_PHOTO_SIMILARITY }
        ?: fallback ?: return@runCatching checked
      val rawBox = rawProposal.proposal.objectBox ?: return@runCatching checked
      if (rawBox == rawProposal.proposal.box) return@runCatching checked
      val geometry = runCatching { matchPhotographedRegion(reference, sceneUri, rawBox) }.getOrNull()
      if (geometry?.accepted != true) return@runCatching checked.copy(rawObjectAttempted = true)
      PhotographedMark(geometry, rawProposal.markSimilarity, rawProposal.proposal, crop = "raw-object",
        fallbackAttempted = checked.fallbackAttempted, evidenceRegion = rawBox, rawObjectAttempted = true)
    }.getOrElse { PhotographedMark(null, winner.markSimilarity, winner.proposal) }
  }

  private fun comparePhotographedCandidate(
    reference: ArchangelLogoMatcher.Reference,
    sceneUri: String,
    proposal: ScoredProposal,
  ): PhotographedMark {
    val eligibleScore = proposal.markSimilarity
    val unavailable = PhotographedMark(null, eligibleScore, proposal.proposal)
    return runCatching {
      val box = proposal.proposal.box
      val primary = matchPhotographedRegion(reference, sceneUri, box) ?: return@runCatching unavailable
      val enclosing = unavailable.copy(geometry = primary)
      // Retry with different pixel rounding when the first crop nearly matches.
      if (primary.accepted || primary.similarityInliers < 5 || eligibleScore == null || eligibleScore < MIN_LOGO_PHOTO_SIMILARITY) {
        return@runCatching enclosing
      }
      val alternate = decodeMarkCrop(sceneUri, box, MAX_LOGO_SOURCE_EDGE) ?: return@runCatching enclosing
      val trimmed = try { ArchangelLogoMatcher.match(reference, alternate) } finally { alternate.recycle() }
      if (trimmed.accepted) enclosing.copy(geometry = trimmed, crop = "trimmed") else enclosing
    }.getOrElse { unavailable }
  }

  private fun matchPhotographedRegion(
    reference: ArchangelLogoMatcher.Reference,
    sceneUri: String,
    box: Box,
  ): ArchangelLogoMatcher.Evidence? {
    val region = NormalizedRegion(box.x.toDouble(), box.y.toDouble(), box.width.toDouble(), box.height.toDouble())
    val candidate = decodePhotographedCrop(sceneUri, region) ?: return null
    return try { ArchangelLogoMatcher.match(reference, candidate) } finally { candidate.recycle() }
  }

  private data class IdentityEvidence(
    val expectedMark: String,
    val referenceMarkPresent: Boolean?,
    val candidateMarkPresent: Boolean?,
    val oracleMarkPresent: Boolean?,
    val status: String,
    val inferenceMs: Double,
    val diagnosticMs: Double?,
  ) {
    val visibleMarkMatch get() = referenceMarkPresent == true && candidateMarkPresent == true

    fun toMap() = Arguments.createMap().apply {
      putString("expectedMark", expectedMark)
      referenceMarkPresent?.let { putBoolean("referenceMarkPresent", it) }
      candidateMarkPresent?.let { putBoolean("candidateMarkPresent", it) }
      oracleMarkPresent?.let { putBoolean("oracleMarkPresent", it) }
      putString("status", status)
      putDouble("inferenceMs", inferenceMs)
      diagnosticMs?.let { putDouble("diagnosticMs", it) }
    }
  }

  private fun readIdentityEvidence(
    targetName: String,
    referenceUri: String,
    reference: ReferencePhoto,
    sceneUri: String,
    winner: ScoredProposal,
    diagnosticRegion: Box?,
  ): IdentityEvidence? {
    val expectedMark = ArchangelVisibleMarkReader.expectedMark(targetName) ?: return null
    val started = SystemClock.elapsedRealtime()
    val candidateBox = winner.proposal.objectBox?.takeIf { winner.score >= MARK_CANDIDATE_THRESHOLD }
    val referenceBox = reference.objectBox
    val regularEvidence = if (candidateBox != null && referenceBox != null) {
      markReader.read(expectedMark) { decodeMarkCrop(referenceUri, referenceBox) } to
        markReader.read(expectedMark) { decodeMarkCrop(sceneUri, candidateBox) }
    } else null
    val referenceMark = regularEvidence?.first
    val candidateMark = regularEvidence?.second
    val finishedRegular = SystemClock.elapsedRealtime()
    val oracleMark = diagnosticRegion?.let { region ->
      markReader.read(expectedMark) { decodeMarkCrop(sceneUri, region) }
    }
    val requested = (if (regularEvidence != null) 2 else 0) + (if (diagnosticRegion != null) 1 else 0)
    val completed = listOfNotNull(referenceMark, candidateMark, oracleMark).size
    val status = when {
      requested == 0 -> "ineligible"
      completed == 0 -> "unavailable"
      completed < requested -> "partial"
      else -> "checked"
    }
    return IdentityEvidence(expectedMark, referenceMark, candidateMark, oracleMark, status,
      (finishedRegular - started).toDouble(), diagnosticRegion?.let { (SystemClock.elapsedRealtime() - finishedRegular).toDouble() })
  }

  private fun loadReference(
    uri: String,
    objectDetector: ObjectDetector,
    imageEmbedder: ImageEmbedder,
    labels: Set<String>,
  ): ReferencePhoto {
    val bitmap = decode(uri) ?: throw IllegalArgumentException("A saved item photo could not be opened.")
    try {
      val detection = detectionBoxes(bitmap, objectDetector, labels).map { it.box to it.box.expanded(0.15f) }
        .maxByOrNull { (_, box) -> box.width * box.height }
      val box = detection?.second ?: Box(0.12f, 0.12f, 0.76f, 0.76f)
      return ReferencePhoto(box, detection?.first, embedCrop(bitmap, box, imageEmbedder))
    } finally {
      bitmap.recycle()
    }
  }

  private fun scoreCrop(
    bitmap: Bitmap,
    proposal: Proposal,
    imageEmbedder: ImageEmbedder,
    references: List<ReferencePhoto>,
  ): ScoredProposal {
    val embedding = embedCrop(bitmap, proposal.box, imageEmbedder)
    var firstReferenceScore = -Double.MAX_VALUE
    var bestScore = -Double.MAX_VALUE
    var bestReferenceIndex = 0
    references.forEachIndexed { index, reference ->
      val score = ImageEmbedder.cosineSimilarity(reference.embedding, embedding)
      check(score.isFinite()) { "The photo matcher returned an invalid similarity score." }
      if (index == 0) firstReferenceScore = score
      if (score > bestScore) {
        bestScore = score
        bestReferenceIndex = index
      }
    }
    return ScoredProposal(proposal, bestScore, bestReferenceIndex, firstReferenceScore)
  }

  private fun embedCrop(bitmap: Bitmap, box: Box, imageEmbedder: ImageEmbedder): Embedding {
    val patch = pixelCrop(bitmap, box).createBitmap(bitmap)
    return try {
      imageEmbedder.embed(BitmapImageBuilder(patch).build()).embeddingResult().embeddings().first()
    } finally { if (patch !== bitmap) patch.recycle() }
  }

  private fun WritableMap.putBox(box: Box) {
    putDouble("x", box.x.toDouble())
    putDouble("y", box.y.toDouble())
    putDouble("width", box.width.toDouble())
    putDouble("height", box.height.toDouble())
  }

  private data class NormalizedRegion(val x: Double, val y: Double, val width: Double, val height: Double)

  private fun readDiagnosticRegion(json: String): Box? = readNormalizedRegion(json)?.let {
    Box(it.x.toFloat(), it.y.toFloat(), it.width.toFloat(), it.height.toFloat())
  }

  private fun readNormalizedRegion(json: String): NormalizedRegion? {
    if (json.isBlank()) return null
    val objectBounds = JSONObject(json)
    val x = objectBounds.getDouble("x")
    val y = objectBounds.getDouble("y")
    val width = objectBounds.getDouble("width")
    val height = objectBounds.getDouble("height")
    require(x in 0.0..<1.0 && y in 0.0..<1.0 && width > 0 && height > 0 &&
      x + width <= 1.000001 && y + height <= 1.000001) {
      "The photo region must lie inside the image and have positive width and height."
    }
    return NormalizedRegion(x, y, min(width, 1 - x), min(height, 1 - y))
  }

  private fun createEmbedder(): ImageEmbedder {
    val options = ImageEmbedder.ImageEmbedderOptions.builder()
      .setBaseOptions(BaseOptions.builder().setModelAssetPath("mobilenet_v3_small.tflite").build())
      .setRunningMode(RunningMode.IMAGE)
      .build()
    return ImageEmbedder.createFromOptions(context, options)
  }

  private fun createDetector(): ObjectDetector {
    val options = ObjectDetector.ObjectDetectorOptions.builder()
      .setBaseOptions(BaseOptions.builder().setModelAssetPath("efficientdet_lite0.tflite").build())
      .setRunningMode(RunningMode.IMAGE)
      .setScoreThreshold(0.20f)
      .setMaxResults(12)
      .build()
    return ObjectDetector.createFromOptions(context, options)
  }

  private fun decode(rawUri: String): Bitmap? {
    val uri = Uri.parse(rawUri)
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sample = 1
    while (bounds.outWidth / sample > MAX_DECODED_EDGE || bounds.outHeight / sample > MAX_DECODED_EDGE) sample *= 2
    return context.contentResolver.openInputStream(uri)?.use {
      BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply {
        inSampleSize = sample
        inPreferredConfig = Bitmap.Config.ARGB_8888
      })
    }
  }

  private fun decodeMarkCrop(rawUri: String, box: Box, maximumEdge: Int = MAX_MARK_CROP_EDGE): Bitmap? =
    decodeRegion(rawUri, maximumEdge) { width, height ->
    val crop = pixelCrop(width, height, box)
    Rect(crop.left, crop.top, crop.left + crop.width, crop.top + crop.height)
  }

  private fun decodePhotographedCrop(rawUri: String, box: NormalizedRegion): Bitmap? =
    decodeRegion(rawUri, MAX_LOGO_SOURCE_EDGE) { width, height ->
      // Enclose the whole normalized region, including the right and bottom edge pixels.
      val left = floor(box.x * width).toInt().coerceIn(0, width - 1)
      val top = floor(box.y * height).toInt().coerceIn(0, height - 1)
      val right = ceil((box.x + box.width) * width).toInt().coerceIn(left + 1, width)
      val bottom = ceil((box.y + box.height) * height).toInt().coerceIn(top + 1, height)
      Rect(left, top, right, bottom)
    }

  private fun decodeRegion(rawUri: String, maximumEdge: Int, pixelBounds: (Int, Int) -> Rect): Bitmap? {
    return context.contentResolver.openInputStream(Uri.parse(rawUri))?.use { input ->
      // The overload with isShareable supports devices below API 31.
      @Suppress("DEPRECATION")
      val decoder = BitmapRegionDecoder.newInstance(input, false) ?: return@use null
      try {
        val region = pixelBounds(decoder.width, decoder.height)
        val longestEdge = max(region.width(), region.height())
        var sample = 1
        while ((longestEdge - 1) / sample >= maximumEdge) sample *= 2
        decoder.decodeRegion(region, BitmapFactory.Options().apply {
          inSampleSize = sample
          inPreferredConfig = Bitmap.Config.ARGB_8888
        })
      } finally { decoder.recycle() }
    }
  }

  private data class Box(val x: Float, val y: Float, val width: Float, val height: Float) {
    fun contains(other: Box): Boolean = other.x >= x && other.y >= y &&
      other.x.toDouble() + other.width <= x.toDouble() + width &&
      other.y.toDouble() + other.height <= y.toDouble() + height

    fun expanded(padding: Float): Box {
      val left = max(0f, x - width * padding)
      val top = max(0f, y - height * padding)
      val right = min(1f, x + width * (1 + padding))
      val bottom = min(1f, y + height * (1 + padding))
      return Box(left, top, right - left, bottom - top)
    }

    fun within(frame: Box) = Box(frame.x + x * frame.width, frame.y + y * frame.height,
      width * frame.width, height * frame.height)

    fun intersectionOverUnion(other: Box): Float {
      val overlapWidth = max(0f, min(x + width, other.x + other.width) - max(x, other.x))
      val overlapHeight = max(0f, min(y + height, other.y + other.height) - max(y, other.y))
      val overlap = overlapWidth * overlapHeight
      return overlap / (width * height + other.width * other.height - overlap)
    }
  }

  private fun labelsForTarget(targetName: String): Set<String> {
    val lower = targetName.lowercase()
    val names = lower.split(Regex("[^a-z]+")).filter { it.length > 2 }.toMutableSet()
    if (Regex("cup|tumbler|mug|stanley").containsMatchIn(lower)) names.addAll(listOf("cup", "bottle"))
    if (Regex("phone|mobile").containsMatchIn(lower)) names.add("cell phone")
    if (Regex("bag|purse|handbag").containsMatchIn(lower)) names.addAll(listOf("handbag", "backpack"))
    return names
  }

  private data class DetectionBox(val box: Box, val confidence: Float)

  private fun detectionBoxes(bitmap: Bitmap, objectDetector: ObjectDetector, labels: Set<String>): List<DetectionBox> {
    return objectDetector.detect(BitmapImageBuilder(bitmap).build()).detections().mapNotNull { detection ->
      val category = detection.categories().firstOrNull() ?: return@mapNotNull null
      val label = category.categoryName().lowercase()
      if (labels.none { label.contains(it) || it.contains(label) }) return@mapNotNull null
      val rect: RectF = detection.boundingBox()
      val left = (rect.left / bitmap.width).coerceIn(0f, 1f)
      val top = (rect.top / bitmap.height).coerceIn(0f, 1f)
      val right = (rect.right / bitmap.width).coerceIn(0f, 1f)
      val bottom = (rect.bottom / bitmap.height).coerceIn(0f, 1f)
      if (!(right > left && bottom > top)) return@mapNotNull null
      DetectionBox(Box(left, top, right - left, bottom - top), category.score())
    }
  }

  private fun buildCandidates(bitmap: Bitmap, objectDetector: ObjectDetector, labels: Set<String>): List<Proposal> {
    val proposals = ArrayList<Proposal>(MAX_CANDIDATES)
    val seen = HashSet<PixelCrop>()
    fun add(box: Box, source: String, objectBox: Box? = null): Boolean {
      if (proposals.size >= MAX_CANDIDATES) return false
      if (source == "tile-detector" && proposals.any { box.intersectionOverUnion(it.box) >= 0.90f }) return false
      if (!seen.add(pixelCrop(bitmap, box))) return false
      proposals.add(Proposal(box, source, objectBox))
      return true
    }

    detectionBoxes(bitmap, objectDetector, labels).forEach { add(it.box.expanded(0.15f), "detector", it.box) }
    add(Box(0f, 0f, 1f, 1f), "full-frame")
    if (min(bitmap.width, bitmap.height) >= MIN_TILED_EDGE) {
      // Re-detect in four overlapping regions to retain detail on small visible objects.
      val tileStarts = listOf(0f, 1f - TILE_FRACTION)
      for (y in tileStarts) for (x in tileStarts) {
        val tile = pixelCrop(bitmap, Box(x, y, TILE_FRACTION, TILE_FRACTION))
        val patch = tile.createBitmap(bitmap)
        try {
          val frame = tile.normalized(bitmap)
          var added = 0
          for (detection in detectionBoxes(patch, objectDetector, labels).sortedByDescending { it.confidence }) {
            val box = detection.box.within(frame)
            if (add(box.expanded(0.15f), "tile-detector", box)) added++
            if (added >= MAX_PROPOSALS_PER_TILE) break
          }
        } finally { if (patch !== bitmap) patch.recycle() }
      }
    }

    for (size in listOf(0.32f, 0.55f)) {
      val steps = if (size < 0.4f) 3 else 2
      for (row in 0 until steps) for (column in 0 until steps) {
        val x = column * (1f - size) / max(1, steps - 1)
        val y = row * (1f - size) / max(1, steps - 1)
        add(Box(x, y, size, size), "grid")
      }
    }
    return proposals
  }

  private data class PixelCrop(val left: Int, val top: Int, val width: Int, val height: Int) {
    fun createBitmap(bitmap: Bitmap): Bitmap = Bitmap.createBitmap(bitmap, left, top, width, height)
    fun normalized(bitmap: Bitmap) = Box(left.toFloat() / bitmap.width, top.toFloat() / bitmap.height,
      width.toFloat() / bitmap.width, height.toFloat() / bitmap.height)
  }

  private fun pixelCrop(bitmap: Bitmap, box: Box) = pixelCrop(bitmap.width, bitmap.height, box)

  private fun pixelCrop(bitmapWidth: Int, bitmapHeight: Int, box: Box): PixelCrop {
    val left = (box.x * bitmapWidth).toInt().coerceIn(0, bitmapWidth - 1)
    val top = (box.y * bitmapHeight).toInt().coerceIn(0, bitmapHeight - 1)
    val width = (box.width * bitmapWidth).toInt().coerceIn(1, bitmapWidth - left)
    val height = (box.height * bitmapHeight).toInt().coerceIn(1, bitmapHeight - top)
    return PixelCrop(left, top, width, height)
  }

  @Synchronized
  override fun invalidate() {
    if (!executor.isShutdown) {
      executor.execute {
        tracker.reset()
        markReader.close()
        embedder?.close()
        detector?.close()
        embedder = null
        detector = null
      }
      executor.shutdown()
    }
    super.invalidate()
  }
}
