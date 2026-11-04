package com.multimodalapp

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.Image
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.GLSurfaceView
import android.os.Bundle
import android.view.Gravity
import android.view.Surface
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import com.google.ar.core.ArCoreApk
import com.google.ar.core.Config
import com.google.ar.core.Coordinates2d
import com.google.ar.core.Plane
import com.google.ar.core.Session
import com.google.ar.core.TrackingState
import com.google.ar.core.exceptions.CameraNotAvailableException
import com.google.ar.core.exceptions.UnavailableException
import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.opengles.GL10
import kotlin.math.roundToInt

class ArchangelRoomScanActivity : Activity() {
  private lateinit var surfaceView: GLSurfaceView
  private lateinit var statusText: TextView
  private var session: Session? = null
  private var installRequested = false
  private val scanState = ScanState()
  private val renderer = RoomScanRenderer(
    getSession = { session },
    scanState = scanState,
    setStatus = { message -> runOnUiThread { statusText.text = message } }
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
      text = "Move the phone slowly to scan walls and floor."
      setTextColor(0xFFFFFFFF.toInt())
      setBackgroundColor(0x99000000.toInt())
      textSize = 16f
      setPadding(18, 14, 18, 14)
    }

    val saveButton = Button(this).apply {
      text = "Save AR Scan"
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
        if (nextSession.isDepthModeSupported(Config.DepthMode.AUTOMATIC)) {
          depthMode = Config.DepthMode.AUTOMATIC
          scanState.depthSupported = true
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
    val roomId = intent.getStringExtra(EXTRA_ROOM_ID) ?: "unknown"
    val layout = scanState.toLayoutJson(roomId)
    setResult(
      RESULT_OK,
      Intent().apply {
        putExtra(EXTRA_LAYOUT_JSON, layout.toString(2))
        putExtra(EXTRA_PREVIEW_URI, null as String?)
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
  private val scanState: ScanState,
  private val setStatus: (String) -> Unit
) : GLSurfaceView.Renderer {
  private var textureId = -1
  private var program = 0
  private var positionHandle = 0
  private var texCoordHandle = 0
  private var textureHandle = 0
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
    getSession()?.setDisplayGeometry(Surface.ROTATION_0, width, height)
  }

  override fun onDrawFrame(gl: GL10?) {
    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT or GLES20.GL_DEPTH_BUFFER_BIT)
    val session = getSession() ?: return

    try {
      session.setCameraTextureName(textureId)
      val frame = session.update()
      val camera = frame.camera
      drawCamera(frame)

      if (camera.trackingState == TrackingState.TRACKING) {
        scanState.addCameraPose(camera.displayOrientedPose.translation)
        scanState.replacePlanes(
          session.getAllTrackables(Plane::class.java)
            .filter { it.trackingState == TrackingState.TRACKING && it.subsumedBy == null }
        )
        scanState.addDepthSamples(frame.acquireDepthImage16BitsOrNull())
      }

      setStatus(scanState.statusMessage())
    } catch (_: CameraNotAvailableException) {
      setStatus("Camera unavailable. Cancel and try again.")
    } catch (_: Exception) {
      setStatus("Move slowly while ARCore maps the room.")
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
  var depthSupported = false
  private val startedAt = System.currentTimeMillis()
  private val cameraPath = mutableListOf<FloatArray>()
  private val planes = mutableListOf<PlaneSnapshot>()
  private val depthSamples = mutableListOf<DepthSample>()

  @Synchronized
  fun addCameraPose(translation: FloatArray) {
    if (cameraPath.size >= 80) return
    if (cameraPath.isNotEmpty()) {
      val last = cameraPath.last()
      val dx = translation[0] - last[0]
      val dy = translation[1] - last[1]
      val dz = translation[2] - last[2]
      if ((dx * dx + dy * dy + dz * dz) < 0.0025f) return
    }
    cameraPath.add(translation.copyOf())
  }

  @Synchronized
  fun replacePlanes(trackables: List<Plane>) {
    planes.clear()
    planes.addAll(trackables.take(12).map { plane ->
      val center = plane.centerPose.translation
      PlaneSnapshot(
        type = plane.type.name,
        center = center.copyOf(),
        extentX = plane.extentX,
        extentZ = plane.extentZ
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

  @Synchronized
  fun statusMessage(): String {
    return "AR scan active - planes: ${planes.size}, depth samples: ${depthSamples.size}, path points: ${cameraPath.size}. Move slowly around the room."
  }

  @Synchronized
  fun toLayoutJson(roomId: String): JSONObject {
    return JSONObject()
      .put("version", 1)
      .put("mode", "arcore")
      .put("roomId", roomId)
      .put("createdAt", System.currentTimeMillis())
      .put("durationMs", System.currentTimeMillis() - startedAt)
      .put("depthSupported", depthSupported)
      .put("precision", "estimated")
      .put("planes", JSONArray().also { array ->
        planes.forEach { plane ->
          array.put(
            JSONObject()
              .put("type", plane.type)
              .put("centerMeters", vectorJson(plane.center))
              .put("extentXMeters", plane.extentX)
              .put("extentZMeters", plane.extentZ)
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
      .put("cameraPath", JSONArray().also { array ->
        cameraPath.forEach { point -> array.put(vectorJson(point)) }
      })
      .put("summary", summaryJson())
  }

  private fun summaryJson(): JSONObject {
    val horizontal = planes.count { it.type.contains("HORIZONTAL") }
    val vertical = planes.count { it.type.contains("VERTICAL") }
    val averageDepthMeters = if (depthSamples.isEmpty()) {
      JSONObject.NULL
    } else {
      depthSamples.map { it.millimeters }.average() / 1000.0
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
  val extentZ: Float
)

private data class DepthSample(
  val screenX: Float,
  val screenY: Float,
  val millimeters: Int
)

private fun depthMillimeters(image: Image, x: Int, y: Int): Int {
  val plane = image.planes[0]
  val buffer = plane.buffer.order(ByteOrder.nativeOrder())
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
