package com.multimodalapp

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.media.Image
import android.net.Uri
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.GLSurfaceView
import android.os.Bundle
import android.view.Gravity
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.ar.core.ArCoreApk
import com.google.ar.core.Camera
import com.google.ar.core.Config
import com.google.ar.core.Coordinates2d
import com.google.ar.core.Frame
import com.google.ar.core.Plane
import com.google.ar.core.Session
import com.google.ar.core.TrackingState
import com.google.ar.core.exceptions.CameraNotAvailableException
import com.google.ar.core.exceptions.UnavailableException
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.opengles.GL10
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.sqrt

class ArchangelRoomScanActivity : Activity() {
  private lateinit var surfaceView: GLSurfaceView
  private lateinit var statusText: TextView
  private lateinit var saveButton: Button
  private var session: Session? = null
  private var installRequested = false
  private val scanState = ScanState()
  private val renderer = RoomScanRenderer(
    getSession = { session },
    getDisplayRotation = { windowManager.defaultDisplay.rotation },
    scanState = scanState,
    setStatus = { message, ready -> runOnUiThread {
      statusText.text = message
      saveButton.isEnabled = ready
    } }
  )

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    surfaceView = GLSurfaceView(this).apply {
      preserveEGLContextOnPause = true
      setEGLContextClientVersion(2)
      setRenderer(renderer)
      renderMode = GLSurfaceView.RENDERMODE_CONTINUOUSLY
    }

    statusText = TextView(this).apply {
      text = "Step 1 of 3: Point at the floor and move slowly side to side."
      setTextColor(0xFFFFFFFF.toInt())
      setBackgroundColor(0x99000000.toInt())
      textSize = 16f
      setPadding(18, 14, 18, 14)
    }

    saveButton = Button(this).apply {
      text = "Save room map"
      isEnabled = false
      setOnClickListener { finishWithScan() }
    }
    val cancelButton = Button(this).apply {
      text = "Cancel"
      setOnClickListener { finishCancelled() }
    }
    val buttonRow = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
      setPadding(16, 10, 16, 20)
      addView(cancelButton, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
      addView(saveButton, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
    }

    val root = FrameLayout(this).apply {
      addView(surfaceView, FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
      addView(
        statusText,
        FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT).apply {
          gravity = Gravity.TOP
        }
      )
      addView(
        buttonRow,
        FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT).apply {
          gravity = Gravity.BOTTOM
        }
      )
    }

    ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      statusText.setPadding(18, 14 + bars.top, 18, 14)
      buttonRow.setPadding(16, 10, 16, 20 + bars.bottom)
      insets
    }

    setContentView(root)
  }

  override fun onResume() {
    super.onResume()
    if (session == null && !createSession()) return

    try {
      session?.resume()
    } catch (error: CameraNotAvailableException) {
      finishWithError("ERR_CAMERA_UNAVAILABLE", "ARCore could not access the camera.")
      return
    }
    surfaceView.onResume()
  }

  override fun onPause() {
    super.onPause()
    surfaceView.onPause()
    session?.pause()
  }

  override fun onDestroy() {
    session?.close()
    session = null
    super.onDestroy()
  }

  private fun createSession(): Boolean {
    if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
      finishWithError("ERR_CAMERA_PERMISSION", "Camera permission is required for AR room scan.")
      return false
    }

    try {
      when (ArCoreApk.getInstance().requestInstall(this, !installRequested)) {
        ArCoreApk.InstallStatus.INSTALL_REQUESTED -> {
          installRequested = true
          return false
        }
        ArCoreApk.InstallStatus.INSTALLED -> Unit
      }

      val nextSession = Session(this)
      val config = Config(nextSession).apply {
        planeFindingMode = Config.PlaneFindingMode.HORIZONTAL_AND_VERTICAL
        updateMode = Config.UpdateMode.LATEST_CAMERA_IMAGE
        when {
          nextSession.isDepthModeSupported(Config.DepthMode.RAW_DEPTH_ONLY) -> {
            depthMode = Config.DepthMode.RAW_DEPTH_ONLY
            scanState.depthMode = "raw"
          }
          nextSession.isDepthModeSupported(Config.DepthMode.AUTOMATIC) -> {
            depthMode = Config.DepthMode.AUTOMATIC
            scanState.depthMode = "automatic"
          }
        }
      }
      nextSession.configure(config)
      session = nextSession
      return true
    } catch (error: UnavailableException) {
      finishWithError("ERR_ARCORE_UNAVAILABLE", error.message ?: "ARCore is unavailable on this device.")
      return false
    } catch (error: Exception) {
      finishWithError("ERR_AR_SESSION", error.message ?: "Unable to start AR room scan.")
      return false
    }
  }

  private fun finishWithScan() {
    if (!scanState.hasUsefulScan()) return
    val roomId = intent.getStringExtra(EXTRA_ROOM_ID) ?: "unknown"
    val layout = scanState.toLayoutJson(roomId)
    val previewUri = try { scanState.writePreview(File(cacheDir, "room-map-${System.currentTimeMillis()}.png")) }
      catch (_: Exception) { null }
    setResult(
      RESULT_OK,
      Intent().apply {
        putExtra(EXTRA_LAYOUT_JSON, layout.toString())
        putExtra(EXTRA_PREVIEW_URI, previewUri)
      }
    )
    finish()
  }

  private fun finishCancelled() {
    setResult(
      RESULT_CANCELED,
      Intent().apply {
        putExtra(EXTRA_ERROR_CODE, "ERR_AR_SCAN_CANCELLED")
        putExtra(EXTRA_ERROR_MESSAGE, "Room scan was cancelled.")
      }
    )
    finish()
  }

  private fun finishWithError(code: String, message: String) {
    setResult(
      RESULT_CANCELED,
      Intent().apply {
        putExtra(EXTRA_ERROR_CODE, code)
        putExtra(EXTRA_ERROR_MESSAGE, message)
      }
    )
    finish()
  }

  companion object {
    const val EXTRA_ROOM_ID = "roomId"
    const val EXTRA_LAYOUT_JSON = "layoutJson"
    const val EXTRA_PREVIEW_URI = "previewUri"
    const val EXTRA_ERROR_CODE = "errorCode"
    const val EXTRA_ERROR_MESSAGE = "errorMessage"
  }
}

