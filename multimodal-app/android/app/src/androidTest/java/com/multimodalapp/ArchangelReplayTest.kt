package com.multimodalapp

import android.accessibilityservice.AccessibilityServiceInfo
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.provider.MediaStore
import android.util.Base64
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Configurator
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID
import java.util.regex.Pattern
import java.util.zip.ZipFile

private const val inputDirectory = "/data/local/tmp/archangel-testlab"
private const val archiveName = "replay-suite.zip"
private const val maxArchiveBytes = 128L * 1024 * 1024
private const val maxManifestBytes = 1024L * 1024
private const val defaultAnalysisTimeoutMs = 300_000L
private const val maxPlatformAnrActions = 4
private const val platformAnrRetryMs = 1_500L
private const val testLabEntryLabel = "Test Lab: compare app versions"
private const val replayPhotoLabel = "Replay test photo"
private const val xiaomiEntryRetryMs = 1_750L
private val launcherFlags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK
private val launcherComponent = Regex("[A-Za-z0-9_.]+/[A-Za-z0-9_.]+")
private val fileName = Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,150}")
private val imageName = Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,140}\\.(jpg|jpeg|png|webp)", RegexOption.IGNORE_CASE)
private val caseId = Regex("[a-zA-Z0-9][a-zA-Z0-9_-]{0,72}")
private val sha256Pattern = Regex("[0-9a-f]{64}")
private val anrSuffix = " isn't responding"
private val bidiMarks = Regex("[\u200e\u200f\u202a-\u202e\u2066-\u2069]")

private class PlatformAnrFailure(message: String) : IllegalStateException(message)

