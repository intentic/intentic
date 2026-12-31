package dev.intentic.app.conversation

import dev.intentic.app.boardCard
import dev.intentic.app.core.CheckKind
import dev.intentic.app.core.ModelProvider
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestSendInner
import dev.intentic.app.core.StartBranch
import dev.intentic.app.core.Wire
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.Calendar

class ComposerTest {
    @Test
    fun anAtTokenIsTheOneEndingAtTheCaret() {
        assertEquals(ComposerText.Mention(4, "sr"), ComposerText.mentionAt("see @sr", 7))
        assertEquals(ComposerText.Mention(0, ""), ComposerText.mentionAt("@", 1))
        // An address is not a mention, and a space ends the token.
        assertNull(ComposerText.mentionAt("me@home", 7))
        assertNull(ComposerText.mentionAt("@src done", 9))
    }

    @Test
    fun aPickedFileReplacesItsTokenAndAnEmptyPickDropsTheSpaceWithIt() {
        val mention = ComposerText.Mention(4, "ma")
        assertEquals("see @src/main.rs  now" to 17, ComposerText.replaceMention("see @ma now", mention, 7, ComposerText.fileMention("src/main.rs")))
        assertEquals("see now" to 4, ComposerText.replaceMention("see @ma now", mention, 7, ""))
    }

    @Test
    fun theFilesTheWordsMentionGoWithTheMessageAsTheWebReadsThem() {
        assertEquals(
            listOf("src/a.rs", "src/c.rs", "README.md"),
            ComposerText.mentions("fix @src/a.rs and @src/c.rs, then @README.md. Not @someone, me@x.io, @/etc/passwd, @../up or @scope/pkg:test"),
        )
        assertEquals(ComposerText.MENTION_LIMIT, ComposerText.mentions((1..30).joinToString(" ") { "@f$it.txt" }).size)
    }

    @Test
    fun aSlashCommandIsItsFirstWordAndTheRestItsArguments() {
        assertEquals(ComposerText.Slash("model", "opus 4"), ComposerText.slash("  /model opus 4 "))
        assertNull(ComposerText.slash("/ nothing"))
        assertNull(ComposerText.slash("a /model"))
        assertEquals("mo", ComposerText.slashTyping("/mo", 3))
        assertNull(ComposerText.slashTyping("/model x", 8))
    }

    @Test
    fun localCommandsAnswerToAliasesUnlessTheAgentPublishesTheName() {
        assertEquals(LocalCommand.CLEAR, LocalCommand.of("reset"))
        assertEquals(LocalCommand.USAGE, LocalCommand.of("cost"))
        assertNull(LocalCommand.of("review"))
        assertNull(LocalCommand.of("status", agent = listOf("status")))
        // "/plan …" is the reader's own ask, the agent's to read.
        assertNull(LocalCommand.of("plan"))
        // The list keeps the web's order, an alias counting as the name does, and the named one first.
        assertEquals(listOf(LocalCommand.USAGE, LocalCommand.STATUS, LocalCommand.STOP), LocalCommand.matching("st"))
        assertEquals(LocalCommand.MODEL, LocalCommand.matching("model").first())
        assertEquals(LocalCommand.STATUS, LocalCommand.matching("status").first())
    }

    @Test
    fun theOpeningMessageCarriesTheStartingChoicesAndLaterOnesDoNot() {
        val picks = Picks().apply {
            provider = "codex"
            model = "gpt-5"
            effort = "high"
            runner = "build-1"
            private = true
            lands = true
            fromBranch = StartBranch("root", "feature")
            fromCopy = "agent-2"
        }
        val opening = picks.options(listOf("src/a.rs"), opening = true)
        assertEquals(true, opening.isolated)
        assertEquals("build-1", opening.runner)
        assertEquals(StartBranch("root", "feature"), opening.fromBranch)
        // A branch start wins over another agent's copy.
        assertNull(opening.fromCopy)
        val later = picks.options(emptyList(), opening = false)
        assertNull(later.isolated)
        assertNull(later.runner)
        assertNull(later.private)
        assertNull(later.lands)
        assertNull(later.fromBranch)
        assertEquals("high", later.effort)
    }