private class RoomScanRenderer(
  private val getSession: () -> Session?,
  private val getDisplayRotation: () -> Int,
  private val scanState: ScanState,
  private val setStatus: (String, Boolean) -> Unit
) : GLSurfaceView.Renderer {
  private var lastStatusAt = 0L
  private var textureId = -1
  private var program = 0
  private var positionHandle = 0
  private var texCoordHandle = 0
  private var textureHandle = 0
  private var viewportWidth = 0
  private var viewportHeight = 0
  private var geometrySession: Session? = null
  private var geometryRotation = -1
  private val quadCoords = floatBuffer(
    -1f, -1f,
    1f, -1f,
    -1f, 1f,
    1f, 1f
  )
  private val transformedTexCoords = FloatArray(8)
  private val texCoordBuffer = floatBuffer(
    0f, 1f,
    1f, 1f,
    0f, 0f,
    1f, 0f
  )

  override fun onSurfaceCreated(gl: GL10?, config: EGLConfig?) {
    textureId = createExternalTexture()
    program = createProgram(VERTEX_SHADER, FRAGMENT_SHADER)
    positionHandle = GLES20.glGetAttribLocation(program, "a_Position")
    texCoordHandle = GLES20.glGetAttribLocation(program, "a_TexCoord")
    textureHandle = GLES20.glGetUniformLocation(program, "sTexture")
    GLES20.glClearColor(0f, 0f, 0f, 1f)
  }

  override fun onSurfaceChanged(gl: GL10?, width: Int, height: Int) {
    GLES20.glViewport(0, 0, width, height)
    viewportWidth = width
    viewportHeight = height
    geometrySession = null
  }

  override fun onDrawFrame(gl: GL10?) {
    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT or GLES20.GL_DEPTH_BUFFER_BIT)
    val session = getSession() ?: return
    val frameWorkStarted = System.nanoTime()

    try {
      val rotation = getDisplayRotation()
      if (viewportWidth > 0 && viewportHeight > 0 &&
        (geometrySession !== session || geometryRotation != rotation)) {
        session.setDisplayGeometry(rotation, viewportWidth, viewportHeight)
        geometrySession = session
        geometryRotation = rotation
      }
      session.setCameraTextureName(textureId)
      val frame = session.update()
      val camera = frame.camera
      drawCamera(frame)
      scanState.recordTracking(camera.trackingState, camera.trackingFailureReason.name)

      if (camera.trackingState == TrackingState.TRACKING) {
        scanState.addCameraPose(camera.pose.translation)
        scanState.replacePlanes(
          session.getAllTrackables(Plane::class.java)
            .filter { it.trackingState == TrackingState.TRACKING && it.subsumedBy == null }
        )
        if (scanState.depthMode == "raw") {
          scanState.addRawDepth(frame, camera)
        } else if (scanState.depthMode == "automatic") {
          scanState.addDepthSamples(frame.acquireDepthImage16BitsOrNull())
        }
      }
      scanState.recordFrameWork((System.nanoTime() - frameWorkStarted) / 1_000_000.0)

      val now = System.currentTimeMillis()
      if (now - lastStatusAt > 500) {
        lastStatusAt = now
        setStatus(scanState.statusMessage(), scanState.hasUsefulScan())
      }
    } catch (_: CameraNotAvailableException) {
      setStatus("Camera unavailable. Cancel and try again.", false)
    } catch (_: Exception) {
      setStatus("Tracking lost. Point at a well-lit surface and move slowly.", false)
    }
  }

  private fun drawCamera(frame: com.google.ar.core.Frame) {
    val input = floatArrayOf(
      -1f, -1f,
      1f, -1f,
      -1f, 1f,
      1f, 1f
    )
    frame.transformCoordinates2d(
      Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES,
      input,
      Coordinates2d.TEXTURE_NORMALIZED,
      transformedTexCoords
    )
    texCoordBuffer.clear()
    texCoordBuffer.put(transformedTexCoords)
    texCoordBuffer.position(0)

    GLES20.glDisable(GLES20.GL_DEPTH_TEST)
    GLES20.glUseProgram(program)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId)
    GLES20.glUniform1i(textureHandle, 0)

    quadCoords.position(0)
    GLES20.glVertexAttribPointer(positionHandle, 2, GLES20.GL_FLOAT, false, 0, quadCoords)
    GLES20.glEnableVertexAttribArray(positionHandle)

    texCoordBuffer.position(0)
    GLES20.glVertexAttribPointer(texCoordHandle, 2, GLES20.GL_FLOAT, false, 0, texCoordBuffer)
    GLES20.glEnableVertexAttribArray(texCoordHandle)

    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    GLES20.glDisableVertexAttribArray(positionHandle)
    GLES20.glDisableVertexAttribArray(texCoordHandle)
  }
}

