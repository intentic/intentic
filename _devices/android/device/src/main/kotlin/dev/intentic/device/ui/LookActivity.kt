package dev.intentic.device.ui

import android.content.Context
import android.os.Build
import android.os.Bundle
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import dev.intentic.device.Graph

/** A screen of the phone's own, in the look of the app that carries it ([Look]): its day or night, and drawn again when that changes. */
abstract class LookActivity : AppCompatActivity() {
    private var madeIn = 0

    override fun attachBaseContext(base: Context) {
        Graph.host.look.night?.let { delegate.localNightMode = if (it) AppCompatDelegate.MODE_NIGHT_YES else AppCompatDelegate.MODE_NIGHT_NO }
        super.attachBaseContext(base)
        Graph.host.look.dress(this, base.resources.configuration)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // A watch keeps its own black screen, edge to edge as it is.
        if (!Graph.watch) {
            enableEdgeToEdge()
            if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
        }
        super.onCreate(savedInstanceState)
        madeIn = Graph.host.look.made
        Graph.host.look.ground(this)
    }

    override fun onResume() {
        super.onResume()
        if (madeIn != Graph.host.look.made) recreate()
    }
}