@RunWith(AndroidJUnit4::class)
class ArchangelReplayTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val app = instrumentation.targetContext
  private val device = UiDevice.getInstance(instrumentation)
  private val cache = File(app.cacheDir, "archangel-replay")
  private var replayOpened = false
  private val platformDialogs = JSONArray()
  private var platformAnrActions = 0
  private var nextPlatformAnrActionAt = 0L
  private var platformFailure: PlatformAnrFailure? = null

  @Test
  fun runSuite() {
    require(app.packageName.matches(Regex("com\\.multimodalapp\\.exp\\.(b0|d1|l1|v1|v2|v3|c1|a1|a2)\\.replay"))) {
      "Replay instrumentation requires a supported Archangel QA package."
    }
    Configurator.getInstance().setWaitForIdleTimeout(500)
    val automation = instrumentation.uiAutomation
    automation.serviceInfo = automation.serviceInfo.apply {
      flags = flags or AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS
    }
    check(cache.isDirectory || cache.mkdirs()) { "Could not create the target replay cache." }
    val runId = System.currentTimeMillis().toString() + "-" + UUID.randomUUID().toString().take(8)
    val artifacts = ReplayArtifacts(app, runId)
    val started = SystemClock.elapsedRealtime()
    val results = JSONArray()
    val models = JSONArray()
    val report = JSONObject()
      .put("schemaVersion", 1).put("mode", "photo-replay").put("runtime", "android-instrumentation")
      .put("startedAtEpochMs", System.currentTimeMillis()).put("artifactDirectory", artifacts.directory)
      .put("device", deviceIdentity()).put("app", appIdentity())
      .put("models", models).put("results", results).put("platformDialogs", platformDialogs)
    val archive = File(cache, archiveName)
    try {
      val digest = readPushedFile(archiveName).use { input ->
        archive.outputStream().use { output -> copyAndHash(input, output, maxArchiveBytes) }
      }
      val pinnedArchive = InstrumentationRegistry.getArguments().getString("archangelSuiteSha256")
      if (pinnedArchive != null) check(pinnedArchive == digest.sha256) { "Replay archive SHA-256 differs from the pinned suite." }
      report.put("manifest", JSONObject().put("name", "suite.json").put("archive", archiveName)
        .put("bytes", digest.bytes).put("sha256", digest.sha256))
      ZipFile(archive).use { zip ->
        validateArchive(zip)
        val suite = readSuite(zip)
        val variant = suite.getString("variant")
        report.getJSONObject("app").put("variant", variant)
        val modelPlan = suite.optJSONArray("models") ?: JSONArray()
        for (index in 0 until modelPlan.length()) models.put(stageModel(modelPlan.getJSONObject(index)))
        val cases = suite.getJSONArray("cases")
        report.put("plannedCases", cases.length())
        artifacts.writeJson("report.json", report)
        for (index in 0 until cases.length()) {
          results.put(runCase(zip, cases.getJSONObject(index), index, variant, artifacts))
          artifacts.writeJson("report.json", report)
          platformFailure?.let { throw it }
        }
      }
    } catch (error: Exception) {
      report.put("setupError", error.message ?: error.javaClass.simpleName)
      throw error
    } finally {
      report.put("elapsedMs", SystemClock.elapsedRealtime() - started)
      artifacts.writeJson("report.json", report)
      archive.delete()
    }
    val failed = (0 until results.length()).map(results::getJSONObject)
      .filter { it.optString("status") == "failed" }
    assertTrue(failed.joinToString("\n") { it.getString("name") + ": " + it.optString("detail") }, failed.isEmpty())
  }

  @Test
  fun readConversationTrial() {
    val scenario = InstrumentationRegistry.getArguments().getString("archangelTrialScenario") ?: return
    require(caseId.matches(scenario)) { "Invalid conversation scenario ID." }
    val runs = File(app.filesDir, "archangel-experiments/runs")
    val trial = runs.listFiles { file -> file.extension == "json" && file.length() <= maxManifestBytes }
      .orEmpty().map { JSONObject(it.readText()) }
      .single { it.optString("scenarioId") == scenario && it.optString("task") == "conversation" }
    val encoded = Base64.encodeToString(trial.toString().toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
    instrumentation.sendStatus(0, Bundle().apply { putString("archangelTrialEvidence", encoded) })
  }

  private fun validateArchive(zip: ZipFile) {
    val names = hashSetOf<String>()
    var totalBytes = 0L
    val entries = zip.entries()
    while (entries.hasMoreElements()) {
      val entry = entries.nextElement()
      require(!entry.isDirectory && fileName.matches(entry.name) && names.add(entry.name)) {
        "Replay archive contains a duplicate or nonflat entry."
      }
      require(entry.size >= 0 && entry.size <= maxArchiveBytes - totalBytes) { "Unpacked replay archive is too large." }
      totalBytes += entry.size
    }
  }

  private fun readSuite(zip: ZipFile): JSONObject {
    val entry = checkNotNull(zip.getEntry("suite.json")) { "Replay archive is missing suite.json." }
    require(entry.size <= maxManifestBytes) { "Suite manifest is too large." }
    val manifest = zip.getInputStream(entry).use { stream ->
      ByteArrayOutputStream().use { bytes ->
        copyAndHash(stream, bytes, maxManifestBytes)
        JSONObject(bytes.toString(Charsets.UTF_8.name()))
      }
    }
    require(manifest.getInt("schemaVersion") == 1) { "Unsupported replay suite schema." }
    val variant = manifest.getString("variant")
    require(app.packageName == "com.multimodalapp.exp.${variant.lowercase(Locale.ROOT)}.replay") {
      "Suite variant differs from the instrumentation target."
    }
    val cases = manifest.getJSONArray("cases")
    val ids = (0 until cases.length()).map { cases.getJSONObject(it).getString("id") }
    require(ids.isNotEmpty() && ids.size == ids.distinct().size && ids.all(caseId::matches)) {
      "Replay suite needs unique case IDs."
    }
    return manifest
  }

  private fun readPushedFile(name: String): InputStream {
    require(fileName.matches(name)) { "Expected a flat replay input filename." }
    val descriptor = instrumentation.uiAutomation.executeShellCommand("cat $inputDirectory/$name")
    return ParcelFileDescriptor.AutoCloseInputStream(descriptor)
  }

  private fun stageModel(plan: JSONObject): JSONObject {
    val started = SystemClock.elapsedRealtime()
    val id = plan.getString("id")
    val name = plan.getString("file")
    require(id.matches(Regex("[a-z0-9_]+")) && fileName.matches(name) && name.endsWith(".gguf")) {
      "Invalid model ID or filename."
    }
    val folder = File(File(app.filesDir, "models"), id)
    check(folder.isDirectory || folder.mkdirs()) { "Could not create the offline model directory." }
    val expected = fingerprint(plan)
    val destination = File(folder, name)
    val reused = destination.isFile && destination.length() == expected.bytes &&
      destination.inputStream().use { hash(it, expected.bytes) } == expected
    if (!reused) {
      copyVerified(destination, expected) { readPushedFile(name) }
    }
    return JSONObject(plan.toString()).put("verified", true).put("reused", reused)
      .put("stagingMs", SystemClock.elapsedRealtime() - started)
  }

  private fun stagePhoto(zip: ZipFile, name: String, assets: JSONObject): Pair<String, JSONObject> {
    require(imageName.matches(name)) { "Expected a flat image filename for replay." }
    val expected = fingerprint(assets.getJSONObject(name))
    val entry = checkNotNull(zip.getEntry(name)) { "Missing replay image $name." }
    check(entry.size == expected.bytes) { "Replay image size differs for $name." }
    val stagedName = "image-${expected.sha256}.${name.substringAfterLast('.').lowercase(Locale.ROOT)}"
    val destination = File(cache, stagedName)
    copyVerified(destination, expected) { zip.getInputStream(entry) }
    return stagedName to JSONObject().put("path", name).put("bytes", expected.bytes).put("sha256", expected.sha256)
  }

  private fun runCase(zip: ZipFile, plan: JSONObject, index: Int, variant: String, artifacts: ReplayArtifacts): JSONObject {
    val started = SystemClock.elapsedRealtime()
    val id = plan.getString("id")
    val input = plan.getJSONObject("input")
    val provenance = JSONObject().put("id", id)
      .put("mode", input.optString("mode", "item")).put("request", input.optString("request"))
    for (key in listOf("targetPresent", "frame", "expectedPattern", "source")) {
      if (plan.has(key)) provenance.put(key, plan.get(key))
    }
    val row = JSONObject().put("name", "Replay $id").put("case", provenance).put("status", "failed")
    val evidence = File(cache, "result.json")
    var analysisStarted: Long? = null
    var displayedReplayResult = false
    try {
      val assets = plan.getJSONObject("assets")
      val staged = JSONObject(input.toString())
      val (scene, fixture) = stagePhoto(zip, input.getString("file"), assets)
      staged.put("file", scene)
      provenance.put("fixture", fixture)
      if (input.has("reference")) {
        val (name, reference) = stagePhoto(zip, input.getString("reference"), assets)
        staged.put("reference", name)
        provenance.put("reference", reference)
      }
      input.optJSONArray("references")?.let { list ->
        val stagedList = JSONArray()
        val references = JSONArray()
        for (i in 0 until list.length()) {
          val (name, reference) = stagePhoto(zip, list.getString(i), assets)
          stagedList.put(name)
          references.put(reference)
        }
        staged.put("references", stagedList)
        provenance.put("references", references)
      }
      input.optJSONObject("referenceMarkRegion")?.let { provenance.put("referenceMarkRegion", it) }
      require(!input.has("trackingFrames")) { "The wording replay suite uses single scans." }
      val timeout = plan.optLong("timeoutMs", defaultAnalysisTimeoutMs)
      require(timeout in 1..3_600_000L) { "Invalid analysis timeout for $id." }
      row.put("analysisTimeoutMs", timeout)
      val pattern = plan.optString("expectedPattern").takeIf(String::isNotBlank)?.let { Pattern.compile(it, Pattern.CASE_INSENSITIVE) }
      evidence.delete()
      File(cache, "input.json").writeText(staged.toString())
      openReplay()
      val analyze = waitFor(30_000, "Analyze test photo", Scroll.DOWN) {
        resultNode("archangel-replay-setup-error") ?: action("Analyze test photo")
      }
      if (hasMarker(analyze, "archangel-replay-setup-error")) error(exactText(analyze))
      check(!evidence.exists() || evidence.delete()) { "Could not clear old replay evidence." }
      val tappedAt = SystemClock.elapsedRealtime()
      analysisStarted = tappedAt
      analyze.click()
      val response = waitFor(timeout, "replay result for $id", Scroll.UP) {
        resultNode("archangel-replay-result") ?: resultNode("archangel-replay-preview-error")
      }
      row.put("analysisUiMs", SystemClock.elapsedRealtime() - tappedAt)
      val output = exactText(response)
      row.put("output", output)
      displayedReplayResult = hasMarker(response, "archangel-replay-result")
      if (evidence.isFile) row.put("backendDetails", JSONObject(evidence.readText()))
      if (hasMarker(response, "archangel-replay-preview-error")) error("The app could not display the staged image.")
      if (output.startsWith("Replay error:")) error(output)
      val backend = checkNotNull(row.optJSONObject("backendDetails")) { "The app did not record native replay evidence." }
      verifyBackend(backend, variant, input)
      if (pattern != null && !pattern.matcher(output).find()) error("The reply did not match the expected pattern.")
      val status = when {
        backend.optBoolean("modelTimedOut") -> "fallback"
        pattern == null -> "observed"
        else -> "passed"
      }
      row.put("status", status)
    } catch (error: Exception) {
      if (error is PlatformAnrFailure) platformFailure = error
      row.put("detail", error.message ?: error.javaClass.simpleName)
      analysisStarted?.let { row.put("analysisWaitMs", SystemClock.elapsedRealtime() - it) }
      if (analysisStarted != null && !row.has("backendDetails") && evidence.isFile) {
        runCatching { row.put("backendDetails", JSONObject(evidence.readText())) }
      }
    } finally {
      row.put("elapsedMs", SystemClock.elapsedRealtime() - started)
      try {
        val key = if (displayedReplayResult) "screenshot" else "diagnosticScreenshot"
        row.put(key, capture(artifacts, "%02d-%s.png".format(Locale.ROOT, index + 1, id)))
      } catch (error: Exception) {
        row.put("screenshotError", error.message ?: error.javaClass.simpleName)
      }
      evidence.delete()
    }
    return row
  }

  private fun verifyBackend(evidence: JSONObject, variant: String, input: JSONObject) {
    val actualVariant = evidence.optString("variant", "unrecorded")
    check(actualVariant == variant) { "Expected replay variant $variant. The app recorded $actualVariant." }
    val actualBackend = evidence.optString("backend", "unrecorded")
    if (variant == "B0" || variant == "L1") {
      check(actualBackend == "detector") { "Expected detector for $variant. The app recorded $actualBackend." }
      return
    }
    if (variant == "D1") {
      check(actualBackend == "saved-photo") { "Expected saved-photo for D1. The app recorded $actualBackend." }
      return
    }
    val expectedModel = when (variant) {
      "V1" -> "smol256"
      "V2", "C1", "A1", "A2" -> "smol500"
      else -> "qwen35_08"
    }
    if (actualBackend == "detector-fallback" || actualBackend == "visual-timeout") {
      check(evidence.optBoolean("modelTimedOut") && evidence.optString("configuredModel") == expectedModel) {
        "Expected a timeout from $expectedModel before the camera recovery path."
      }
      if (actualBackend == "detector-fallback") {
        check(evidence.optJSONArray("detections") != null) { "Detector fallback is missing detections." }
      }
      return
    }
    if (actualBackend == "saved-photo") {
      val hasReference = input.has("reference") || (input.optJSONArray("references")?.length() ?: 0) > 0
      val advisory = evidence.optJSONObject("markVerification")?.optJSONObject("photographedMark")
      check(input.optString("mode", "item") == "item" && hasReference && input.has("referenceMarkRegion") &&
        evidence.optString("configuredModel") == expectedModel &&
        evidence.optString("decisionEvidence") == "saved-photographed-mark" &&
        advisory?.optString("status") == "checked" && evidence.has("markAdvisory") &&
        (!evidence.optBoolean("markAdvisory") || advisory.optBoolean("advisory"))) {
        "A visual build may use saved-photo evidence only after comparing an enrolled mark."
      }
      return
    }
    check(actualBackend == "local-vision-language" && evidence.optString("model") == expectedModel) {
      "Expected $variant to use $expectedModel. The app recorded $actualBackend with ${evidence.optString("model")}."
    }
    val architecture = when (variant) {
      "C1" -> "combo"
      "A1" -> "agent"
      "A2" -> "agent-verified"
      else -> return
    }
    val handoff = checkNotNull(evidence.optJSONObject("handoff")) { "The visual and text handoff was not recorded." }
    check(handoff.optString("architecture") == architecture && handoff.optString("textModel") == "qwen3" &&
      handoff.optString("visualReply").isNotBlank() && handoff.optJSONObject("visualEvidence") != null) {
      "Expected model handoff evidence for $variant."
    }
    if (variant == "C1") return
    val agent = checkNotNull(handoff.optJSONObject("agent")) { "The selected agent tool was not recorded." }
    check(agent.optString("tool").isNotBlank() && agent.optString("plannerSource") in setOf("model", "rules") &&
      agent.has("verified") && agent.optBoolean("verified") == (variant == "A2") &&
      (variant != "A2" || agent.optString("draft").isNotBlank())) { "Incomplete agent evidence for $variant." }
  }

  private fun openReplay() {
    if (replayOpened && device.currentPackageName == app.packageName &&
      handlePlatformAnr("returning to Test Lab") == null) {
      device.pressBack()
      val replay = try {
        waitFor(10_000, "Test Lab after the previous replay", Scroll.UP) { action(replayPhotoLabel) }
      } catch (error: PlatformAnrFailure) {
        throw error
      } catch (_: IllegalStateException) {
        null
      }
      if (replay != null) {
        replay.click()
        return
      }
    }
    var retryEntryAt: Long? = null
    if (device.currentPackageName != app.packageName || action(replayPhotoLabel) == null) {
      val onXiaomi = Build.MANUFACTURER.equals("Xiaomi", ignoreCase = true)
      if (onXiaomi) {
        // HyperOS blocks launches initiated by the background instrumented app.
        launchThroughShell()
      } else {
        app.startActivity(replayLauncher().addFlags(launcherFlags))
      }
      waitFor(60_000, "Test Lab entry", Scroll.DOWN) { action(testLabEntryLabel) }.click()
      if (onXiaomi) retryEntryAt = SystemClock.elapsedRealtime() + xiaomiEntryRetryMs
    }
    waitFor(35_000, replayPhotoLabel, Scroll.UP) {
      val replay = action(replayPhotoLabel)?.takeIf { !it.visibleBounds.isEmpty }
      if (replay == null && retryEntryAt?.let { SystemClock.elapsedRealtime() >= it } == true) {
        action(testLabEntryLabel)?.takeIf { !it.visibleBounds.isEmpty }?.let { entry ->
          entry.click()
          retryEntryAt = null
        }
      }
      replay
    }.click()
    replayOpened = true
  }

  private fun replayLauncher(): Intent = checkNotNull(app.packageManager.getLaunchIntentForPackage(app.packageName)) {
    "QA launcher missing."
  }

  @Test
  fun launchThroughShell() {
    val launcher = checkNotNull(replayLauncher().component) { "QA launcher component missing." }
    val component = launcher.flattenToString()
    check(launcher.packageName == app.packageName && launcherComponent.matches(component)) { "Invalid QA launcher." }
    val output = device.executeShellCommand(
      "am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER " +
        "-f 0x${launcherFlags.toString(16)} -n $component"
    )
    check(output.lineSequence().any { it.trim() == "Status: ok" }) { "QA launcher failed: ${output.trim()}" }
  }

  private fun action(label: String): UiObject2? =
    (device.findObject(By.desc(label)) ?: device.findObject(By.text(label)))?.takeIf { it.isEnabled }

  private fun resultNode(id: String): UiObject2? =
    device.findObject(By.res(Pattern.compile("(?:[^:]+:id/)?" + Pattern.quote(id))))
      ?.takeIf { exactText(it).isNotBlank() }

  private fun exactText(node: UiObject2): String = node.text ?: node.contentDescription.orEmpty()

  private fun hasMarker(node: UiObject2, id: String): Boolean =
    node.resourceName?.substringAfter(":id/") == id

  private enum class Scroll { UP, DOWN }

  private fun frameworkAnrAction(root: AccessibilityNodeInfo, id: String, label: String): AccessibilityNodeInfo? {
    val resource = "android:id/$id"
    return (root.findAccessibilityNodeInfosByViewId(resource) + root.findAccessibilityNodeInfosByText(label))
      .firstOrNull {
        it.packageName?.toString() == "android" && it.isVisibleToUser && it.text?.toString() == label &&
          (it.viewIdResourceName == null || it.viewIdResourceName == resource)
      }
  }

  private fun handlePlatformAnr(awaiting: String): String? {
    val root = instrumentation.uiAutomation.rootInActiveWindow ?: return null
    if (root.packageName?.toString() != "android") return null
    val title = root.findAccessibilityNodeInfosByText(anrSuffix.trim()).asSequence()
      .filter { it.packageName?.toString() == "android" && it.isVisibleToUser }
      .mapNotNull { it.text?.toString()?.replace(bidiMarks, "")?.trim() }
      .firstOrNull { it.endsWith(anrSuffix) } ?: return null
    val wait = frameworkAnrAction(root, "aerr_wait", "Wait") ?: return null
    val close = frameworkAnrAction(root, "aerr_close", "Close app") ?: return null
    val dialog = JSONObject().put("title", title).put("windowPackage", "android")
      .put("awaiting", awaiting).put("atEpochMs", System.currentTimeMillis())
    val (action, control) = when (title) {
      "System UI isn't responding" -> "Wait" to wait
      "Pixel Launcher isn't responding" -> "Close app" to close
      else -> {
        platformDialogs.put(dialog.put("outcome", "left-open"))
        throw PlatformAnrFailure("Android showed “$title” while waiting for $awaiting. The dialog was left open.")
      }
    }
    val now = SystemClock.elapsedRealtime()
    if (!control.isEnabled || now < nextPlatformAnrActionAt) return title
    if (platformAnrActions >= maxPlatformAnrActions) {
      platformDialogs.put(dialog.put("action", action).put("outcome", "limit-reached"))
      throw PlatformAnrFailure("Android repeatedly showed “$title” while waiting for $awaiting. Recovery limit reached after $platformAnrActions actions.")
    }
    platformAnrActions++
    nextPlatformAnrActionAt = now + platformAnrRetryMs
    val clicked = control.performAction(AccessibilityNodeInfo.ACTION_CLICK)
    platformDialogs.put(dialog.put("action", action).put("outcome", if (clicked) "clicked" else "click-rejected"))
    return title
  }

  private fun waitFor(timeout: Long, label: String, direction: Scroll, find: () -> UiObject2?): UiObject2 {
    val deadline = SystemClock.elapsedRealtime() + timeout
    var nextScroll = SystemClock.elapsedRealtime() + 700
    var scrollCount = 0
    var visiblePlatformAnr: String? = null
    while (SystemClock.elapsedRealtime() < deadline) {
      visiblePlatformAnr = handlePlatformAnr(label)
      if (visiblePlatformAnr != null) {
        SystemClock.sleep(200)
        continue
      }
      if (device.currentPackageName == app.packageName) {
        val control = try { find()?.takeIf { !it.visibleBounds.isEmpty } } catch (_: StaleObjectException) { null }
        if (control != null) return control
        if (scrollCount < 5 && SystemClock.elapsedRealtime() >= nextScroll) {
          val x = device.displayWidth / 2
          val near = (device.displayHeight * 0.46).toInt()
          val far = (device.displayHeight * 0.79).toInt()
          if (direction == Scroll.UP) device.swipe(x, near, x, far, 16)
          else device.swipe(x, far, x, near, 16)
          scrollCount++
          nextScroll = SystemClock.elapsedRealtime() + 700
        }
      }
      SystemClock.sleep(200)
    }
    if (visiblePlatformAnr != null) {
      throw PlatformAnrFailure("Timed out waiting for $label after $timeout ms. Android still showed “$visiblePlatformAnr”.")
    }
    error("Timed out waiting for $label after $timeout ms.")
  }

  private fun capture(artifacts: ReplayArtifacts, name: String): JSONObject {
    val bitmap = checkNotNull(instrumentation.uiAutomation.takeScreenshot()) { "Screenshot was unavailable." }
    val bytes = try {
      ByteArrayOutputStream().use { out ->
        check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)) { "Could not encode screenshot." }
        out.toByteArray()
      }
    } finally {
      bitmap.recycle()
    }
    artifacts.write(name, "image/png", bytes)
    val digest = bytes.inputStream().use { hash(it, bytes.size.toLong()) }
    return JSONObject().put("path", name).put("bytes", digest.bytes).put("sha256", digest.sha256)
  }

  private fun deviceIdentity(): JSONObject = JSONObject().put("manufacturer", Build.MANUFACTURER)
    .put("model", Build.MODEL).put("device", Build.DEVICE).put("sdk", Build.VERSION.SDK_INT)
    .put("fingerprint", Build.FINGERPRINT).put("abis", JSONArray(Build.SUPPORTED_ABIS.toList()))
    .put("display", "${device.displayWidth}x${device.displayHeight}")
    .put("densityDpi", app.resources.displayMetrics.densityDpi)
    .put("availableProcessors", Runtime.getRuntime().availableProcessors())

  @Suppress("DEPRECATION")
  private fun appIdentity(): JSONObject {
    val info = app.packageManager.getPackageInfo(app.packageName, 0)
    val apk = File(checkNotNull(info.applicationInfo).sourceDir)
    val sha256 = apk.inputStream().use { hash(it, apk.length()) }.sha256
    val versionCode = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
    return JSONObject().put("packageId", app.packageName).put("versionName", info.versionName)
      .put("versionCode", versionCode).put("apkSha256", sha256)
  }
}