private class ScanState {
  @Volatile
  var depthMode = "none"
  private val startedAt = System.currentTimeMillis()
  private val cameraPath = mutableListOf<FloatArray>()
  private val planes = mutableListOf<PlaneSnapshot>()
  private val depthSamples = mutableListOf<DepthSample>()
  private val worldPoints = mutableListOf<WorldPoint>()
  private val pointVoxels = mutableSetOf<VoxelKey>()
  private val coveredCells = mutableSetOf<Pair<Int, Int>>()
  private val trackingFailureCounts = mutableMapOf<String, Int>()
  private var trackingState = TrackingState.PAUSED
  private var trackingFailureReason = "NONE"
  private var trackingFrames = 0
  private var trackingLostFrames = 0
  private var trackingLossEvents = 0
  private var lastDepthTimestamp = -1L
  private var lastDepthCaptureAt = 0L
  private var depthKeyframes = 0
  private var reusedDepthFrames = 0
  private var sampledDepthPixels = 0
  private var validDepthPixels = 0
  private var confidentDepthPixels = 0
  private var depthDistanceTotalMeters = 0.0
  private var depthDistanceCount = 0
  private var frameWorkCount = 0
  private var frameWorkTotalMs = 0.0
  private var frameWorkMaxMs = 0.0
  private var depthWorkTotalMs = 0.0
  private var depthWorkMaxMs = 0.0

