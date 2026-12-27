package dev.intentic.device.platform

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build

/** Whose key this installed app is signed with. Android replaces an app only with one signed by the same key. */
object Signer {
    /** This installed app's signing certificate, or null when it cannot be read. */
    @Suppress("DEPRECATION") // GET_SIGNATURES is the only way before API 28; the app signs with one key.
    fun certificate(context: Context): ByteArray? {
        val packages = context.packageManager
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                packages.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
                    .signingInfo?.apkContentsSigners?.firstOrNull()?.toByteArray()
            } else {
                packages.getPackageInfo(context.packageName, PackageManager.GET_SIGNATURES).signatures?.firstOrNull()?.toByteArray()
            }
        } catch (error: PackageManager.NameNotFoundException) {
            null
        }
    }
}
