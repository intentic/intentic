package dev.intentic.app

import dev.intentic.app.core.AccountChoice
import dev.intentic.app.core.AccountStanding
import dev.intentic.app.core.AccountUsage
import dev.intentic.app.core.DraftCard
import dev.intentic.app.core.DraftWords
import dev.intentic.app.core.Event
import dev.intentic.app.core.EventDraftsInner
import dev.intentic.app.core.EventUsageInner
import dev.intentic.app.core.LoopChoice
import dev.intentic.app.core.ModelChoice
import dev.intentic.app.core.ModelProvider
import dev.intentic.app.core.PlanLimit
import dev.intentic.app.core.ProviderUsage
import dev.intentic.app.state.AppState

/**
 * What the previews' sandbox can run and what its accounts have left, everybody in it made up: Claude on three
 * subscriptions, one of them signed out, and an API key; Codex nearly out of its week; Google with a limit for each
 * family; Kimi with nothing left; and an account whose plan publishes nothing.
 */
object PreviewModels {
    private const val HOUR = 3_600_000.0
    private const val DAY = 24 * HOUR

    /** Claude's sign-in ladder, Low to Max (`effortScale.ts`). */
    val CLAUDE_LADDER = listOf("low", "medium", "high", "xhigh", "max")
    private val LADDER = listOf("low", "medium", "high", "xhigh")

    private fun model(id: String, label: String, family: String, version: String, description: String? = null, older: Boolean = false, fast: Boolean = false, efforts: List<String> = emptyList()) =
        ModelChoice(id = id, label = label, family = family, version = version, older = older, description = description, reasoning = true, fast = fast, efforts = efforts, thinking = id.startsWith("claude-haiku") || older)

    private val claude = listOf(
        model("claude-opus-5-6", "Opus 5.6", "claude-opus", "5.6", "Hard problems, long tasks"),
        model("claude-sonnet-5-6", "Sonnet 5.6", "claude-sonnet", "5.6", "Everyday coding"),
        model("claude-haiku-5", "Haiku 5", "claude-haiku", "5", "Quick edits", fast = true, efforts = listOf("low", "medium", "high")),
        model("claude-opus-5-5", "Opus 5.5", "claude-opus", "5.5", older = true),
        model("claude-opus-5-1", "Opus 5.1", "claude-opus", "5.1", older = true),
        model("claude-sonnet-5-5", "Sonnet 5.5", "claude-sonnet", "5.5", older = true),
        model("claude-sonnet-5", "Sonnet 5", "claude-sonnet", "5", older = true),
        model("claude-haiku-4-5", "Haiku 4.5", "claude-haiku", "4.5", older = true, fast = true),
    )

    /** The sandbox starts Claude on the first model its catalog lists, which is the newest and not the strongest. */
    val PROVIDERS = listOf(
        ModelProvider(
            id = "claude", label = "Claude Code", runnable = true, defaultModel = "claude-sonnet-5-6", models = claude,
            accounts = listOf(
                AccountChoice("studio", "studio@acme.example", "studio@acme.example", used = 0.38, needsSignIn = false),
                AccountChoice("work", "work@acme.example", "work@acme.example", used = 1.0, needsSignIn = false),
                AccountChoice("lab", "lab@acme.example", "lab@acme.example", needsSignIn = true),
            ),
            mark = "claude", ladder = CLAUDE_LADDER, loops = listOf(LoopChoice("native", "Claude Code", fast = true)),
        ),
        ModelProvider(
            id = "codex", label = "Codex", runnable = true, defaultModel = "gpt-6-codex",
            models = listOf(
                model("gpt-6-codex", "GPT-6 Codex", "gpt-codex", "6", "Agentic coding"),
                model("gpt-6-mini", "GPT-6 Mini", "gpt-mini", "6", "Small and quick", fast = true),
                model("gpt-5.5-codex", "GPT-5.5 Codex", "gpt-codex", "5.5", older = true),
            ),
            accounts = emptyList(), mark = "codex", ladder = LADDER,
            loops = listOf(LoopChoice("native", "Codex", fast = true), LoopChoice("claude-code", "Claude Code", fast = false), LoopChoice("opencode", "OpenCode", fast = false)),
        ),
        ModelProvider(
            id = "gemini", label = "Google", runnable = true, defaultModel = "gemini-3.5-pro",
            models = listOf(
                model("gemini-3.5-pro", "Gemini 3.5 Pro", "gemini-pro", "3.5", "Long context"),
                model("gemini-3.5-flash", "Gemini 3.5 Flash", "gemini-flash", "3.5", fast = true),
                model("claude-opus-4-6", "Claude Opus 4.6", "claude-opus", "4.6"),
            ),
            accounts = emptyList(), mark = "gemini", ladder = LADDER, loops = emptyList(),
        ),
        ModelProvider(
            id = "kimi", label = "Kimi Code", runnable = true, defaultModel = "kimi-k3",
            models = listOf(model("kimi-k3", "Kimi K3", "kimi-k", "3")), accounts = emptyList(), mark = "kimi", ladder = LADDER, loops = emptyList(),
        ),
        ModelProvider(
            id = "endpoint/anthropic", label = "Anthropic", runnable = true, defaultModel = "claude-sonnet-5-6", models = claude,
            accounts = emptyList(), mark = "claude", ladder = CLAUDE_LADDER, beside = "claude", loops = emptyList(),
        ),
    )

