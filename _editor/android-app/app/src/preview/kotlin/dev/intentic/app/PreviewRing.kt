package dev.intentic.app

import android.app.Activity
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import dev.intentic.app.call.Ring
import dev.intentic.app.call.RingActivity
import dev.intentic.app.call.Ringing
import dev.intentic.app.core.CoreStart
import dev.intentic.app.core.Event
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.core.Placement
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.state.AppState

/**
 * Preview builds only. Somebody calling from sandbox acme-shop, with no sandbox and no Firebase:
 * `adb shell am start -n dev.intentic.app.bench/dev.intentic.app.PreviewRing` opens the ring over the whole screen,
 * `--es as notification` posts it as a pushed one is, named `--ei after 1000` ms later, and `--es as stop` ends it as the
 * sandbox does. `--ez named false` leaves the caller unknown, `--ei ms 30000` is how long it rings, `--ez video true` a video call.
 */
class PreviewRing : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PreviewStage.from(this)
        val app = applicationContext
        val later = Handler(Looper.getMainLooper())
        val left = intent.getIntExtra("ms", 30_000).toLong()
        val video = intent.getBooleanExtra("video", false)
        // Another call each time: one that rang here and stopped does not ring again.
        val now = System.currentTimeMillis()
        val ring = Ring("c$now", video, now + left, "${Ring.CALL}c$now", ACME.id, "/s/demo/messages/anna?call=c$now")
        val said = Ringing.Said("Anna Nowak", "Incoming call").takeIf { intent.getBooleanExtra("named", true) }
        val how = intent.getStringExtra("as") ?: "screen"
        val after = intent.getIntExtra("after", 1_000).toLong()
        // After the core's own first words, as the other previews' sandboxes are.
        CoreStart.then {
            later.postDelayed({
                AppState.apply(Event.Sandboxes(EventSandboxesInner(sandboxes = listOf(ACME), open = ACME.id)))
                when (how) {
                    "stop" -> Ringing.stopAll(app)
                    "notification" -> {
                        Ringing.begin(app, ring, left)
                        if (said != null) later.postDelayed({ Ringing.told(app, ring, said) }, after)
                    }
                    else -> startActivity(RingActivity.intent(this, ring, said, SystemClock.elapsedRealtime() + left))
                }
                finish()
            }, SETTLE_MS)
        }
    }

    private companion object {
        val ACME = SandboxRow(id = "demo", name = "acme-shop", role = "owner", asleep = false, placement = Placement.Own, shared = false, unfinished = false)
        const val SETTLE_MS = 300L
    }
}
