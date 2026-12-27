package dev.mygo

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest

/**
 * Dedicated FileProvider subclass so Yunshu's APK updater does not collide with
 * MyGo's built-in androidx.core.content.FileProvider during Android Manifest merging.
 */
class YunshuUpdateFileProvider : FileProvider()

/**
 * Verifies a Go-downloaded, Ed25519-validated APK on Android (SHA-256 + signing certificate pinning)
 * and hands it off to Android PackageInstaller via FileProvider.
 */
object ApkUpdateInstaller {
    fun install(args: JSONObject, reply: PluginReply) {
        val ctx = PluginHost.context
        val apkPath = args.optString("apk_path", "").trim()
        val expectedSha256 = args.optString("expected_sha256", "").trim().lowercase()
        val expectedCertSha256 = args.optString("expected_cert_sha256", "").trim().lowercase()

        if (apkPath.isEmpty()) {
            reply.failure(PluginFailure("InvalidArgument", "apk_path is required"))
            return
        }
        val apkFile = File(apkPath)
        if (!apkFile.isFile || !apkFile.canRead()) {
            reply.failure(PluginFailure("FileNotFound", "找不到已下载的安装包文件: $apkPath"))
            return
        }

        try {
            if (expectedSha256.isNotEmpty()) {
                val gotSha = sha256File(apkFile)
                if (gotSha != expectedSha256) {
                    reply.failure(PluginFailure("DigestMismatch", "APK 文件哈希校验不匹配，已中止安装"))
                    return
                }
            }

            val apkCerts = readApkSigningCertSha256(ctx, apkFile.absolutePath)
            val currentCerts = readInstalledSigningCertSha256(ctx)
            if (currentCerts.isNotEmpty() && apkCerts.isNotEmpty() && currentCerts.intersect(apkCerts).isEmpty()) {
                reply.failure(PluginFailure("CertMismatch", "新版 APK 签名证书与当前已安装应用不一致，已拒绝安装"))
                return
            }
            if (expectedCertSha256.isNotEmpty() && !apkCerts.contains(expectedCertSha256)) {
                reply.failure(PluginFailure("CertPinMismatch", "新版 APK 签名证书指纹与清单声明不一致，已拒绝安装"))
                return
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.packageManager.canRequestPackageInstalls()) {
                val permIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${ctx.packageName}")
                ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                ctx.startActivity(permIntent)
                reply.success(
                    JSONObject()
                        .put("launched", false)
                        .put("needs_permission", true)
                        .put("message", "请在系统设置中开启“允许安装来自此来源的应用”，开启后返回重试")
                )
                return
            }

            val authority = "${ctx.packageName}.yunshu.fileprovider"
            val contentUri = FileProvider.getUriForFile(ctx, authority, apkFile)
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(contentUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            ctx.startActivity(installIntent)
            reply.success(
                JSONObject()
                    .put("launched", true)
                    .put("needs_permission", false)
                    .put("message", "已唤起系统安装器进行升级")
            )
        } catch (e: Exception) {
            reply.failure(PluginFailure("InstallFailed", e.message ?: "唤起系统安装器失败"))
        }
    }

    private fun sha256File(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    @Suppress("DEPRECATION")
    private fun readInstalledSigningCertSha256(ctx: Context): Set<String> {
        val pm = ctx.packageManager
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val pi = pm.getPackageInfo(ctx.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
            val signers = pi.signingInfo?.apkContentsSigners ?: emptyArray()
            signers.map { sha256Bytes(it.toByteArray()) }.toSet()
        } else {
            val pi = pm.getPackageInfo(ctx.packageName, PackageManager.GET_SIGNATURES)
            val sigs = pi.signatures ?: emptyArray()
            sigs.map { sha256Bytes(it.toByteArray()) }.toSet()
        }
    }

    @Suppress("DEPRECATION")
    private fun readApkSigningCertSha256(ctx: Context, apkPath: String): Set<String> {
        val pm = ctx.packageManager
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val pi = pm.getPackageArchiveInfo(apkPath, PackageManager.GET_SIGNING_CERTIFICATES) ?: return emptySet()
            val signers = pi.signingInfo?.apkContentsSigners ?: emptyArray()
            signers.map { sha256Bytes(it.toByteArray()) }.toSet()
        } else {
            val pi = pm.getPackageArchiveInfo(apkPath, PackageManager.GET_SIGNATURES) ?: return emptySet()
            val sigs = pi.signatures ?: emptyArray()
            sigs.map { sha256Bytes(it.toByteArray()) }.toSet()
        }
    }

    private fun sha256Bytes(raw: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(raw)
        return digest.joinToString("") { "%02x".format(it) }
    }
}