    @Test
    fun aCheckOfAnAgentsWorkIsOfTheCopyItStartsFrom() {
        val picks = Picks(fromCopy = "agent-2", fresh = Fresh("agent-2", CheckKind.Review, afterTurn = true))
        val opening = picks.options(emptyList(), opening = true)
        assertEquals("agent-2", opening.fromCopy)
        assertEquals(CheckKind.Review, opening.check)
        // Its turn still going, the check waits for the end of it.
        assertEquals("agent-2", opening.sendAfter)
        assertEquals(true, opening.sendAfterTurn)
        // Started from another agent's copy after all, it is that agent's work, and nobody's check.
        picks.fromCopy = "agent-3"
        val other = picks.options(emptyList(), opening = true)
        assertNull(other.check)
        assertNull(other.sendAfter)
        assertEquals(false, other.sendAfterTurn)
        assertNull(picks.next().fresh)
    }

    @Test
    fun aNewConversationStartsOnAProviderThatCanRunHere() {
        fun offer(id: String, runnable: Boolean, mark: String = id) =
            ModelProvider(id = id, label = id, runnable = runnable, models = emptyList(), accounts = emptyList(), mark = mark, loops = emptyList())
        try {
            // Not read yet: Claude, as the daemon takes a message that names none.
            assertEquals("claude", Catalog.starting())
            assertEquals(false, Catalog.runs())
            Catalog.providers = listOf(offer("claude", runnable = false))
            assertEquals(false, Catalog.runs())
            Catalog.providers = listOf(
                offer("claude", runnable = false),
                offer("codex", runnable = false),
                offer("endpoint/qwen", runnable = true, mark = "cpu"),
                offer("endpoint/gemini", runnable = true, mark = "gemini"),
            )
            assertEquals(true, Catalog.runs())
            assertEquals("endpoint/gemini", Catalog.starting())
            assertEquals("endpoint/gemini", Picks().options(emptyList(), opening = true).provider)
            // A pick stands, Auto reads its own, and a later message goes on what the conversation runs on.
            assertEquals("codex", Picks().apply { provider = "codex" }.options(emptyList(), opening = true).provider)
            assertNull(Picks().apply { auto = true }.options(emptyList(), opening = true).provider)
            assertNull(Picks().options(emptyList(), opening = false).provider)
            Catalog.providers = listOf(offer("codex", runnable = true), offer("claude", runnable = true))
            assertEquals("claude", Catalog.starting())
        } finally {
            Catalog.providers = emptyList()
        }
    }

    @Test
    fun autoLeavesTheEffortAndAccountToItsReadingAndOnlyOpensAConversation() {
        val picks = Picks().apply {
            auto = true
            effort = "low"
            account = "acc-1"
        }
        val opening = picks.options(emptyList(), opening = true)
        assertEquals(true, opening.auto)
        assertNull(opening.effort)
        assertNull(opening.account)
        val later = picks.options(emptyList(), opening = false)
        assertEquals(false, later.auto)
        assertEquals("low", later.effort)
    }

    @Test
    fun aNewConversationRunsAtTheWebsStartingTierClampedToItsModel() {
        val claude = listOf("low", "medium", "high", "xhigh", "max")
        val picks = Picks()
        assertEquals("xhigh", picks.effortInForce(claude, running = null, opening = true))
        // A model whose ladder stops short runs at the strongest tier under it.
        assertEquals("high", picks.effortInForce(listOf("low", "medium", "high"), running = null, opening = true))
        // A conversation that named none says none; one that ran at a tier, that tier.
        assertNull(picks.effortInForce(claude, running = null, opening = false))
        assertEquals("medium", picks.effortInForce(claude, running = "medium", opening = false))
        assertNull(picks.effortInForce(emptyList(), running = null, opening = true))
        picks.effort = "low"
        assertEquals("low", picks.effortInForce(claude, running = "medium", opening = true))
    }

