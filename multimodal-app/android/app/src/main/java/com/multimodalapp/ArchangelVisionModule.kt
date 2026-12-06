package com.multimodalapp

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Rect
import android.net.Uri
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.objectdetector.ObjectDetector
import java.io.File
import java.util.concurrent.Executors
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt

/** Runs the bundled COCO detector on a captured image. No image leaves the device. */
class ArchangelVisionModule(
  private val context: ReactApplicationContext
) : ReactContextBaseJavaModule(context) {
  private val executor = Executors.newSingleThreadExecutor()
  private var detector: ObjectDetector? = null
  private val detailMaxSide = 224

  override fun getName(): String = "ArchangelVision"

  @ReactMethod
  fun detectImage(uri: String, promise: Promise) {
    executor.execute {
      try {
        val image = decodeScaledBitmap(uri)
          ?: throw IllegalArgumentException("The captured image could not be opened.")
        try {
          val task = detector ?: createDetector().also { detector = it }
          val result = task.detect(BitmapImageBuilder(image).build())
          val detections = Arguments.createArray()
          result.detections().forEach { detection ->
            val category = detection.categories().firstOrNull() ?: return@forEach
            val box = detection.boundingBox()
            detections.pushMap(Arguments.createMap().apply {
              putString("label", category.categoryName())
              putDouble("score", category.score().toDouble())
              putDouble("x", box.left.toDouble() / image.width)
              putDouble("y", box.top.toDouble() / image.height)
              putDouble("width", box.width().toDouble() / image.width)
              putDouble("height", box.height().toDouble() / image.height)
            })
          }
          promise.resolve(Arguments.createMap().apply {
            putArray("detections", detections)
            putString("model", "EfficientDet-Lite0 int8 (COCO)")
          })
        } finally {
          image.recycle()
        }
      } catch (error: Exception) {
        promise.reject("ERR_DETECTION", error.message ?: "Object detection failed.", error)
      }
    }
  }

  /** Crops local original pixels using the detector's normalized image coordinates. */
  @ReactMethod
  fun cropImage(uri: String, x: Double, y: Double, width: Double, height: Double, promise: Promise) {
    executor.execute {
      var file: File? = null
      try {
        require(listOf(x, y, width, height).all { it.isFinite() } && x >= 0 && y >= 0 &&
          x < 1 && y < 1 && width > 0 && height > 0 && x + width <= 1.000001 && y + height <= 1.000001) {
          "Invalid visual detail region."
        }
        val preview = decodeDetailBitmap(uri, x, y, width, height)
        try {
          val output = File.createTempFile("archangel-detail-", ".png", context.cacheDir)
          file = output
          output.outputStream().use { stream ->
            if (!preview.compress(Bitmap.CompressFormat.PNG, 100, stream)) {
              throw IllegalStateException("The visual detail could not be written.")
            }
          }
          promise.resolve(Arguments.createMap().apply {
            putString("uri", Uri.fromFile(output).toString())
            putInt("width", preview.width)
            putInt("height", preview.height)
          })
        } finally {
          preview.recycle()
        }
      } catch (error: Exception) {
        file?.delete()
        promise.reject("ERR_DETAIL_IMAGE", error.message ?: "The visual detail could not be prepared.", error)
      }
    }
  }

  @Suppress("DEPRECATION")
  private fun decodeDetailBitmap(rawUri: String, x: Double, y: Double, width: Double, height: Double): Bitmap {
    val uri = Uri.parse(rawUri)
    return context.contentResolver.openInputStream(uri)?.use { stream ->
      val decoder = BitmapRegionDecoder.newInstance(stream, false)
        ?: throw IllegalArgumentException("The original image could not be opened.")
      try {
        val left = floor(x * decoder.width).toInt().coerceIn(0, decoder.width - 1)
        val top = floor(y * decoder.height).toInt().coerceIn(0, decoder.height - 1)
        val right = ceil((x + width) * decoder.width).toInt().coerceIn(left + 1, decoder.width)
        val bottom = ceil((y + height) * decoder.height).toInt().coerceIn(top + 1, decoder.height)
        val region = Rect(left, top, right, bottom)
        val longest = maxOf(region.width(), region.height())
        var sample = 1
        while (longest / sample / 2 >= detailMaxSide) sample *= 2
        val options = BitmapFactory.Options().apply { inSampleSize = sample }
        val bitmap = decoder.decodeRegion(region, options)
          ?: throw IllegalArgumentException("The visual detail could not be decoded.")
        if (longest <= detailMaxSide) return@use bitmap
        val scale = detailMaxSide.toDouble() / longest
        val outputWidth = (region.width() * scale).roundToInt().coerceAtLeast(1)
        val outputHeight = (region.height() * scale).roundToInt().coerceAtLeast(1)
        try {
          val resized = Bitmap.createScaledBitmap(bitmap, outputWidth, outputHeight, true)
          if (resized !== bitmap) bitmap.recycle()
          resized
        } catch (error: Exception) {
          bitmap.recycle()
          throw error
        }
      } finally {
        decoder.recycle()
      }
    } ?: throw IllegalArgumentException("The original image could not be opened.")
  }

  private fun createDetector(): ObjectDetector {
    val options = ObjectDetector.ObjectDetectorOptions.builder()
      .setBaseOptions(BaseOptions.builder().setModelAssetPath("efficientdet_lite0.tflite").build())
      .setRunningMode(RunningMode.IMAGE)
      .setScoreThreshold(0.3f)
      .setMaxResults(10)
      .build()
    return ObjectDetector.createFromOptions(context, options)
  }

  private fun decodeScaledBitmap(rawUri: String): Bitmap? {
    val uri = Uri.parse(rawUri)
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
    var sample = 1
    while (options.outWidth / sample > 1280 || options.outHeight / sample > 1280) sample *= 2
    val decodeOptions = BitmapFactory.Options().apply { inSampleSize = sample }
    return context.contentResolver.openInputStream(uri)?.use {
      BitmapFactory.decodeStream(it, null, decodeOptions)
    }
  }

  override fun invalidate() {
    executor.execute { detector?.close(); detector = null }
    executor.shutdown()
    super.invalidate()
  }
}
