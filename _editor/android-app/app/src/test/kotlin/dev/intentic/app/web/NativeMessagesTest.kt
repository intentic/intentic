package dev.intentic.app.web

import dev.intentic.app.board.PageBoards
import dev.intentic.app.board.PageCard
import dev.intentic.app.board.PageFace
import dev.intentic.app.board.PageMenuRow
import dev.intentic.app.board.PageOwner
import dev.intentic.app.board.PageStarter
import dev.intentic.app.shell.PageShell
import dev.intentic.app.shell.PageShells
import dev.intentic.app.shell.Section
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test

// What the web page says to the app, each message with every field it can carry, from the file its own test keeps whole
// (`nativeMessages.test.ts`). On a phone the app leaves out what it does not know; here nothing may be left over.
class NativeMessagesTest {
    private val said = Json.parseToJsonElement(File(System.getProperty("intentic.golden.messages")!!).readText()).jsonObject
    private val whole = Json { ignoreUnknownKeys = false }

    @Test
    fun theAppReadsEveryMessageThePageCanSend() {
        for ((kind, message) in said) if (kind != MENU) assertNotNull(kind, PageMessage.of(message.toString()))
    }

    @Test
    fun theAppReadsEveryWordOfACardAFaceAndAPlace() {
        val board = said.getValue("board").jsonObject
        val cards = board.getValue("cards").jsonArray.map { whole.decodeFromJsonElement<PageCard>(it) }
        val faces = board.getValue("faces").jsonArray.map { whole.decodeFromJsonElement<PageFace>(it) }
        val read = PageBoards.of(board)
        assertEquals(cards, read.cards)
        assertEquals(faces.associateBy(PageFace::agent), read.faces)
        assertEquals(board.getValue("starters").jsonArray.map { whole.decodeFromJsonElement<PageStarter>(it) }, read.starters)
        assertEquals(board.getValue("owners").jsonArray.map { whole.decodeFromJsonElement<PageOwner>(it) }, read.owners)
        assertEquals(setOf("kind", "sandbox", "cards", "count", "stands", "faces", "starters", "owners"), board.keys)
        for (section in said.getValue("sections").jsonObject.getValue("sections").jsonArray) whole.decodeFromJsonElement<Section>(section)
    }

    @Test
    fun theAppReadsEveryWordOfThePagesFrame() {
        val shell = said.getValue("shell").jsonObject.getValue("shell")
        assertEquals(whole.decodeFromJsonElement<PageShell>(shell), PageShells.of(shell))
        assertEquals(1, PageShells.of(shell).needs?.size)
    }

    // Not a message of the page's own: what it answers when the app opens an agent's menu.
    @Test
    fun theAppReadsEveryWordOfAMenusRow() {
        val rows = said.getValue(MENU)
        assertEquals(rows.jsonArray.map { whole.decodeFromJsonElement<PageMenuRow>(it) }, PageBoards.menu(rows.toString()))
        assertEquals(emptyList<PageMenuRow>(), PageBoards.menu(null))
        assertEquals(emptyList<PageMenuRow>(), PageBoards.menu("null"))
    }

    @Test
    fun aBoardKeptOnThePhoneReadsBackAsItWasTold() {
        val told = PageBoards.of(said.getValue("board") as JsonObject)
        assertEquals(told, PageBoards.read(PageBoards.written(told)))
    }

    private companion object {
        const val MENU = "menu"
    }
}
