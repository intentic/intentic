package dev.intentic.app.web

import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Color
import android.view.OrientationEventListener
import android.view.View
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

/**
 * What the page fills the screen with (a video, a slide show, a drawing), over the whole window of the screen showing the
 * page: without this a WebView refuses `requestFullscreen`. The system's bars go until a swipe from the edge, a wide
 * picture turns the phone, and Back comes back to the page.
 */
internal class FullScreen(private val activity: ComponentActivity, private val view: View, private val callback: WebChromeClient.CustomViewCallback) {
    private val upright = activity.resources.configuration.orientation == Configuration.ORIENTATION_PORTRAIT
    // Which way the phone is held, in degrees; unknown while it lies flat.
    private var tilt = OrientationEventListener.ORIENTATION_UNKNOWN
    private val sense = object : OrientationEventListener(activity) {
        override fun onOrientationChanged(degrees: Int) {
            tilt = degrees
        }
    }
    private val holder = FrameLayout(activity).apply {
        setBackgroundColor(Color.BLACK)
        // The page is under it, and a tap beside the picture is not for it.
        isClickable = true
        addView(view, match())
    }
    private val back = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() = leave()
    }

    init {
        (activity.window.decorView as ViewGroup).addView(holder, match())
        bars().apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsetsCompat.Type.systemBars())
        }
        activity.onBackPressedDispatcher.addCallback(activity, back)
    }

    /** A wide picture lies along the phone's long side, either way up, whether or not the phone turns by itself. */
    fun turn(wide: Boolean) {
        if (holder.parent == null || !wide) return
        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        sense.enable()
    }

    /** Tells the page it is out, and the page lets go of the screen (WebChrome.onHideCustomView). */
    fun leave() = callback.onCustomViewHidden()

    fun close() {
        back.remove()
        holder.removeAllViews()
        (holder.parent as? ViewGroup)?.removeView(holder)
        bars().show(WindowInsetsCompat.Type.systemBars())
        sense.disable()
        turnBack()
    }

    // Upright again, as the page was before, unless the phone is still held on its side. Left to turn itself, a phone lying
    // on a table stays the way the video turned it.
    private fun turnBack() {
        if (activity.requestedOrientation != ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE) return
        if (!upright || tilt in 60..120 || tilt in 240..300) {
            activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            return
        }
        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        activity.window.decorView.postDelayed({
            if (activity.requestedOrientation == ActivityInfo.SCREEN_ORIENTATION_PORTRAIT) {
                activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }, TURN_MS)
    }

    private fun bars() = WindowCompat.getInsetsController(activity.window, holder)

    private fun match() = FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)

    private companion object {
        // Longer than the system takes to turn the screen.
        const val TURN_MS = 1_000L
    }
}
