package dev.intentic.app.call

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import dev.intentic.app.R
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Looks
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.padForBars

/**
 * A call ringing over the whole screen, the lock screen too: who calls, Decline and Answer, and nothing of the workspace.
 * The call itself is the web screen's, which shows a person's whole sandbox, so Answer asks for the phone's lock first.
 * A task of its own: closing it leads back to the lock screen, never into the app.
 */
class RingActivity : ComponentActivity() {
    private val main = Handler(Looper.getMainLooper())
    private val over = Runnable(::finish)
    private var ring: Ring? = null

    /** The ring this is the screen of. */
    val tag: String? get() = ring?.tag

    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        Looks.apply(this, base.resources.configuration)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        overLock()
        show(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        show(intent)
    }

    override fun onDestroy() {
        main.removeCallbacks(over)
        if (Ringing.screen === this) Ringing.screen = null
        super.onDestroy()
    }

    fun say(said: Ringing.Said) {
        ring?.let { draw(it, said.name, said.line) }
    }

    private fun show(intent: Intent) {
        val ring = Ring.of(intent)
        val left = intent.getLongExtra(ENDS, 0) - SystemClock.elapsedRealtime()
        if (ring == null || left <= 0 || Ringing.isOver(ring.tag)) return finish()
        this.ring = ring
        Ringing.screen = this
        main.removeCallbacks(over)
        main.postDelayed(over, left)
        draw(ring, intent.getStringExtra(NAME), intent.getStringExtra(LINE))
    }

    private fun draw(ring: Ring, said: String?, how: String?) {
        val ui = Ui(this)
        val sandbox = AppState.snapshot.sandboxes.firstOrNull { it.id == ring.sandbox }?.name
        val name = ui.text(said ?: sandbox ?: getString(R.string.app_name), Ui.Type.DISPLAY).apply { gravity = Gravity.CENTER_HORIZONTAL }
        val line = ui.text(how ?: getString(Ringing.INCOMING), Ui.Type.LEAD, R.color.muted).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(0, ui.dp(8), 0, 0)
        }
        val who = ui.column(name, line)
        // Named under them once they are not it already.
        if (said != null && sandbox != null) who.addView(ui.text(sandbox, Ui.Type.META, R.color.muted).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(0, ui.dp(8), 0, 0)
        })
        val presses = ui.row(
            half(ui.button(getString(androidx.core.R.string.call_notification_decline_action), Ui.Tier.BORING, wide = true) { decline(ring) }),
            half(ui.button(getString(androidx.core.R.string.call_notification_answer_action), Ui.Tier.ACCENT, wide = true) { answer(ring) }).apply {
                (layoutParams as LinearLayout.LayoutParams).marginStart = ui.dp(12)
            },
        )
        ui.ground(this)
        setContentView(ui.column().apply {
            addView(View(context), LinearLayout.LayoutParams(0, 0, 2f))
            addView(who, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
            addView(View(context), LinearLayout.LayoutParams(0, 0, 3f))
            addView(presses, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
            setPadding(ui.dp(24), ui.dp(24), ui.dp(24), ui.dp(24))
            padForBars()
        })
    }

    private fun half(press: View) = press.apply { layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f) }

    private fun decline(ring: Ring) {
        sendBroadcast(ring.into(Intent(this, DeclineReceiver::class.java)))
        finish()
    }

    private fun answer(ring: Ring) {
        Ringing.hush(this, ring.tag)
        val open = {
            startActivity(ring.answer(this))
            finish()
        }
        val lock = getSystemService(KeyguardManager::class.java)
        if (lock?.isKeyguardLocked != true) return open()
        // Turned down, or the wrong finger: the two presses stay, for as long as the call rings.
        lock.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = open()
        })
    }

    private fun overLock() {
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
    }

    companion object {
        private const val NAME = "dev.intentic.app.call.name"
        private const val LINE = "dev.intentic.app.call.line"
        private const val ENDS = "dev.intentic.app.call.ends"

        /** The screen of [ring], which stops ringing at [ends] (`elapsedRealtime`, so a process begun since reads it alike). */
        fun intent(context: Context, ring: Ring, said: Ringing.Said?, ends: Long): Intent =
            ring.into(Intent(context, RingActivity::class.java))
                .putExtra(NAME, said?.name)
                .putExtra(LINE, said?.line)
                .putExtra(ENDS, ends)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)
    }
}
