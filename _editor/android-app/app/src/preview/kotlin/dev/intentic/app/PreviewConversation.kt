package dev.intentic.app

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.util.Log
import dev.intentic.app.conversation.Catalog
import dev.intentic.app.conversation.ConversationActivity
import dev.intentic.app.core.AccountChoice
import dev.intentic.app.core.ModelChoice
import dev.intentic.app.core.ModelProvider
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestFixtureAsksInner
import dev.intentic.app.core.RequestOpenFixtureInner
import dev.intentic.app.core.RequestOpenSpecimenInner

/**
 * Debug builds only. The conversation screen over the spike's fixture (`_editor/android-native/fixture`), which the
 * core opens and streams itself (OpenFixture), so no sandbox or sign-in is needed. It takes the spike bench's extras
 * and says `SPIKE_READY` as the spike's arms do, so the bench can measure the real app as one more arm:
 * `adb shell am start -S -W -n dev.intentic.app/.PreviewConversation --ei rows 2000 --ez stream true`. With
 * `--ez asks true` the fixture also waits on a card of each kind a person answers, for the dock over the composer.
 *
 * With `--ez specimen true` it shows the core's specimen instead (`_editor/mobile-core/fixtures/specimen.json`): one of
 * every kind of row a transcript has, to look at in light and dark.
 */
class PreviewConversation : ConversationActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        if (!intent.hasExtra(EXTRA_AGENT)) intent.putExtra(EXTRA_AGENT, FIXTURE_AGENT)
        // `--ez new true`: a new conversation's composer, with its opening choices, over no rows.
        if (intent.getBooleanExtra("new", false)) intent.removeExtra(EXTRA_AGENT)
        // No sandbox answers here, so the composer's model picker reads this list instead.
        if (Catalog.providers.isEmpty()) Catalog.providers = MODELS
        super.onCreate(savedInstanceState)
    }

    override fun open(agent: String) {
        if (intent.getBooleanExtra("specimen", false)) {
            val specimen = assets.open(SPECIMEN).use { it.readBytes().decodeToString() }
            Calls.send(Request.OpenSpecimen(RequestOpenSpecimenInner(agent = agent, json = specimen))) { outcome ->
                if (outcome is Outcome.Failed) Log.e(TAG, "the specimen did not open: ${outcome.content.message}")
            }
            return
        }
        val json = assets.open(FIXTURE).use { it.readBytes().decodeToString() }
        val stream = intent.getBooleanExtra("stream", false)
        val request = RequestOpenFixtureInner(
            agent = agent,
            json = json,
            rows = intent.getIntExtra("rows", 2000).toUInt(),
            streamMs = if (stream) intent.getIntExtra("streamMs", 10_000).toUInt() else 0u,
            streamDelayMs = intent.getIntExtra("streamDelayMs", 1_500).toUInt(),
        )
        Calls.send(Request.OpenFixture(request)) { outcome ->
            if (outcome is Outcome.Failed) Log.e(TAG, "the fixture did not open: ${outcome.content.message}")
            else if (intent.getBooleanExtra("asks", false)) Calls.send(Request.FixtureAsks(RequestFixtureAsksInner(agent)))
        }
    }

    // The spike's start rule (_editor/android-native, ConversationActivity.reportWhenDrawn): process start to the first
    // frame with rows, read as the spike reads it, first thing after that frame.
    override fun rowsDrawn(count: Int) {
        super.rowsDrawn(count)
        Handler(Looper.getMainLooper()).postAtFrontOfQueue {
            Log.i(TAG, "SPIKE_READY arm=app rows=$count ms=${SystemClock.uptimeMillis() - Process.getStartUptimeMillis()}")
        }
    }

    private companion object {
        const val TAG = "Spike"
        const val FIXTURE = "soft-deletes.json"
        const val SPECIMEN = "specimen.json"
        const val FIXTURE_AGENT = "fixture"
        val MODELS = listOf(
            ModelProvider(
                id = "claude",
                label = "Claude Code",
                runnable = true,
                defaultModel = "claude-opus-4-5",
                models = listOf(
                    ModelChoice("claude-opus-4-5", "Opus 4.5", "Hard problems, long tasks", reasoning = true, fast = false, efforts = emptyList()),
                    ModelChoice("claude-sonnet-4-5", "Sonnet 4.5", "Everyday coding", reasoning = true, fast = false, efforts = emptyList()),
                    ModelChoice("claude-haiku-4-5", "Haiku 4.5", "Quick edits", reasoning = false, fast = true, efforts = emptyList()),
                ),
                accounts = listOf(
                    AccountChoice("work", "Work", "work@example.com", used = 0.35, needsSignIn = false),
                    AccountChoice("home", "Home", "home@example.com", used = 1.0, resetsAt = (System.currentTimeMillis() + 3 * 60 * 60 * 1000L).toDouble(), needsSignIn = false),
                ),
            ),
            ModelProvider(
                id = "codex",
                label = "Codex",
                runnable = true,
                defaultModel = "gpt-5",
                models = listOf(ModelChoice("gpt-5", "GPT-5", null, reasoning = true, fast = false, efforts = listOf("minimal", "low", "medium", "high"))),
                accounts = emptyList(),
            ),
        )
    }
}