  @Synchronized
  fun recordFrameWork(milliseconds: Double) {
    frameWorkCount++
    frameWorkTotalMs += milliseconds
    frameWorkMaxMs = maxOf(frameWorkMaxMs, milliseconds)
  }

  @Synchronized
  fun recordTracking(state: TrackingState, reason: String) {
    if (state == TrackingState.TRACKING) {
      trackingFrames++
    } else {
      trackingLostFrames++
      if (trackingState == TrackingState.TRACKING) trackingLossEvents++
      if (reason != "NONE") trackingFailureCounts[reason] = (trackingFailureCounts[reason] ?: 0) + 1
    }
    trackingState = state
    trackingFailureReason = reason
  }

  @Synchronized
  fun addCameraPose(translation: FloatArray) {
    if (cameraPath.isNotEmpty()) {
      val last = cameraPath.last()
      val dx = translation[0] - last[0]
      val dy = translation[1] - last[1]
      val dz = translation[2] - last[2]
      if ((dx * dx + dy * dy + dz * dz) < 0.0025f) return
    }
    cameraPath.add(translation.copyOf())
    coveredCells.add(floor(translation[0] / 0.5f).toInt() to floor(translation[2] / 0.5f).toInt())
    if (cameraPath.size > 200) cameraPath.removeAt(0)
  }

  @Synchronized
  fun replacePlanes(trackables: List<Plane>) {
    planes.clear()
    planes.addAll(trackables.take(12).map { plane ->
      val center = plane.centerPose.translation
      val polygon = plane.polygon
      val boundary = mutableListOf<FloatArray>()
      while (polygon.hasRemaining() && boundary.size < 80) {
        val local = floatArrayOf(polygon.get(), 0f, polygon.get())
        val world = FloatArray(3)
        plane.centerPose.transformPoint(local, 0, world, 0)
        boundary.add(world)
      }
      PlaneSnapshot(
        type = plane.type.name,
        center = center.copyOf(),
        extentX = plane.extentX,
        extentZ = plane.extentZ,
        boundary = boundary
      )
    })
  }

  @Synchronized
  fun addDepthSamples(image: Image?) {
    if (image == null || depthSamples.size >= 180) return
    image.use { depthImage ->
      val points = arrayOf(
        0.5f to 0.5f,
        0.25f to 0.5f,
        0.75f to 0.5f,
        0.5f to 0.35f
      )
      points.forEach { point ->
        val x = (depthImage.width * point.first).roundToInt().coerceIn(0, depthImage.width - 1)
        val y = (depthImage.height * point.second).roundToInt().coerceIn(0, depthImage.height - 1)
        val millimeters = depthMillimeters(depthImage, x, y)
        if (millimeters > 0) {
          depthSamples.add(DepthSample(point.first, point.second, millimeters))
        }
      }
    }
  }