private class ReplayArtifacts(private val app: Context, runId: String) {
  private val relativePath = Environment.DIRECTORY_DOWNLOADS + "/archangel-replay/" + runId
  private val externalFallback = if (Build.VERSION.SDK_INT < 29) File(
    checkNotNull(app.getExternalFilesDir(null)), "archangel-replay/$runId"
  ) else null
  val directory = externalFallback?.absolutePath ?: "/sdcard/$relativePath"
  private val written = mutableMapOf<String, Uri>()

  fun writeJson(name: String, value: JSONObject) = write(name, "application/json", value.toString(2).toByteArray(Charsets.UTF_8))

  fun write(name: String, mime: String, bytes: ByteArray) {
    if (externalFallback != null) {
      check(externalFallback.isDirectory || externalFallback.mkdirs()) { "Could not create artifact directory." }
      File(externalFallback, name).writeBytes(bytes)
      return
    }
    val resolver = app.contentResolver
    val uri = written.getOrPut(name) {
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, name)
        put(MediaStore.MediaColumns.MIME_TYPE, mime)
        put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
      checkNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)) { "Could not create $name." }
    }
    checkNotNull(resolver.openOutputStream(uri, "wt")) { "Could not write $name." }.use { it.write(bytes) }
    resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
  }
}

private data class Fingerprint(val bytes: Long, val sha256: String)