    @Test
    fun aControlRidesTheRowOnceSetAndWaitsInMoreUntilThen() {
        val picks = Picks()
        assertEquals(emptyList<Control>(), picks.chips(opening = true, landing = true))
        assertEquals(Control.entries.toList(), picks.overflow(opening = true, landing = true, plain = false))
        picks.actsAs = Picks.NO_ACCOUNTS
        picks.lands = true
        assertEquals(listOf(Control.ROLE, Control.LAND), picks.chips(opening = true, landing = true))
        assertEquals(listOf(Control.PLACEMENT, Control.START), picks.overflow(opening = true, landing = true, plain = false))
        // How work lands is not offered until the sandbox has said, nor to who may not land there.
        assertEquals(listOf(Control.ROLE), picks.chips(opening = true, landing = false))
        assertEquals(listOf(Control.PLACEMENT, Control.START), picks.overflow(opening = true, landing = false, plain = false))
        // After the first message, where it runs, starts and lands is settled, so none of them is offered.
        picks.runner = "build-1"
        assertEquals(listOf(Control.ROLE), picks.chips(opening = false, landing = true))
        picks.actsAs = null
        assertEquals(listOf(Control.ROLE), picks.overflow(opening = false, landing = true, plain = false))
    }

    // (2026-12-28) More held where it runs, what it starts from and its role in a hands-off sandbox too, where the web's
    // keeps those for who works in git's words.
    @Test
    fun moreHoldsOnlyThePlainControlsInAHandsOffSandbox() {
        val picks = Picks()
        assertEquals(listOf(Control.LAND), picks.overflow(opening = true, landing = true, plain = true))
        assertEquals(emptyList<Control>(), picks.overflow(opening = false, landing = true, plain = true))
        // Picked from the "@" list all the same: said on the row.
        picks.runner = "build-1"
        assertEquals(listOf(Control.PLACEMENT), picks.chips(opening = true, landing = true))
    }

    @Test
    fun aSendCarriesItsChoicesAsTheCoreReadsThem() {
        val options = Picks().apply {
            provider = "codex"
            model = "gpt-5"
        }.options(listOf("src/a.rs"), opening = true).copy(sendAt = 1.8e12)
        // The same JSON the Rust side reads in its own test (src/bridge/messages.rs).
        assertEquals(
            """{"type":"Send","content":{"text":"hi","attachments":[".intentic/records/artifacts/attachments/u/a.png"],""" +
                """"options":{"mentions":["src/a.rs"],"provider":"codex","model":"gpt-5","auto":false,"isolated":true,""" +
                """"sendAt":1.8E12,"sendAfterTurn":false,"sendAtReopen":false}}}""",
            Wire.encode(Request.Send(RequestSendInner(text = "hi", attachments = listOf(".intentic/records/artifacts/attachments/u/a.png"), options = options))),
        )
    }

    @Test
    fun theHoursOfferedAreWholeAndAMinuteAheadAtLeast() {
        val now = at(14, 59, 30)
        val hours = ComposerTime.nextHours(now, 3)
        assertEquals(listOf(at(16, 0), at(17, 0), at(18, 0)), hours)
        assertEquals(listOf(at(15, 0), at(16, 0)), ComposerTime.nextHours(at(14, 20), 2))
    }

    @Test
    fun anEveningIsOfferedTheMorningAfterItsNextHours() {
        val offered = ComposerTime.offered(at(21, 20))
        assertEquals(listOf(at(22, 0), at(23, 0)), offered.take(2))
        assertEquals(at(10, 0) + DAY, offered.last())
        // The morning's hours are said once, though the next few reach into them.
        assertEquals((1..10).map { at(it, 0) }, ComposerTime.offered(at(23, 59) + 30_000 - DAY))
    }

    @Test
    fun aBookingIsTakenFromAMinuteToThirtyDaysAhead() {
        val now = at(14, 20)
        assertEquals(ComposerTime.Check.PASSED, ComposerTime.check(now - 1, now))
        assertEquals(ComposerTime.Check.OUT_OF_RANGE, ComposerTime.check(now + 30_000, now))
        assertEquals(ComposerTime.Check.OUT_OF_RANGE, ComposerTime.check(now + ComposerTime.LONGEST + 1, now))
        assertEquals(ComposerTime.Check.OK, ComposerTime.check(now + DAY, now))
    }

    private fun at(hour: Int, minute: Int, second: Int = 0): Long =
        Calendar.getInstance().apply {
            set(2026, Calendar.DECEMBER, 14, hour, minute, second)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis

    private companion object {
        const val DAY = 24L * 60 * 60 * 1000
    }
}