  // Raw Depth is sparse and often repeats an older image. Sample at most one new
  // image per second, then retain an even subset of confidence-filtered pixels.
  // This keeps the Intent payload and saved SQLite row comfortably bounded.
  @Synchronized
  fun addRawDepth(frame: Frame, camera: Camera) {
    if (depthKeyframes >= MAX_DEPTH_KEYFRAMES || worldPoints.size >= MAX_RETAINED_POINTS) return
    val now = System.currentTimeMillis()
    if (now - lastDepthCaptureAt < 1000L) return
    lastDepthCaptureAt = now
    val depthWorkStarted = System.nanoTime()
    val depthImage = try { frame.acquireRawDepthImage16Bits() } catch (_: Exception) { return }
    depthImage.use { depth ->
      if (depth.timestamp == lastDepthTimestamp) {
        reusedDepthFrames++
        return
      }
      val confidenceImage = try { frame.acquireRawDepthConfidenceImage() } catch (_: Exception) { return }
      confidenceImage.use { confidence ->
        if (confidence.width != depth.width || confidence.height != depth.height) return
        val intrinsics = camera.textureIntrinsics
        val dimensions = intrinsics.imageDimensions
        if (dimensions[0] == 0 || dimensions[1] == 0) return
        val focal = intrinsics.focalLength
        val principal = intrinsics.principalPoint
        val fx = focal[0] * depth.width / dimensions[0]
        val fy = focal[1] * depth.height / dimensions[1]
        val cx = principal[0] * depth.width / dimensions[0]
        val cy = principal[1] * depth.height / dimensions[1]
        if (fx <= 0f || fy <= 0f) return

        val depthPlane = depth.planes[0]
        val confidencePlane = confidence.planes[0]
        val depthBuffer = depthPlane.buffer.order(ByteOrder.LITTLE_ENDIAN)
        val confidenceBuffer = confidencePlane.buffer
        val step = maxOf(1, ceil(sqrt(depth.width.toDouble() * depth.height / MAX_SCAN_PIXELS)).toInt())
        val xOffset = depthKeyframes % step
        val yOffset = (depthKeyframes * 3) % step
        val candidates = FloatArray(MAX_SCAN_PIXELS * 4)
        var eligible = 0
        var examined = 0
        var y = yOffset
        while (y < depth.height && examined < MAX_SCAN_PIXELS) {
          var x = xOffset
          while (x < depth.width && examined < MAX_SCAN_PIXELS) {
            examined++
            val depthOffset = y * depthPlane.rowStride + x * depthPlane.pixelStride
            val millimeters = java.lang.Short.toUnsignedInt(depthBuffer.getShort(depthOffset))
            if (millimeters in MIN_DEPTH_MM..MAX_DEPTH_MM) {
              validDepthPixels++
              val confidenceOffset = y * confidencePlane.rowStride + x * confidencePlane.pixelStride
              val confidenceValue = confidenceBuffer.get(confidenceOffset).toInt() and 0xff
              if (confidenceValue >= MIN_CONFIDENCE) {
                confidentDepthPixels++
                val meters = millimeters / 1000f
                val base = eligible * 4
                candidates[base] = meters * (x - cx) / fx
                candidates[base + 1] = meters * (cy - y) / fy
                candidates[base + 2] = -meters
                candidates[base + 3] = confidenceValue / 255f
                eligible++
                depthDistanceTotalMeters += meters
                depthDistanceCount++
              }
            }
            x += step
          }
          y += step
        }
        sampledDepthPixels += examined
        lastDepthTimestamp = depth.timestamp
        depthKeyframes++

        val keep = minOf(MAX_POINTS_PER_KEYFRAME, eligible, MAX_RETAINED_POINTS - worldPoints.size)
        val pose = camera.pose
        for (index in 0 until keep) {
          val base = (index * eligible / keep) * 4
          val local = floatArrayOf(candidates[base], candidates[base + 1], candidates[base + 2])
          val world = FloatArray(3)
          pose.transformPoint(local, 0, world, 0)
          val key = VoxelKey(
            floor(world[0] / 0.1f).toInt(),
            floor(world[1] / 0.1f).toInt(),
            floor(world[2] / 0.1f).toInt()
          )
          if (pointVoxels.add(key)) {
            worldPoints.add(WorldPoint(world, candidates[base + 3]))
            coveredCells.add(floor(world[0] / 0.5f).toInt() to floor(world[2] / 0.5f).toInt())
          }
        }
        val depthWorkMs = (System.nanoTime() - depthWorkStarted) / 1_000_000.0
        depthWorkTotalMs += depthWorkMs
        depthWorkMaxMs = maxOf(depthWorkMaxMs, depthWorkMs)
      }
    }
  }