private fun fingerprint(metadata: JSONObject): Fingerprint {
  val bytes = metadata.getLong("bytes")
  val sha256 = metadata.getString("sha256")
  require(bytes > 0 && sha256Pattern.matches(sha256)) { "Missing valid size and SHA-256." }
  return Fingerprint(bytes, sha256)
}

private fun copyVerified(destination: File, expected: Fingerprint, input: () -> InputStream) {
  val staging = File(destination.parentFile, destination.name + ".part")
  try {
    val actual = input().use { stream ->
      staging.outputStream().use { output -> copyAndHash(stream, output, expected.bytes) }
    }
    check(actual == expected) { "Size or SHA-256 differs for ${destination.name}." }
    check(staging.renameTo(destination)) { "Could not stage ${destination.name}." }
  } finally {
    staging.delete()
  }
}

private fun hash(input: InputStream, limit: Long): Fingerprint = copyAndHash(input, null, limit)

private fun copyAndHash(input: InputStream, output: OutputStream?, limit: Long): Fingerprint {
  val digest = MessageDigest.getInstance("SHA-256")
  val buffer = ByteArray(256 * 1024)
  var bytes = 0L
  while (true) {
    val length = input.read(buffer)
    if (length < 0) break
    bytes += length
    check(bytes <= limit) { "Replay file exceeds its permitted byte count." }
    digest.update(buffer, 0, length)
    output?.write(buffer, 0, length)
  }
  val sha256 = digest.digest().joinToString("") { "%02x".format(Locale.ROOT, it.toInt() and 0xff) }
  return Fingerprint(bytes, sha256)
}
