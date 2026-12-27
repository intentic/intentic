package dev.intentic.device.remote

import android.app.Activity
import android.app.KeyguardManager
import android.os.Build
import android.os.Bundle
import android.view.WindowManager

/**
 * Turns the screen on for somebody using this phone from the sandbox's editor, and brings up the lock screen's own way in.
 * It shows nothing and goes away at once; a PIN is still a PIN, typed or tapped by whoever is there.
 */
class WakeActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        (getSystemService(KEYGUARD_SERVICE) as KeyguardManager).requestDismissKeyguard(this, null)
        window.decorView.postDelayed(::finish, SHOWN_MS)
    }

    private companion object {
        const val SHOWN_MS = 1_000L
    }
}
