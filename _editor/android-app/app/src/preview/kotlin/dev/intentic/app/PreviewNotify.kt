package dev.intentic.app

import android.app.Activity
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.Calls
import dev.intentic.app.core.CardOption
import dev.intentic.app.core.CardQuestion
import dev.intentic.app.core.CardRow
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.CoreStart
import dev.intentic.app.core.Event
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.OutcomeFailedInner
import dev.intentic.app.core.Placement
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestPingInner
import dev.intentic.app.core.Ring
import dev.intentic.app.core.RingSeal
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.push.AnswerReceiver
import dev.intentic.app.push.Notice
import dev.intentic.app.push.Offers
import dev.intentic.app.push.Shade
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Vocabulary

/**
 * Preview builds only. Posts the approved mock's "Answer from the shade" notifications (a question, a plan, a permission,
 * work ready to land), and the silent summary of what finished, in sandbox acme-shop, through the same Shade and Offers a pushed message goes through, with no
 * sandbox and no Firebase: `adb shell am start -n dev.intentic.app.bench/dev.intentic.app.PreviewNotify`.
 *
 * A press goes through the real receiver; only the sandbox is stood in for. Each answer crosses the core (a Ping, after
 * the core has started), then is answered as `--es answer` says: `done` (the default), `fail` (the sandbox could not be
 * reached), or `gone` (someone answered it first). A process started afresh by a press has no stand-in, and meets the
 * real core: signed out, it fails, which shows the failure. `--es only q` (or `plan`, `perm`, `copy`, `finished`) posts one of
 * them, and `--es mode hands-off` says them in that sandbox's plain words.
 */
class PreviewNotify : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PreviewStage.from(this)
        val answer = intent.getStringExtra("answer") ?: "done"
        val only = intent.getStringExtra("only")
        AnswerReceiver.sender = { request, answered ->
            CoreStart.then {
                Calls.send(Request.Ping(RequestPingInner("notify"))) { answered(standIn(answer, request)) }
            }
        }
        val words = Vocabulary.of(PreviewStage.handsOff(intent.getStringExtra("mode")))
        val shade = Shade(applicationContext)
        // After the core's own first words (signed out, no sandboxes), so the sandbox named here is the one kept.
        CoreStart.then {
            Handler(Looper.getMainLooper()).postDelayed({
                AppState.apply(Event.Sandboxes(EventSandboxesInner(sandboxes = listOf(ACME), open = ACME.id)))
                for ((notice, asks, card) in notices()) {
                    if (only != null && !notice.tag.endsWith(only)) continue
                    shade.post(notice, Offers.of(notice, asks, card, canLand = true, words = words))
                }
            }, SETTLE_MS)
        }
        finish()
    }

    private fun standIn(answer: String, request: Request): Outcome =
        when (answer) {
            "fail" -> Outcome.Failed(OutcomeFailedInner("this sandbox has no address yet", null))
            "gone" -> Outcome.Failed(OutcomeFailedInner("no pending ${if (request is Request.Land) "land" else "card"} for that request", "NOT_FOUND"))
            else -> Outcome.Done
        }

    private fun notices(): List<Triple<Notice, List<AskCard>?, BoardCard?>> {
        fun notice(tag: String, agent: String, title: String, body: String, waiting: Boolean = true) =
            Notice(tag = tag, sandbox = ACME.id, title = title, body = body, url = "/?conversation=$agent", waiting = waiting, silent = false)
        fun ask(kind: CardRowKind, id: String, questions: List<CardQuestion> = emptyList()) =
            AskCard(index = 1u, card = CardRow(kind = kind, requestId = id, pending = true, questions = questions), label = "", alwaysAsks = false)
        val checkout = CardQuestion(
            question = "Which checkout should annual plans use?",
            multiSelect = false,
            options = listOf(
                CardOption(label = "Hosted page (Recommended)", shown = "Hosted page", recommended = true),
                CardOption(label = "Embedded form", shown = "Embedded form", recommended = false),
            ),
        )
        val ready = BoardCard(
            id = "cnv_copy", title = "Annual pricing copy", lane = BoardLane.Finished, status = Offers.READY, working = false, unread = true,
            updatedAt = 0.0, familyCalls = 0u, failureOwn = false, ring = Ring(1u, 1u, 0u, false, RingSeal.Closed), answeredAt = 0.0,
            branch = "feature/annual-copy", calls = false, archived = false, canArchive = true, clearable = true, familyGoing = false,
            watching = false, reactions = emptyList(), diffFiles = 7u, diffInsertions = 64u, diffDeletions = 12u,
        )
        return listOf(
            Triple(notice(Notice.FINISHED, "cnv_copy", "3 chats finished", "Rewrite the annual pricing copy\nTidy the changelog\n2 still running", waiting = false).copy(quiet = true), null, null),
            Triple(notice("turn-cnv_copy", "cnv_copy", "Turn finished", "Rewrite the annual pricing copy", waiting = false), null, ready),
            Triple(notice("awaiting-req_perm", "cnv_stripe", "Add Stripe checkout to the pricing page", "Run pnpm add stripe@17.4.0?"), listOf(ask(CardRowKind.Permission, "req_perm")), null),
            Triple(notice("awaiting-req_plan", "cnv_soft", "Soft deletes for users", "Plan ready · 3 steps: add deletedAt, filter queries, restore button"), listOf(ask(CardRowKind.Plan, "req_plan")), null),
            Triple(notice("awaiting-req_q", "cnv_checkout", "Pick the checkout flow for annual plans", "Which checkout should annual plans use?"), listOf(ask(CardRowKind.Question, "req_q", listOf(checkout))), null),
        )
    }

    private companion object {
        val ACME = SandboxRow(id = "demo", name = "acme-shop", role = "owner", asleep = false, placement = Placement.Own, shared = false, unfinished = false)
        const val SETTLE_MS = 300L
    }
}
