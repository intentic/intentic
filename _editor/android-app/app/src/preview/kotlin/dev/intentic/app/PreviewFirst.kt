package dev.intentic.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import dev.intentic.app.core.BarCounts
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Event
import dev.intentic.app.core.EventBoardInner
import dev.intentic.app.core.EventCountsInner
import dev.intentic.app.core.EventLinkInner
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.core.EventSessionInner
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.OutcomeFailedInner
import dev.intentic.app.core.Placement
import dev.intentic.app.core.Request
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SessionState
import dev.intentic.app.core.SessionStateSignedInInner
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Looks
import dev.intentic.app.ui.MainActivity
import dev.intentic.app.web.WebHost

/**
 * Debug builds only: the first run, with the core stood in for, so nothing reaches the network.
 * `adb shell am start -n dev.intentic.app.debug/dev.intentic.app.PreviewFirst --es state <state>`:
 * `signin` nobody is signed in, `ended` a session that ended by itself, `none` an account with no sandbox, `unfinished`
 * one whose only setup was never finished, `unread` one whose sandboxes could not be read (asked again, it fails twice,
 * then says there are none). Signing in by a code works: any code is taken, except 000000 (not the one mailed) and
 * 999999 (nobody answers). `--ez made true` has the next look at the sandboxes find one; `--es theme` and `--es web` as
 * in PreviewBoard.
 */
class PreviewFirst : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        intent.getStringExtra("theme")?.let { Looks.choose(it, null) }
        intent.getStringExtra("web")?.let {
            WebHost.base = it
            WebHost.sessionless = true
            WebHost.heard = { message -> Log.i("WebBridge", message) }
        }
        made = intent.getBooleanExtra("made", false)
        failures = 2
        Calls.preview = ::answer
        // After the core's first word, which would otherwise come after the fixture.
        var shown = false
        var watch: AutoCloseable? = null
        watch = AppState.watch { snapshot ->
            if (snapshot.session == null || shown) return@watch
            shown = true
            Handler(Looper.getMainLooper()).post {
                watch?.close()
                show(intent.getStringExtra("state") ?: "signin")
            }
        }
    }

    private fun show(state: String) {
        when (state) {
            "signin" -> say(OUT)
            "ended" -> say(IN, OUT)
            "none" -> say(OUT, IN, listed())
            "unfinished" -> say(OUT, IN, listed(row("side-project", unfinished = true)))
            "unread" -> say(OUT, IN, Event.Sandboxes(EventSandboxesInner(sandboxes = emptyList(), unread = true)))
        }
        startActivity(Intent(this, MainActivity::class.java))
        finish()
    }

    private companion object {
        const val EMAIL = "ada@example.com"
        val OUT = Event.Session(EventSessionInner(SessionState.SignedOut))
        val IN = Event.Session(EventSessionInner(SessionState.SignedIn(SessionStateSignedInInner(EMAIL))))
        var made = false
        var failures = 0

        fun say(vararg events: Event) = events.forEach(AppState::apply)

        fun row(name: String, unfinished: Boolean = false) =
            SandboxRow(id = "sb-$name", name = name, role = "owner", asleep = false, placement = Placement.Cloud, shared = false, unfinished = unfinished)

        fun listed(vararg rows: SandboxRow, open: String? = null) = Event.Sandboxes(EventSandboxesInner(sandboxes = rows.toList(), open = open))

        fun failed(code: String?) = Outcome.Failed(OutcomeFailedInner("the preview says so", code))

        // What the core would answer, and say before it does.
        fun answer(request: Request): Outcome? =
            when (request) {
                is Request.SendEmailCode, is Request.OpenSandbox, is Request.WatchSandboxes -> Outcome.Done
                is Request.SignInWithEmailCode -> when (request.content.code) {
                    "000000" -> failed("INVALID_OTP")
                    "999999" -> failed("NO_CONNECTION")
                    else -> Outcome.Done.also { Handler(Looper.getMainLooper()).postDelayed({ say(IN, listed()) }, 1_200) }
                }
                is Request.RefreshSandboxes -> when {
                    AppState.snapshot.unread && failures-- > 0 -> failed("NO_CONNECTION")
                    made -> Outcome.Done.also { say(listed(row("acme-shop"), open = "sb-acme-shop"), *opened("sb-acme-shop")) }
                    AppState.snapshot.unread -> Outcome.Done.also { say(listed()) }
                    else -> Outcome.Done
                }
                is Request.SignOut -> Outcome.Done.also { say(OUT) }
                else -> null
            }

        fun opened(id: String): Array<Event> = arrayOf(
            Event.Board(EventBoardInner(sandbox = id, cards = emptyList())),
            Event.Counts(EventCountsInner(id, BarCounts(agents = 0u, workspace = 0u, messages = 0u, running = false, more = 0u, needs = emptyList()))),
            Event.Link(EventLinkInner(id, LinkState.Live)),
        )
    }
}
