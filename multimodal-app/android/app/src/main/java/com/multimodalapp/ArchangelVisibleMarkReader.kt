package com.multimodalapp

import android.graphics.Bitmap
import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit

/** Confined to the photo match worker. OCR takes ownership of each crop until its task completes. */
internal class ArchangelVisibleMarkReader {
  companion object {
    private const val STANLEY = "STANLEY"
    private const val MIN_TEXT_CONFIDENCE = 0.65f
    private const val READ_TIMEOUT_MS = 2500L
    private val directExecutor = Executor { it.run() }
    private val cupOrTumbler = Regex("\\b(?:cup|tumbler)$", RegexOption.IGNORE_CASE)

    fun expectedMark(targetName: String): String? {
      val name = targetName.trim()
      return STANLEY.takeIf { cupOrTumbler.containsMatchIn(name) && wholeToken(it).containsMatchIn(name) }
    }

    private fun wholeToken(word: String) =
      Regex("(?<![\\p{L}\\p{N}\\p{M}_])${Regex.escape(word)}(?![\\p{L}\\p{N}\\p{M}_])", RegexOption.IGNORE_CASE)
  }

  private var recognizer: TextRecognizer? = null
  private var pending: Task<Text>? = null

  fun read(expectedMark: String, loadCrop: () -> Bitmap?): Boolean? {
    // If a read times out, its asynchronous work can still be using the previous crop.
    if (pending?.isComplete == false) return null
    var unreleasedCrop: Bitmap? = null
    return try {
      val bitmap = loadCrop() ?: return null
      unreleasedCrop = bitmap
      val width = bitmap.width
      val height = bitmap.height
      val reader = recognizer ?: TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
        .also { recognizer = it }
      val task = reader.process(InputImage.fromBitmap(bitmap, 0))
      pending = task
      task.addOnCompleteListener(directExecutor) { bitmap.recycle() }
      unreleasedCrop = null
      val mark = wholeToken(expectedMark)
      val result = Tasks.await(task, READ_TIMEOUT_MS, TimeUnit.MILLISECONDS)
      result.textBlocks.any { block ->
        block.lines.any { line ->
          line.elements.any { element ->
            val box = element.boundingBox
            box != null && box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= height &&
              box.width() > 0 && box.height() > 0 && element.confidence >= MIN_TEXT_CONFIDENCE &&
              mark.containsMatchIn(element.text)
          }
        }
      }
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
      null
    } catch (_: Exception) {
      null
    } finally {
      if (pending?.isComplete == true) pending = null
      unreleasedCrop?.recycle()
    }
  }

  fun close() {
    val reader = recognizer ?: return
    recognizer = null
    val task = pending
    pending = null
    if (task?.isComplete == false) {
      task.addOnCompleteListener(directExecutor) { reader.close() }
    } else {
      reader.close()
    }
  }
}
