package dev.intentic.app.web

import dev.intentic.app.board.PagePress
import dev.intentic.app.shell.PageShell
import dev.intentic.app.shell.Section
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// The messages `_editor/web/src/app/environments/nativeApp.ts` posts, as its NativeMessage type writes them.
class BridgeTest {
    @Test
    fun eachMessageThePagePostsReadsAsItsKind() {
        assertEquals(PageMessage.Open("/agents/a%2Fb"), PageMessage.of("""{"kind":"open","path":"/agents/a%2Fb"}"""))
        assertEquals(PageMessage.SignOut, PageMessage.of("""{"kind":"signOut"}"""))
        assertEquals(PageMessage.Compose("c1", "fix it"), PageMessage.of("""{"kind":"compose","conversationId":"c1","text":"fix it"}"""))
        assertEquals(PageMessage.Ask("@web/README.md "), PageMessage.of("""{"kind":"ask","text":"@web/README.md "}"""))
        assertEquals(
            PageMessage.Routed("/workspace", "Workspace", canGoBack = false, later = true),
            PageMessage.of("""{"kind":"routed","path":"/workspace","title":"Workspace","canGoBack":false,"later":true}"""),
        )
        assertEquals(PageMessage.Drawn, PageMessage.of("""{"kind":"drawn"}"""))
        assertEquals(PageMessage.Back, PageMessage.of("""{"kind":"back"}"""))
        assertEquals(PageMessage.Paste, PageMessage.of("""{"kind":"paste"}"""))
        assertEquals(
            PageMessage.Share("https://port-a.example.dev/", "shop"),
            PageMessage.of("""{"kind":"share","url":"https://port-a.example.dev/","title":"shop"}"""),
        )
        assertEquals(PageMessage.Notifications, PageMessage.of("""{"kind":"notifications"}"""))
        assertEquals(PageMessage.Call("Anna", video = true), PageMessage.of("""{"kind":"call","name":"Anna","video":true}"""))
        assertEquals(PageMessage.CallEnded, PageMessage.of("""{"kind":"callEnded"}"""))
        assertEquals(PageMessage.SetLanguage("pl"), PageMessage.of("""{"kind":"setLanguage","language":"pl"}"""))
        assertEquals(PageMessage.Head("Models", false), PageMessage.of("""{"kind":"head","title":"Models","own":false}"""))
        assertEquals(PageMessage.Head("", true), PageMessage.of("""{"kind":"head","title":"","own":true}"""))
        assertEquals(PageMessage.SetLook("sanctum"), PageMessage.of("""{"kind":"setLook","look":"sanctum"}"""))
        assertEquals(
            PageMessage.Routed("/workspace?dir=drop", "Workspace", true),
            PageMessage.of("""{"kind":"routed","path":"/workspace?dir=drop","title":"Workspace","canGoBack":true}"""),
        )
    }

    @Test
    fun thePlacesViewsAddReadWithWhatTheySay() {
        assertEquals(
            PageMessage.Places(
                "a",
                listOf(
                    Section("/ext/asks", "Asks", Section.Glyph("M4 4h16", "M5 5h1v1Z"), count = 3, tone = "danger", says = "3 to answer"),
                    Section("/ext/automations", "Automations"),
                ),
            ),
            PageMessage.of(
                """{"kind":"sections","sandbox":"a","sections":[""" +
                    """{"path":"/ext/asks","label":"Asks","glyph":{"outline":"M4 4h16","solid":"M5 5h1v1Z"},"count":3,"tone":"danger","says":"3 to answer","newer":1},""" +
                    """{"path":"/ext/automations","label":"Automations"}]}""",
            ),
        )
        assertEquals(PageMessage.Places("a", emptyList()), PageMessage.of("""{"kind":"sections","sandbox":"a","sections":[]}"""))
        assertNull(PageMessage.of("""{"kind":"sections","sections":[]}"""))
    }

