package dev.intentic.app.web

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.webkit.PermissionRequest
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import dev.intentic.app.call.OnCall

/**
 * The page asking for the microphone and the camera (a call, 2026-12-27). Only the web editor itself is answered: the
 * sandbox's own apps are pages here too, in frames under Browsers, and anything they ask is refused, as everything was
 * before calls. What this phone has not let the app use yet is asked for then, over the page; the page gets all it asked
 * for or nothing, as WebView takes no part of an answer. Main thread.
 */
internal class MediaAccess(private val origin: String) {
    private class Asked(val request: PermissionRequest, val permissions: List<String>)

    private val waiting = ArrayDeque<Asked>()
    private var asking: Asked? = null

    fun ask(request: PermissionRequest) {
        val permissions = needed(origin, request.origin?.toString().orEmpty(), request.resources.orEmpty().toList()) ?: return request.deny()
        waiting += Asked(request, permissions)
        next()
    }

    /** The page wants it no more: an answer would be to nobody. */
    fun forget(request: PermissionRequest) {
        waiting.removeAll { it.request === request }
        if (asking?.request === request) asking = null
    }

    // One of Android's questions at a time: a second while one is up is answered "no" by itself.
    private var open = false

    private fun next() {
        while (!open) {
            val asked = waiting.removeFirstOrNull() ?: return
            val activity = WebHost.screen?.activity
            when {
                activity != null && held(activity, asked.permissions) -> asked.request.grant(asked.request.resources)
                activity == null || !activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) -> asked.request.deny()
                else -> question(activity, asked)
            }
        }
    }

    private fun question(activity: androidx.activity.ComponentActivity, asked: Asked) {
        open = true
        asking = asked
        var launcher: ActivityResultLauncher<Array<String>>? = null
        val gone = object : DefaultLifecycleObserver {
            override fun onDestroy(owner: LifecycleOwner) = answered(activity, launcher, this)
        }
        launcher = activity.activityResultRegistry.register(KEY, ActivityResultContracts.RequestMultiplePermissions()) { answered(activity, launcher, gone) }
        activity.lifecycle.addObserver(gone)
        launcher.launch(asked.permissions.toTypedArray())
    }

    private fun answered(activity: androidx.activity.ComponentActivity, launcher: ActivityResultLauncher<Array<String>>?, gone: DefaultLifecycleObserver) {
        launcher?.unregister()
        activity.lifecycle.removeObserver(gone)
        open = false
        val asked = asking
        asking = null
        OnCall.allowed()
        if (asked != null) if (held(activity, asked.permissions)) asked.request.grant(asked.request.resources) else asked.request.deny()
        next()
    }

    companion object {
        private const val KEY = "dev.intentic.app.web.media"

        private val PERMISSIONS = mapOf(
            PermissionRequest.RESOURCE_AUDIO_CAPTURE to Manifest.permission.RECORD_AUDIO,
            PermissionRequest.RESOURCE_VIDEO_CAPTURE to Manifest.permission.CAMERA,
        )

        /** What Android must have let the app use for [asker], a frame of the page, to have [resources]; null refuses it. */
        internal fun needed(origin: String, asker: String, resources: List<String>): List<String>? {
            // Android writes an origin with a slash after it.
            if (asker.removeSuffix("/") != origin || resources.isEmpty()) return null
            return resources.map { PERMISSIONS[it] ?: return null }
        }

        private fun held(context: Context, permissions: List<String>) =
            permissions.all { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }
    }
}
