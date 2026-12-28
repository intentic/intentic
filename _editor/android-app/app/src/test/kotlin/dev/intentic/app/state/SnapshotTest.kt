package dev.intentic.app.state

import dev.intentic.app.boardCard
import dev.intentic.app.core.BarCounts
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.DraftCard
import dev.intentic.app.core.DraftWords
import dev.intentic.app.core.Event
import dev.intentic.app.core.EventBoardInner
import dev.intentic.app.core.EventCountsInner
import dev.intentic.app.core.EventDraftsInner
import dev.intentic.app.core.EventLinkInner
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.core.EventSessionInner
import dev.intentic.app.core.EventUsageInner
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.ProviderUsage
import dev.intentic.app.core.SandboxAccess
import dev.intentic.app.core.SandboxAccessAssistantInner
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SessionState
import dev.intentic.app.core.SessionStateSignedInInner
import dev.intentic.app.sandboxRow
import dev.intentic.app.shell.NoSandbox
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SnapshotTest {
    private val signedIn = Event.Session(EventSessionInner(SessionState.SignedIn(SessionStateSignedInInner("a@example.com"))))
    private val card = boardCard("a1", BoardLane.Active, status = "working", working = true)
    private val row = sandboxRow("s1", "one")

    @Test
    fun aBoardSaidBeforeItsSandboxOpensIsThereWhenItDoes() {
        val state = Snapshot()
            .with(signedIn)
            .with(Event.Board(EventBoardInner(sandbox = "s1", cards = listOf(card))))
            .with(Event.Sandboxes(EventSandboxesInner(sandboxes = listOf(row), open = "s1")))
        assertEquals(listOf(card), state.board)
        assertEquals(row, state.openSandbox)
    }

    @Test
    fun theLinkShownIsTheOpenSandboxs() {
        val state = Snapshot()
            .with(Event.Sandboxes(EventSandboxesInner(sandboxes = listOf(row), open = "s1")))
            .with(Event.Link(EventLinkInner(sandbox = "s2", state = LinkState.Live)))
        assertNull(state.link)
        assertEquals(LinkState.Connecting, state.with(Event.Link(EventLinkInner(sandbox = "s1", state = LinkState.Connecting))).link)
    }

    @Test
    fun aSandboxsUsageAndDraftsAreShownOnlyWhileItIsOpen() {
        val claude = ProviderUsage(id = "claude", label = "Claude Code", accounts = emptyList())
        val fresh = DraftCard(agent = "d1", words = DraftWords("Later", emptyList()), since = 1.0)
        val unsent = DraftCard(agent = "a1", words = DraftWords("And this", emptyList()), since = 2.0)
        val said = Snapshot()
            .with(signedIn)
            .with(Event.Usage(EventUsageInner(sandbox = "s1", providers = listOf(claude))))
            .with(Event.Drafts(EventDraftsInner(sandbox = "s1", fresh = listOf(fresh), agents = listOf(unsent))))
        val one = said.with(listing("s1", row))
        assertEquals(listOf(claude), one.usage)
        assertEquals(listOf(fresh), one.fresh)
        assertEquals(listOf(unsent), one.unsent)
        val two = one.with(listing("s2", row, sandboxRow("s2", "two")))
        assertEquals(emptyList<Any>(), two.usage + two.fresh + two.unsent)
    }

    @Test
    fun theWordsAreTheOpenSandboxs() {
        fun counts(sandbox: String, handsOff: Boolean?) = Event.Counts(
            EventCountsInner(sandbox, BarCounts(agents = 0u, workspace = 0u, messages = 0u, running = false, more = 0u, needs = emptyList(), handsOff = handsOff)),
        )
        // Git's own until it has said how it runs, then its own, whatever the one opened before it says.
        val said = Snapshot().with(signedIn).with(listing("s1", row, sandboxRow("s2", "two", "owner")))
        assertEquals(Vocabulary.DEVELOPER, said.words)
        val both = said.with(counts("s1", handsOff = true)).with(counts("s2", handsOff = null))
        assertEquals(Vocabulary.MAKER, both.words)
        assertEquals(Vocabulary.DEVELOPER, both.with(listing("s2", row, sandboxRow("s2", "two", "owner"))).words)
        assertEquals(Vocabulary.DEVELOPER, both.with(counts("s1", handsOff = null)).words)
    }

    @Test
    fun signingOutForgetsEverythingTheAccountSaw() {
        val state = Snapshot()
            .with(signedIn)
            .with(Event.Sandboxes(EventSandboxesInner(sandboxes = listOf(row), open = "s1")))
            .with(Event.Board(EventBoardInner(sandbox = "s1", cards = listOf(card))))
            .with(Event.Session(EventSessionInner(SessionState.SignedOut)))
        assertEquals(Snapshot(session = SessionState.SignedOut), state)
    }

    @Test
    fun anUnreadListIsNotAnEmptyOne() {
        val signed = Snapshot().with(signedIn)
        assertEquals(NoSandbox.Unread, NoSandbox.of(signed.with(Event.Sandboxes(EventSandboxesInner(sandboxes = emptyList(), unread = true)))))
        assertEquals(NoSandbox.None, NoSandbox.of(signed.with(listing(null))))
        val begun = row.copy(unfinished = true)
        assertEquals(NoSandbox.Unfinished(begun), NoSandbox.of(signed.with(listing(null, begun))))
        assertNull(NoSandbox.of(signed.with(listing("s1", row))))
    }

    private val assistant = SandboxAccess.Assistant(SandboxAccessAssistantInner(conversation = "home-1", opened = false))

    private fun listing(open: String?, vararg rows: SandboxRow) = Event.Sandboxes(EventSandboxesInner(sandboxes = rows.toList(), open = open))

    @Test
    fun eachSandboxGetsTheShellItsAccessAsksFor() {
        val whole = sandboxRow("s1", "one", "guest", access = SandboxAccess.Full)
        val only = sandboxRow("s2", "two", "guest", access = assistant)
        val unread = sandboxRow("s3", "three", "guest")
        val at = { open: String -> Snapshot().with(signedIn).with(listing(open, whole, only, unread)) }
        assertEquals(Face.WHOLE, at("s1").face)
        assertNull(at("s1").assistant)
        assertEquals(Face.ASSISTANT, at("s2").face)
        assertEquals("home-1", at("s2").assistant?.conversation)
        assertEquals(Face.UNKNOWN, at("s3").face)
        // Nobody above a guest has their assistant and nothing else, so nobody else waits to be told.
        assertEquals(Face.WHOLE, Snapshot().with(signedIn).with(listing("s4", sandboxRow("s4", "four", "writer"))).face)
    }

    @Test
    fun theShellFollowsAnAccessThatChanges() {
        val before = Snapshot().with(signedIn).with(listing("s2", sandboxRow("s2", "two", "guest", access = assistant)))
        assertEquals(Face.WHOLE, before.with(listing("s2", sandboxRow("s2", "two", "writer", access = SandboxAccess.Full))).face)
        assertEquals(Face.WHOLE, before.with(listing(null)).face)
    }

    @Test
    fun noShellIsPickedBeforeTheSandboxesAreListed() {
        val out = Snapshot().with(Event.Session(EventSessionInner(SessionState.SignedOut))).with(listing(null))
        val signed = out.with(signedIn)
        assertEquals(false, signed.settled)
        // Listed, and one of them about to be opened.
        assertEquals(false, signed.with(listing(null, row)).settled)
        assertEquals(true, signed.with(listing("s1", row)).settled)
        // An account with no sandbox has its answer too.
        assertEquals(true, signed.with(listing(null)).settled)
        // One whose only sandboxes are setups left unfinished too: none of them opens by itself.
        assertEquals(true, signed.with(listing(null, row.copy(unfinished = true))).settled)
        assertEquals(false, signed.with(listing(null, row.copy(unfinished = true), row)).settled)
        // A picture read later is the same session said again.
        assertEquals(true, signed.with(listing(null)).with(signedIn).settled)
    }
}