  @Synchronized
  fun statusMessage(): String {
    if (trackingState != TrackingState.TRACKING) {
      return when (trackingFailureReason) {
        "INSUFFICIENT_LIGHT" -> "Tracking paused: add light, then aim at the floor or a textured wall."
        "EXCESSIVE_MOTION" -> "Tracking paused: hold the phone steady, then move more slowly."
        "INSUFFICIENT_FEATURES" -> "Tracking paused: aim at furniture or a textured wall, not a blank surface."
        "CAMERA_UNAVAILABLE" -> "Camera unavailable. Cancel and try again."
        else -> "Finding your position. Hold steady and point at the floor in good light."
      }
    }
    val floor = planes.any { it.type.contains("HORIZONTAL_UPWARD") }
    val wall = planes.any { it.type.contains("VERTICAL") }
    val depthStatus = when (depthMode) {
      "raw" -> "${worldPoints.size} depth points"
      "automatic" -> "depth estimates"
      else -> "surface sketch only"
    }
    return when {
      hasUsefulScan() && (!floor || !wall) -> "Depth sketch ready ($depthStatus). Surface outlines are incomplete; scan walls for more detail or tap Save room map."
      !floor -> "1/3 Find the floor: aim down and sweep slowly side to side in good light."
      !wall -> "2/3 Floor found. Turn toward each wall slowly; keep furniture in view."
      !hasUsefulScan() -> "3/3 Floor and wall found. Walk a few steps slowly (${coveredCells.size} areas, $depthStatus)."
      else -> "Map ready: ${coveredCells.size} areas, $depthStatus. Return near the start if possible, then tap Save room map."
    }
  }

  @Synchronized
  fun hasUsefulScan(): Boolean {
    val surfaces = planes.any { it.type.contains("HORIZONTAL_UPWARD") } &&
      planes.any { it.type.contains("VERTICAL") }
    val depthSketch = depthMode == "raw" && worldPoints.size >= 250 && coveredCells.size >= 4
    return (surfaces || depthSketch) && cameraPath.size >= 8 &&
      System.currentTimeMillis() - startedAt >= 8000
  }

  @Synchronized
  fun toLayoutJson(roomId: String): JSONObject {
    return JSONObject()
      .put("version", 2)
      .put("mode", "arcore")
      .put("roomId", roomId)
      .put("createdAt", System.currentTimeMillis())
      .put("durationMs", System.currentTimeMillis() - startedAt)
      .put("depthSupported", depthMode != "none")
      .put("depthMode", depthMode)
      .put("precision", "estimated")
      .put("coordinateFrame", "ARCore session world coordinates; origin is not persistent across scans")
      .put("planes", JSONArray().also { array ->
        planes.forEach { plane ->
          array.put(
            JSONObject()
              .put("type", plane.type)
              .put("centerMeters", vectorJson(plane.center))
              .put("extentXMeters", plane.extentX)
              .put("extentZMeters", plane.extentZ)
              .put("boundaryWorld", JSONArray().also { points ->
                plane.boundary.forEach { points.put(vectorJson(it)) }
              })
          )
        }
      })
      .put("depthSamples", JSONArray().also { array ->
        depthSamples.takeLast(80).forEach { sample ->
          array.put(
            JSONObject()
              .put("screenX", sample.screenX)
              .put("screenY", sample.screenY)
              .put("distanceMeters", sample.millimeters / 1000.0)
          )
        }
      })
      .put("pointCloudWorld", JSONArray().also { array ->
        worldPoints.forEach { point ->
          array.put(JSONArray()
            .put(point.xyz[0].toDouble())
            .put(point.xyz[1].toDouble())
            .put(point.xyz[2].toDouble())
            .put(point.confidence.toDouble()))
        }
      })
      .put("cameraPath", JSONArray().also { array ->
        cameraPath.forEach { point -> array.put(vectorJson(point)) }
      })
      .put("depthMetrics", JSONObject()
        .put("keyframes", depthKeyframes)
        .put("reusedImages", reusedDepthFrames)
        .put("sampledPixels", sampledDepthPixels)
        .put("validDepthPixels", validDepthPixels)
        .put("confidentPixels", confidentDepthPixels)
        .put("savedPoints", worldPoints.size)
        .put("confidenceThreshold", MIN_CONFIDENCE)
        .put("rangeMetersMin", MIN_DEPTH_MM / 1000.0)
        .put("rangeMetersMax", MAX_DEPTH_MM / 1000.0)
        .put("sampleCapPerKeyframe", MAX_SCAN_PIXELS)
        .put("savedPointCap", MAX_RETAINED_POINTS))
      .put("trackingMetrics", JSONObject()
        .put("trackingFrames", trackingFrames)
        .put("trackingLostFrames", trackingLostFrames)
        .put("trackingLossEvents", trackingLossEvents)
        .put("coverageCells0_5m", coveredCells.size)
        .put("failureReasons", JSONObject().also { reasons ->
          trackingFailureCounts.forEach { (reason, count) -> reasons.put(reason, count) }
        }))
      .put("performanceMetrics", JSONObject()
        .put("renderedFrames", frameWorkCount)
        .put("meanFrameWorkMs", if (frameWorkCount > 0) frameWorkTotalMs / frameWorkCount else 0.0)
        .put("maxFrameWorkMs", frameWorkMaxMs)
        .put("meanDepthWorkMs", if (depthKeyframes > 0) depthWorkTotalMs / depthKeyframes else 0.0)
        .put("maxDepthWorkMs", depthWorkMaxMs))
      .put("summary", summaryJson())
  }

