package dev.mygo

import android.Manifest
import android.app.Dialog
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.view.Gravity
import android.view.ViewGroup
import android.view.Window
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native Android plugin registered by MyGo (`mygo-plugin.json` id: "yunshu_mobile").
 * Provides CameraX + MLKit QR scanning and atomic widget_snapshot.json publishing + Glance reload.
 */
class YunshuMobilePlugin : MyGoPlugin {
    private val analysisExecutor = Executors.newSingleThreadExecutor()

    override fun call(method: String, args: JSONObject, reply: PluginReply) {
        when (method) {
            "scanQRCode" -> scanQRCode(reply)
            "writeWidgetSnapshot" -> writeWidgetSnapshot(args, reply)
            "installApk" -> ApkUpdateInstaller.install(args, reply)
            else -> reply.failure(PluginFailure("NoMethod", "unsupported method: $method"))
        }
    }

    private fun scanQRCode(reply: PluginReply) {
        val ctx = PluginHost.context
        val hasPerm = ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
        if (hasPerm) {
            presentScannerDialog(reply)
            return
        }
        PluginHost.requestPermissions(arrayOf(Manifest.permission.CAMERA)) { granted ->
            if (granted[Manifest.permission.CAMERA] == true) {
                presentScannerDialog(reply)
            } else {
                reply.failure(PluginFailure("CameraDenied", "未授予相机权限，请在系统设置中允许云枢使用相机"))
            }
        }
    }

    private fun presentScannerDialog(reply: PluginReply) {
        val activity = PluginHost.activity
        if (activity == null) {
            reply.failure(PluginFailure("NoActivity", "当前没有活跃的前台 Activity"))
            return
        }
        val lifecycleOwner = activity as? LifecycleOwner
        if (lifecycleOwner == null) {
            reply.failure(PluginFailure("UnsupportedActivity", "宿主 Activity 不支持 CameraX LifecycleOwner"))
            return
        }

        val completed = AtomicBoolean(false)
        fun completeSuccess(rawText: String, cancelled: Boolean) {
            if (!completed.compareAndSet(false, true)) return
            reply.success(
                JSONObject()
                    .put("raw_text", rawText)
                    .put("format", "qr")
                    .put("cancelled", cancelled)
            )
        }

        fun completeFailure(code: String, msg: String) {
            if (!completed.compareAndSet(false, true)) return
            reply.failure(PluginFailure(code, msg))
        }

        val dialog = Dialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.window?.setBackgroundDrawable(ColorDrawable(Color.BLACK))

        val root = FrameLayout(activity).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.BLACK)
        }

        val previewView = PreviewView(activity).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }
        root.addView(previewView)

        var boundCamera: Camera? = null
        var torchOn = false

        val topBar = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(32, 64, 32, 24)
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP
            )
        }

        val cancelBtn = Button(activity).apply {
            text = "取消"
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.argb(128, 0, 0, 0))
            setOnClickListener {
                dialog.dismiss()
                completeSuccess("", true)
            }
        }
        val spacer = TextView(activity).apply {
            text = "扫描云枢配对二维码"
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val torchBtn = Button(activity).apply {
            text = "手电筒"
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.argb(128, 0, 0, 0))
            setOnClickListener {
                val cam = boundCamera ?: return@setOnClickListener
                if (cam.cameraInfo.hasFlashUnit()) {
                    torchOn = !torchOn
                    cam.cameraControl.enableTorch(torchOn)
                    text = if (torchOn) "关闭灯" else "手电筒"
                }
            }
        }

        topBar.addView(cancelBtn)
        topBar.addView(spacer)
        topBar.addView(torchBtn)
        root.addView(topBar)

        dialog.setContentView(root)
        dialog.setOnCancelListener { completeSuccess("", true) }

        val scannerOptions = BarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .build()
        val scanner = BarcodeScanning.getClient(scannerOptions)
        val providerFuture = ProcessCameraProvider.getInstance(activity)

        var cameraProvider: ProcessCameraProvider? = null
        dialog.setOnDismissListener {
            try {
                cameraProvider?.unbindAll()
            } catch (_: Exception) {
            }
            scanner.close()
        }

        providerFuture.addListener({
            try {
                val provider = providerFuture.get()
                cameraProvider = provider

                val preview = Preview.Builder().build().also {
                    it.setSurfaceProvider(previewView.surfaceProvider)
                }
                val analysis = ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()

                analysis.setAnalyzer(analysisExecutor) { imageProxy: ImageProxy ->
                    val mediaImage = imageProxy.image
                    if (mediaImage == null || completed.get()) {
                        imageProxy.close()
                        return@setAnalyzer
                    }
                    val input = InputImage.fromMediaImage(mediaImage, imageProxy.imageInfo.rotationDegrees)
                    scanner.process(input)
                        .addOnSuccessListener { barcodes ->
                            val raw = barcodes.firstOrNull()?.rawValue
                            if (!raw.isNullOrBlank() && completed.compareAndSet(false, true)) {
                                activity.runOnUiThread {
                                    dialog.dismiss()
                                    reply.success(
                                        JSONObject()
                                            .put("raw_text", raw)
                                            .put("format", "qr")
                                            .put("cancelled", false)
                                    )
                                }
                            }
                        }
                        .addOnCompleteListener {
                            imageProxy.close()
                        }
                }

                provider.unbindAll()
                boundCamera = provider.bindToLifecycle(
                    lifecycleOwner,
                    CameraSelector.DEFAULT_BACK_CAMERA,
                    preview,
                    analysis
                )
            } catch (e: Exception) {
                dialog.dismiss()
                completeFailure("CameraError", e.message ?: e.toString())
            }
        }, ContextCompat.getMainExecutor(activity))

        dialog.show()
    }

    private fun writeWidgetSnapshot(args: JSONObject, reply: PluginReply) {
        val rawJson = args.optString("json", "")
        if (rawJson.isBlank()) {
            reply.failure(PluginFailure("InvalidArgument", "missing json payload"))
            return
        }
        Thread {
            try {
                val ctx = PluginHost.context
                val dir = File(ctx.filesDir, "widgets").apply { mkdirs() }
                val target = File(dir, "widget_snapshot.json")
                val tmp = File(dir, ".widget_snapshot-${System.nanoTime()}.tmp")

                FileOutputStream(tmp).use { out ->
                    out.write(rawJson.toByteArray(Charsets.UTF_8))
                    out.fd.sync()
                }
                if (!tmp.renameTo(target)) {
                    tmp.copyTo(target, overwrite = true)
                    tmp.delete()
                }

                val reloaded = invokeWidgetUpdater(ctx)
                reply.success(
                    JSONObject()
                        .put("written_path", target.absolutePath)
                        .put("reloaded_widgets", reloaded)
                        .put("mode", "android_files_dir")
                )
            } catch (e: Exception) {
                reply.failure(PluginFailure("WriteFailed", e.message ?: e.toString()))
            }
        }.start()
    }

    private fun invokeWidgetUpdater(ctx: Context): Boolean {
        return try {
            val clazz = Class.forName("app.yunshu.widgets.YunshuWidgetUpdater")
            val instance = clazz.getField("INSTANCE").get(null)
            val method = clazz.getMethod("reloadAll", Context::class.java)
            method.invoke(instance, ctx)
            true
        } catch (_: Throwable) {
            false
        }
    }
}