    @Test
    fun whatThePageSaysOfItsFrameReadsWithoutWhatItLeavesOut() {
        assertEquals(
            PageMessage.Shell(
                "a",
                PageShell(
                    workspace = PageShell.Tile(glyph = Section.Glyph("M12 20V4"), turns = true, says = "2 to push"),
                    run = PageShell.Tile(count = 1, tone = "danger"),
                    needs = listOf(PageShell.Need(Section.Glyph("M4 4h16"), "warning", "Rebuild needed", "/sandbox/environment", owed = true, press = PagePress("rebuild", "Rebuild"), busy = true)),
                    here = listOf(PageShell.Person("Mia Holt", "MH", 210f, "Away", idle = true)),
                    sensing = PageShell.Sensing("marta", "Listening", PagePress("sensing", "Stop")),
                    phones = "/ext/phones",
                    start = PageShell.Start("Getting started", "3 of 6", "/cards/getting-started", press = "start"),
                    asleep = setOf("b", "c"),
                    away = setOf("c"),
                    rings = false,
                ),
            ),
            PageMessage.of(
                """{"kind":"shell","sandbox":"a","shell":{"workspace":{"glyph":{"outline":"M12 20V4"},"turns":true,"says":"2 to push"},"run":{"count":1,"tone":"danger","newer":1},""" +
                    """"needs":[{"glyph":{"outline":"M4 4h16"},"tone":"warning","says":"Rebuild needed","path":"/sandbox/environment","owed":true,"press":{"id":"rebuild","label":"Rebuild"},"busy":true}],""" +
                    """"here":[{"name":"Mia Holt","initials":"MH","hue":210,"says":"Away","idle":true}],"sensing":{"title":"marta","what":"Listening","press":{"id":"sensing","label":"Stop"}},""" +
                    """"phones":"/ext/phones","start":{"label":"Getting started","says":"3 of 6","path":"/cards/getting-started","press":"start"},"asleep":["b","c"],"away":["c"],"rings":false}}""",
            ),
        )
        // A page newer than this app, one of whose words changed its shape: nothing said, rather than a message lost.
        assertEquals(PageMessage.Shell("a", PageShell()), PageMessage.of("""{"kind":"shell","sandbox":"a","shell":{"needs":7}}"""))
        assertNull(PageMessage.of("""{"kind":"shell","shell":{}}"""))
    }

    @Test
    fun aMessageThisAppDoesNotKnowOrCannotReadIsNothing() {
        assertNull(PageMessage.of("""{"kind":"somethingNewer","x":1}"""))
        assertNull(PageMessage.of("""{"kind":"open"}"""))
        assertNull(PageMessage.of("not json"))
        assertNull(PageMessage.of("[1,2]"))
    }

    @Test
    fun theScreensTheAppDrawsAreTheOnesThePageHandsOver() {
        assertEquals(NativeScreen.CONVERSATION to "a b+c", nativeScreenOf("/agents/a%20b+c"))
        assertEquals(NativeScreen.CONVERSATION to "x", nativeScreenOf("/agents/x?view=chat"))
        assertEquals(NativeScreen.HOME to null, nativeScreenOf("/agents?lane=active"))
        assertEquals(NativeScreen.HOME to null, nativeScreenOf("/menu"))
        assertEquals(NativeScreen.HOME to null, nativeScreenOf("/login/confirm?token=t"))
        assertEquals(NativeScreen.NONE to null, nativeScreenOf("/workspace"))
    }

    // The same pages at the web app's own addresses, below their frame and sandbox.
    @Test
    fun theFramedAddressesOfThoseScreensAreReadAlike() {
        assertEquals(NativeScreen.CONVERSATION to "a b", nativeScreenOf("/s/sb2/agents/a%20b"))
        assertEquals(NativeScreen.HOME to null, nativeScreenOf("/s/sb2/agents?lane=active"))
        assertEquals(NativeScreen.HOME to null, nativeScreenOf("/home/sb2/menu"))
        assertEquals(NativeScreen.NONE to null, nativeScreenOf("/s/sb2/workspace"))
        assertEquals(NativeScreen.NONE to null, nativeScreenOf("/s/sb2"))
        assertEquals(NativeScreen.NONE to null, nativeScreenOf("/home/account"))
    }

    @Test
    fun aPathNamesTheSandboxItIsOn() {
        assertEquals("sb 2", sandboxNamed("/agents/a?view=chat&sandbox=sb%202#x"))
        assertEquals("shop-zi4n3i", sandboxNamed("/s/shop-zi4n3i/agents/a"))
        assertNull(sandboxNamed("/agents/a?sandbox="))
        assertNull(sandboxNamed("/agents/a"))
    }
}
