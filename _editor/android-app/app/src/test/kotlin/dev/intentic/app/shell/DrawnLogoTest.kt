package dev.intentic.app.shell

import org.junit.Assert.assertEquals
import org.junit.Test

class DrawnLogoTest {
    @Test
    fun aDrawingKeepsTheRulesOfTheLookItIsIn() {
        val svg = "<style>.a { fill: #111 } @media (prefers-color-scheme: light) { .a { fill: #eee } } .b { fill: #222 }</style>"
        assertEquals("<style>.a { fill: #111 }  .b { fill: #222 }</style>", inLook(svg, night = true))
        assertEquals("<style>.a { fill: #111 }  .a { fill: #eee }  .b { fill: #222 }</style>", inLook(svg, night = false))
        val dark = "@media(prefers-color-scheme:dark){.a{fill:#000}}.b{fill:#222}"
        assertEquals(".a{fill:#000}.b{fill:#222}", inLook(dark, night = true))
        assertEquals(".b{fill:#222}", inLook(dark, night = false))
    }

    @Test
    fun onlyAScreensOtherRulesAreKept() {
        assertEquals(" .a{} ", inLook("@media screen { .a{} }", night = true))
        assertEquals("", inLook("@media print { .a{} }", night = true))
        assertEquals("", inLook("@media (min-width: 40px) { .a{} }", night = true))
    }

    @Test
    fun aRuleNeverShutIsLeftAsItIs() {
        for (svg in listOf("<svg/>", "@media", "@media screen { .a { }")) assertEquals(svg, inLook(svg, night = true))
    }
}