  @Synchronized
  fun writePreview(file: File): String? {
    val points = planes.flatMap { it.boundary } + cameraPath + worldPoints.map { it.xyz }
    if (points.isEmpty()) return null
    val minX = points.minOf { it[0] }
    val maxX = points.maxOf { it[0] }
    val minZ = points.minOf { it[2] }
    val maxZ = points.maxOf { it[2] }
    val scale = 600f / maxOf(maxX - minX, maxZ - minZ, 1f)
    fun px(point: FloatArray) = 60f + (point[0] - minX) * scale
    fun py(point: FloatArray) = 60f + (point[2] - minZ) * scale
    val bitmap = Bitmap.createBitmap(720, 720, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.drawColor(Color.rgb(243, 247, 252))
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    planes.filter { it.type.contains("HORIZONTAL") && it.boundary.size >= 3 }.forEach { plane ->
      val shape = Path().apply {
        moveTo(px(plane.boundary.first()), py(plane.boundary.first()))
        plane.boundary.drop(1).forEach { lineTo(px(it), py(it)) }
        close()
      }
      paint.color = Color.rgb(187, 214, 242)
      paint.style = Paint.Style.FILL
      canvas.drawPath(shape, paint)
      paint.color = Color.rgb(52, 121, 197)
      paint.style = Paint.Style.STROKE
      paint.strokeWidth = 4f
      canvas.drawPath(shape, paint)
    }
    paint.color = Color.argb(175, 76, 136, 199)
    paint.style = Paint.Style.FILL
    worldPoints.forEach { canvas.drawCircle(px(it.xyz), py(it.xyz), 1.8f, paint) }
    paint.color = Color.rgb(23, 77, 145)
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = 8f
    planes.filter { it.type.contains("VERTICAL") && it.boundary.size >= 2 }.forEach { plane ->
      val projected = plane.boundary.map { px(it) to py(it) }
      val xSpan = projected.maxOf { it.first } - projected.minOf { it.first }
      val ySpan = projected.maxOf { it.second } - projected.minOf { it.second }
      val a = if (xSpan >= ySpan) projected.minBy { it.first } else projected.minBy { it.second }
      val b = if (xSpan >= ySpan) projected.maxBy { it.first } else projected.maxBy { it.second }
      canvas.drawLine(a.first, a.second, b.first, b.second, paint)
    }
    paint.color = Color.rgb(236, 138, 47)
    paint.style = Paint.Style.FILL
    cameraPath.forEach { canvas.drawCircle(px(it), py(it), 4f, paint) }
    FileOutputStream(file).use { bitmap.compress(Bitmap.CompressFormat.PNG, 90, it) }
    bitmap.recycle()
    return Uri.fromFile(file).toString()
  }

  private fun summaryJson(): JSONObject {
    val horizontal = planes.count { it.type.contains("HORIZONTAL") }
    val vertical = planes.count { it.type.contains("VERTICAL") }
    val averageDepthMeters = when {
      depthDistanceCount > 0 -> depthDistanceTotalMeters / depthDistanceCount
      depthSamples.isNotEmpty() -> depthSamples.map { it.millimeters }.average() / 1000.0
      else -> JSONObject.NULL
    }
    return JSONObject()
      .put("horizontalPlanes", horizontal)
      .put("verticalPlanes", vertical)
      .put("averageDepthMeters", averageDepthMeters)
      .put("guidance", "Estimated AR room layout. Verify obstacles before relying on navigation guidance.")
  }
}

private data class PlaneSnapshot(
  val type: String,
  val center: FloatArray,
  val extentX: Float,
  val extentZ: Float,
  val boundary: List<FloatArray>
)

private data class DepthSample(
  val screenX: Float,
  val screenY: Float,
  val millimeters: Int
)

private data class WorldPoint(val xyz: FloatArray, val confidence: Float)

private data class VoxelKey(val x: Int, val y: Int, val z: Int)

private const val MAX_DEPTH_KEYFRAMES = 60
private const val MAX_SCAN_PIXELS = 10_000
private const val MAX_POINTS_PER_KEYFRAME = 100
private const val MAX_RETAINED_POINTS = 6_000
private const val MIN_DEPTH_MM = 500
private const val MAX_DEPTH_MM = 5_000
private const val MIN_CONFIDENCE = 128

private fun depthMillimeters(image: Image, x: Int, y: Int): Int {
  val plane = image.planes[0]
  val buffer = plane.buffer.order(ByteOrder.LITTLE_ENDIAN)
  val byteIndex = x * plane.pixelStride + y * plane.rowStride
  return java.lang.Short.toUnsignedInt(buffer.getShort(byteIndex))
}

private fun com.google.ar.core.Frame.acquireDepthImage16BitsOrNull(): Image? {
  return try {
    acquireDepthImage16Bits()
  } catch (_: Exception) {
    null
  }
}

private fun vectorJson(values: FloatArray): JSONArray {
  return JSONArray()
    .put(values.getOrElse(0) { 0f }.toDouble())
    .put(values.getOrElse(1) { 0f }.toDouble())
    .put(values.getOrElse(2) { 0f }.toDouble())
}

private fun createExternalTexture(): Int {
  val textures = IntArray(1)
  GLES20.glGenTextures(1, textures, 0)
  GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textures[0])
  GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
  GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
  GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
  GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
  return textures[0]
}