    private fun limit(id: String, seconds: Double, used: Double, resetsIn: Double, scope: String? = null, models: List<String> = emptyList(), runsOutIn: Double? = null, now: Double) =
        PlanLimit(
            id = id, scope = scope, seconds = (seconds / 1000).toUInt(), used = used, spent = used >= 100, resetsAt = now + resetsIn,
            runsOutAt = runsOutIn?.let { now + it }, models = models,
        )

    fun usage(asked: String?): List<ProviderUsage> {
        val now = System.currentTimeMillis().toDouble()
        fun week(used: Double, resetsIn: Double, runsOutIn: Double? = null) = limit("plan:7d", 7 * DAY, used, resetsIn, runsOutIn = runsOutIn, now = now)
        fun session(used: Double, resetsIn: Double) = limit("plan:5h", 5 * HOUR, used, resetsIn, now = now)
        fun account(id: String, label: String, state: AccountStanding, limits: List<PlanLimit>, until: Double? = null, reason: String? = null) =
            AccountUsage(id = id, label = label, state = state, until = until, reason = reason, measuredAt = now - 90_000, limits = limits)
        val studio = account(
            "studio", "studio@acme.example", AccountStanding.Ready,
            listOf(week(38.0, 3.2 * DAY), limit("plan:7d:opus", 7 * DAY, 61.0, 3.2 * DAY, scope = "Opus", models = listOf("opus"), now = now), session(12.0, 2.17 * HOUR)),
        )
        val all = listOf(
            ProviderUsage(
                id = "claude", label = "Claude Code", next = "studio",
                accounts = listOf(
                    studio,
                    account("work", "work@acme.example", AccountStanding.Spent, listOf(week(100.0, 1.4 * DAY)), until = now + 1.4 * DAY),
                    account("lab", "lab@acme.example", AccountStanding.SignIn, emptyList()),
                ),
            ),
            ProviderUsage(id = "codex", label = "Codex", accounts = listOf(account("team", "dev@acme.example", AccountStanding.Ready, listOf(week(82.0, 4.6 * DAY, runsOutIn = 1.3 * DAY), session(9.0, 3.6 * HOUR))))),
            ProviderUsage(
                id = "gemini", label = "Google",
                accounts = listOf(
                    account(
                        "g1", "studio@acme.example", AccountStanding.Ready,
                        listOf(
                            limit("gemini:7d", 7 * DAY, 20.0, 5.1 * DAY, scope = "Gemini", models = listOf("gemini"), now = now),
                            limit("3p:7d", 7 * DAY, 93.0, 5.1 * DAY, scope = "Claude", models = listOf("claude"), now = now),
                        ),
                    ),
                ),
            ),
            ProviderUsage(id = "kimi", label = "Kimi Code", accounts = listOf(account("k1", "studio@acme.example", AccountStanding.Spent, listOf(week(100.0, 9.3 * HOUR)), until = now + 9.3 * HOUR))),
            ProviderUsage(id = "grok", label = "Grok", accounts = listOf(AccountUsage(id = "x1", label = "studio@acme.example", state = AccountStanding.Unknown, limits = emptyList()))),
        )
        return when (asked) {
            "none" -> emptyList()
            "one" -> listOf(ProviderUsage(id = "claude", label = "Claude Code", accounts = listOf(studio)))
            else -> all
        }
    }

    // ---- The messages kept and not sent, which the previews' New agent sheet parks and takes back.

    private var fresh = emptyList<DraftCard>()
    private var box = DraftWords("", emptyList())
    private var made = 0

    fun reset(drafts: Boolean) {
        box = DraftWords("", emptyList())
        made = 0
        val now = System.currentTimeMillis().toDouble()
        fresh = if (!drafts) emptyList() else listOf(DraftCard("d0", DraftWords("Go through the invoice exports and tell me which ones round the VAT the wrong way before we file this quarter", emptyList()), now - 2.2 * HOUR))
    }

    fun said(sandbox: String): List<Event> {
        val now = System.currentTimeMillis().toDouble()
        val agents = if (fresh.isEmpty()) emptyList() else listOf(DraftCard("w1", DraftWords("and keep the old row type exported until the web has moved", emptyList()), now))
        return listOf(Event.Drafts(EventDraftsInner(sandbox = sandbox, fresh = fresh, agents = agents)))
    }

    fun usageEvent(sandbox: String, asked: String?): Event = Event.Usage(EventUsageInner(sandbox = sandbox, providers = usage(asked)))

    fun held(words: DraftWords) {
        box = words
    }

    fun park(words: DraftWords) {
        box = DraftWords("", emptyList())
        fresh = listOf(DraftCard("kept${made++}", words, System.currentTimeMillis().toDouble())) + fresh
        tell()
    }

    fun take(agent: String): DraftWords {
        val words = fresh.first { it.agent == agent }.words
        fresh = fresh.filter { it.agent != agent }
        val before = box
        if (before.text.isNotEmpty() || before.attachments.isNotEmpty()) park(before)
        box = words
        tell()
        return words
    }

    /** One of them changed where it stands: discarded, or put back. */
    fun change(agent: String, words: DraftWords) {
        val gone = words.text.isEmpty() && words.attachments.isEmpty()
        fresh = fresh.filter { it.agent != agent } + if (gone) emptyList() else listOf(DraftCard(agent, words, System.currentTimeMillis().toDouble()))
        tell()
    }

    private fun tell() = said(AppState.snapshot.open ?: "demo").forEach(AppState::apply)
}
