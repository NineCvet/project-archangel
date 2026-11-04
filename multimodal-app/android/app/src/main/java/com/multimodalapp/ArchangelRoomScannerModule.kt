package com.multimodalapp

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.google.ar.core.ArCoreApk
import com.google.ar.core.Config
import com.google.ar.core.Session

class ArchangelRoomScannerModule(
  private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {
  private var pendingPromise: Promise? = null

  private val activityEventListener = object : BaseActivityEventListener() {
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
      if (requestCode != REQUEST_ROOM_SCAN) return

      val promise = pendingPromise ?: return
      pendingPromise = null

      if (resultCode == Activity.RESULT_OK && data != null) {
        val result = Arguments.createMap().apply {
          putString("layoutJson", data.getStringExtra(ArchangelRoomScanActivity.EXTRA_LAYOUT_JSON) ?: "{}")
          putString("previewUri", data.getStringExtra(ArchangelRoomScanActivity.EXTRA_PREVIEW_URI))
        }
        promise.resolve(result)
      } else {
        val code = data?.getStringExtra(ArchangelRoomScanActivity.EXTRA_ERROR_CODE) ?: "ERR_AR_SCAN_CANCELLED"
        val message = data?.getStringExtra(ArchangelRoomScanActivity.EXTRA_ERROR_MESSAGE)
          ?: "Room scan was cancelled."
        promise.reject(code, message)
      }
    }
  }

  init {
    reactContext.addActivityEventListener(activityEventListener)
  }

  override fun getName(): String = "ArchangelRoomScanner"

  @ReactMethod
  fun getCapabilities(promise: Promise) {
    val cameraGranted = reactContext.checkSelfPermission(Manifest.permission.CAMERA) ==
      PackageManager.PERMISSION_GRANTED
    val availability = ArCoreApk.getInstance().checkAvailability(reactContext)
    val arAvailable = availability.isSupported && cameraGranted
    var depthAvailable = false
    var reason = when {
      !cameraGranted -> "Camera permission is required before ARCore room scanning can start."
      availability.isTransient -> "ARCore availability is still being checked. Try again in a moment."
      availability == ArCoreApk.Availability.UNSUPPORTED_DEVICE_NOT_CAPABLE ->
        "This Android device does not support ARCore. Photo scan fallback is available."
      !availability.isSupported -> "Google Play Services for AR is not installed or needs an update."
      else -> "ARCore is available. Depth support will be checked on this device."
    }

    if (arAvailable) {
      try {
        val session = Session(reactContext)
        depthAvailable = session.isDepthModeSupported(Config.DepthMode.AUTOMATIC)
        reason = if (depthAvailable) {
          "ARCore and Depth API are available."
        } else {
          "ARCore is available, but Depth API is not supported. Plane-based scan is available."
        }
        session.close()
      } catch (error: Exception) {
        reason = error.message ?: "Unable to create an ARCore session."
      }
    }

    val capabilities = Arguments.createMap().apply {
      putString("platform", "android")
      putBoolean("arAvailable", arAvailable)
      putBoolean("depthAvailable", depthAvailable)
      putString("reason", reason)
    }
    promise.resolve(capabilities)
  }

  @ReactMethod
  fun startRoomScan(roomId: String, promise: Promise) {
    val activity = currentActivity
    if (activity == null) {
      promise.reject("ERR_NO_ACTIVITY", "No Android activity is available to launch AR room scan.")
      return
    }
    if (pendingPromise != null) {
      promise.reject("ERR_SCAN_IN_PROGRESS", "Another room scan is already in progress.")
      return
    }

    pendingPromise = promise
    val intent = Intent(activity, ArchangelRoomScanActivity::class.java).apply {
      putExtra(ArchangelRoomScanActivity.EXTRA_ROOM_ID, roomId)
    }
    activity.startActivityForResult(intent, REQUEST_ROOM_SCAN)
  }

  companion object {
    private const val REQUEST_ROOM_SCAN = 8314
  }
}