private fun createProgram(vertexShader: String, fragmentShader: String): Int {
  val vertex = loadShader(GLES20.GL_VERTEX_SHADER, vertexShader)
  val fragment = loadShader(GLES20.GL_FRAGMENT_SHADER, fragmentShader)
  return GLES20.glCreateProgram().also { program ->
    GLES20.glAttachShader(program, vertex)
    GLES20.glAttachShader(program, fragment)
    GLES20.glLinkProgram(program)
  }
}

private fun loadShader(type: Int, source: String): Int {
  return GLES20.glCreateShader(type).also { shader ->
    GLES20.glShaderSource(shader, source)
    GLES20.glCompileShader(shader)
  }
}

private fun floatBuffer(vararg values: Float): FloatBuffer {
  return ByteBuffer
    .allocateDirect(values.size * 4)
    .order(ByteOrder.nativeOrder())
    .asFloatBuffer()
    .apply {
      put(values)
      position(0)
    }
}

private const val VERTEX_SHADER = """
attribute vec4 a_Position;
attribute vec2 a_TexCoord;
varying vec2 v_TexCoord;
void main() {
  gl_Position = a_Position;
  v_TexCoord = a_TexCoord;
}
"""

private const val FRAGMENT_SHADER = """
#extension GL_OES_EGL_image_external : require
precision mediump float;
uniform samplerExternalOES sTexture;
varying vec2 v_TexCoord;
void main() {
  gl_FragColor = texture2D(sTexture, v_TexCoord);
}
"""
