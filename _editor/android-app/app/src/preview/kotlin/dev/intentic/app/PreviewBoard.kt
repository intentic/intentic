package dev.intentic.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import dev.intentic.app.core.AutoApproveMark
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.CardReaction
import dev.intentic.app.core.Event
import dev.intentic.app.core.EventBoardInner
import dev.intentic.app.core.EventLinkInner
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.core.EventSessionInner
import dev.intentic.app.core.FailureKind
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.LinkStatePasskeyRequiredInner
import dev.intentic.app.core.LinkStateReconnectingInner
import dev.intentic.app.core.Placement
import dev.intentic.app.core.Ring
import dev.intentic.app.core.RingSeal
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SessionState
import dev.intentic.app.core.SessionStateSignedInInner
import dev.intentic.app.core.Standing
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.MainActivity

/**
 * Debug builds only. Says a made-up signed-in state into AppState, as the core would, and opens the app on it, so the
 * board's layout can be looked at without signing in to anything:
 * `adb shell am start -n dev.intentic.app/.PreviewBoard`. The core itself stays signed out, so nothing here reaches
 * the network, and the next real Session event puts the app back where the core says it is. `--es link passkey` (or
 * `addPasskey`) shows the banner of a sandbox that asks for a passkey.
 */
class PreviewBoard : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val now = System.currentTimeMillis().toDouble()
        val minute = 60_000.0
        fun ring(segments: Int = 1, filled: Int = 0, active: Int = 0, asking: Boolean = false, seal: RingSeal = RingSeal.Open) =
            Ring(segments = segments.toUInt(), filled = filled.toUInt(), active = active.toUInt(), asking = asking, seal = seal)
        fun card(id: String, title: String?, lane: BoardLane, ago: Double, status: String = "idle") =
            BoardCard(
                id = id, title = title, lane = lane, status = status, working = false, unread = false, updatedAt = now - ago,
                familyCalls = 0u, failureOwn = false, ring = ring(seal = if (lane == BoardLane.Finished) RingSeal.Closed else RingSeal.Open),
                answeredAt = now - ago, calls = false, archived = false, canArchive = true, clearable = lane == BoardLane.Finished,
                familyGoing = false, watching = false, reactions = emptyList(), branch = "agent/$id",
            )
        val cards = listOf(
            card("a1", "Review the store migration plan", BoardLane.Attention, 2 * minute, "awaiting")
                .copy(standing = Standing.Question, ring = ring(4, 1, 1, asking = true), checklistDone = 1u, checklistTotal = 4u),
            card("a2", "Regenerate the OpenAPI client", BoardLane.Attention, 3 * minute, "error")
                .copy(standing = Standing.Error, failure = "Claude Code process exited with code 1"),
            card("a3", "Retry with backoff in the upload client", BoardLane.Attention, 3 * minute, "error")
                .copy(standing = Standing.Held, failure = "The workspace copy can't be set up", failureKind = FailureKind.Held),
            card("r1", "Annual pricing copy", BoardLane.Attention, 6 * minute, "ready")
                .copy(standing = Standing.New, unread = true, ring = ring(3, 3, seal = RingSeal.Open), checklistDone = 3u, checklistTotal = 3u),
            card("w1", "Bridge the conversation rows", BoardLane.Active, 0.5 * minute, "working")
                .copy(working = true, startedAt = now - 245_000, tool = "Edit", activity = "Edit src/conversation/row.rs", checklistDone = 2u, checklistTotal = 5u,
                    ring = ring(5, 2, 1), autoApprove = AutoApproveMark.Own, familyGoing = true,
                    reactions = listOf(CardReaction(emoji = "👍", count = 2u, mine = true), CardReaction(emoji = "🚀", count = 1u, mine = false))),
            card("s1", "Write the row tests", BoardLane.Active, minute, "working")
                .copy(working = true, startedAt = now - 65_000, host = "w1", parent = "w1", ring = ring(active = 1), autoApprove = AutoApproveMark.Inherited),
            card("s2", "Check the Polish plurals", BoardLane.Attention, minute, "awaiting")
                .copy(standing = Standing.Permission, host = "w1", parent = "w1", calls = true),
            card("s3", "Read the old adapter", BoardLane.Finished, 9 * minute).copy(host = "w1", parent = "w1"),
            card("w2", null, BoardLane.Active, 14 * minute, "working")
                .copy(working = true, startedAt = now - 14 * minute, tool = "Bash", activity = "cargo test --manifest-path _editor/mobile-core/Cargo.toml"),
            card("f1", "Phase 0 skeleton", BoardLane.Finished, 3 * 60 * minute).copy(ring = ring(seal = RingSeal.Closed, filled = 1)),
            card("f2", "Fix the flaky upload test", BoardLane.Finished, 2 * 24 * 60 * minute, "stopped").copy(standing = Standing.Stopped),
            card("f3", "Older work", BoardLane.Finished, 9 * 24 * 60 * minute).copy(watching = true),
        )
        val sandboxes = listOf(
            SandboxRow(id = "sb1", name = "intentic", role = "owner", asleep = false, placement = Placement.Own, placementDetail = "z440", shared = false, unfinished = false),
            SandboxRow(id = "sb2", name = "website", role = "maintainer", asleep = true, placement = Placement.Cloud, placementDetail = "fra", shared = true, hostedState = "asleep", unfinished = false),
            SandboxRow(id = "sb3", name = "side-project", role = "owner", asleep = false, placement = Placement.Own, shared = false, unfinished = true),
        )
        listOf(
            Event.Session(EventSessionInner(SessionState.SignedIn(SessionStateSignedInInner("preview@example.com")))),
            Event.Board(EventBoardInner(sandbox = "sb1", cards = cards)),
            Event.Sandboxes(EventSandboxesInner(sandboxes = sandboxes, open = "sb1")),
            Event.Link(EventLinkInner(sandbox = "sb1", state = link(intent.getStringExtra("link")))),
        ).forEach(AppState::apply)
        startActivity(Intent(this, MainActivity::class.java))
        finish()
    }

    // `--es link passkey` or `addPasskey`: the banner of a sandbox that wants one; anything else, a reconnecting link.
    private fun link(asked: String?): LinkState = when (asked) {
        "passkey" -> LinkState.PasskeyRequired(LinkStatePasskeyRequiredInner(enrolled = true))
        "addPasskey" -> LinkState.PasskeyRequired(LinkStatePasskeyRequiredInner(enrolled = false))
        else -> LinkState.Reconnecting(LinkStateReconnectingInner(retryInMs = 4_000u))
    }
}
