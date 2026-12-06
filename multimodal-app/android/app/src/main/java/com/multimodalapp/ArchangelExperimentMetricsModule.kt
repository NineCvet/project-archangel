package com.multimodalapp

import android.app.ActivityManager
import android.app.usage.StorageStatsManager
import android.content.Context
import android.net.TrafficStats
import android.os.BatteryManager
import android.os.Build
import android.os.Debug
import android.os.PowerManager
import android.os.Process
import android.os.StatFs
import android.net.Uri
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest

/** Small, permission-free process and device sampler for local experiment logs. */
class ArchangelExperimentMetricsModule(
  private val context: ReactApplicationContext
) : ReactContextBaseJavaModule(context) {
  private val scheduler = Executors.newSingleThreadScheduledExecutor()
  private val hashExecutor = Executors.newSingleThreadExecutor()
  private val snapshotExecutor = Executors.newSingleThreadExecutor()
  private val lock = Any()
  private var sampling: ScheduledFuture<*>? = null
  private var samples = 0
  private var peakPssKb = 0
  private var peakNativeHeapBytes = 0L

  override fun getName(): String = "ArchangelExperimentMetrics"

  override fun getConstants(): Map<String, Any> = mapOf(
    "qaReplay" to BuildConfig.ARCHANGEL_QA_REPLAY,
    "qaVariant" to BuildConfig.ARCHANGEL_QA_VARIANT,
  )

  private fun snapshot() = Arguments.createMap().apply {
    val processInfo = Debug.MemoryInfo()
    Debug.getMemoryInfo(processInfo)
    val memoryManager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    val systemInfo = ActivityManager.MemoryInfo()
    memoryManager.getMemoryInfo(systemInfo)
    val battery = context.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
    val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    val storage = StatFs(context.filesDir.path)
    putString("model", Build.MODEL)
    putString("manufacturer", Build.MANUFACTURER)
    putInt("androidSdk", Build.VERSION.SDK_INT)
    putInt("pssKb", processInfo.totalPss)
    putDouble("nativeHeapBytes", Debug.getNativeHeapAllocatedSize().toDouble())
    putDouble("availableRamBytes", systemInfo.availMem.toDouble())
    putDouble("totalRamBytes", systemInfo.totalMem.toDouble())
    putDouble("freeStorageBytes", storage.availableBytes.toDouble())
    // TrafficStats is an app-UID counter since boot. The JS exporter subtracts
    // the trial start and end readings; UNSUPPORTED is left blank in the log.
    val rxBytes = TrafficStats.getUidRxBytes(Process.myUid())
    val txBytes = TrafficStats.getUidTxBytes(Process.myUid())
    if (rxBytes != TrafficStats.UNSUPPORTED.toLong()) putDouble("networkRxBytes", rxBytes.toDouble())
    if (txBytes != TrafficStats.UNSUPPORTED.toLong()) putDouble("networkTxBytes", txBytes.toDouble())
    val apk = File(context.applicationInfo.sourceDir)
    if (apk.isFile) putDouble("apkBytes", apk.length().toDouble())
    // The Android storage API includes APK/native code in appBytes and cached
    // files in dataBytes. It can be slow, so snapshot() runs on its own thread.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      try {
        val manager = context.getSystemService(StorageStatsManager::class.java)
        val stats = manager.queryStatsForPackage(
          context.applicationInfo.storageUuid,
          context.packageName,
          Process.myUserHandle()
        )
        putDouble("installedAppBytes", (stats.appBytes + stats.dataBytes).toDouble())
        putDouble("appDataBytes", stats.dataBytes.toDouble())
        putDouble("appCacheBytes", stats.cacheBytes.toDouble())
      } catch (_: Exception) {
        // Some device builds do not expose these statistics; other readings remain useful.
      }
    }
    putInt("batteryPercent", battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY))
    putInt("thermalStatus", if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) power.currentThermalStatus else -1)
  }

  private fun sample() {
    val memory = Debug.MemoryInfo()
    Debug.getMemoryInfo(memory)
    synchronized(lock) {
      samples += 1
      peakPssKb = maxOf(peakPssKb, memory.totalPss)
      peakNativeHeapBytes = maxOf(peakNativeHeapBytes, Debug.getNativeHeapAllocatedSize())
    }
  }

  @ReactMethod
  fun getSnapshot(promise: Promise) {
    snapshotExecutor.execute {
      try { promise.resolve(snapshot()) }
      catch (error: Exception) { promise.reject("ERR_METRICS", error.message, error) }
    }
  }

  @ReactMethod
  fun startSampling(promise: Promise) {
    try {
      synchronized(lock) {
        sampling?.cancel(false)
        samples = 0
        peakPssKb = 0
        peakNativeHeapBytes = 0
        sampling = scheduler.scheduleAtFixedRate({ sample() }, 0, 1, TimeUnit.SECONDS)
      }
      promise.resolve(null)
    } catch (error: Exception) { promise.reject("ERR_METRICS", error.message, error) }
  }

  @ReactMethod
  fun stopSampling(promise: Promise) {
    try {
      synchronized(lock) {
        sampling?.cancel(false)
        sampling = null
      }
      sample()
      val result = Arguments.createMap()
      synchronized(lock) {
        result.putInt("samples", samples)
        result.putInt("peakPssKb", peakPssKb)
        result.putDouble("peakNativeHeapBytes", peakNativeHeapBytes.toDouble())
      }
      promise.resolve(result)
    } catch (error: Exception) { promise.reject("ERR_METRICS", error.message, error) }
  }

  /** Stream a model file through SHA-256 without loading its gigabytes into JS memory. */
  @ReactMethod
  fun sha256File(uri: String, promise: Promise) {
    hashExecutor.execute {
      try {
        val path = if (uri.startsWith("file:")) Uri.parse(uri).path else uri
        val file = File(path ?: throw IllegalArgumentException("Invalid file URI")).canonicalFile
        val privateRoot = context.filesDir.canonicalPath + File.separator
        if (!file.path.startsWith(privateRoot) || !file.isFile) {
          throw IllegalArgumentException("Model file is outside app storage or missing")
        }
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
          val buffer = ByteArray(256 * 1024)
          while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            digest.update(buffer, 0, count)
          }
        }
        promise.resolve(digest.digest().joinToString("") { "%02x".format(it) })
      } catch (error: Exception) {
        promise.reject("ERR_MODEL_HASH", error.message, error)
      }
    }
  }

  override fun invalidate() {
    synchronized(lock) { sampling?.cancel(false); sampling = null }
    scheduler.shutdownNow()
    hashExecutor.shutdownNow()
    snapshotExecutor.shutdownNow()
    super.invalidate()
  }
}
