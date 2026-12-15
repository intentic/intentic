package dev.intentic.app.newagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SharedWordsTest {
    // A browser shares a page as its address, its title as the subject: both go in, the title first.
    @Test
    fun linkWithItsTitle() {
        assertEquals("Pricing – Acme\nhttps://acme.dev/pricing", sharedWords("https://acme.dev/pricing", "Pricing – Acme"))
    }

    // Words with a link in them, or a link the subject already names, go in as they are.
    @Test
    fun wordsAsTheyAre() {
        assertEquals("See https://acme.dev/pricing", sharedWords("  See https://acme.dev/pricing ", "Pricing"))
        assertEquals("https://acme.dev/pricing", sharedWords("https://acme.dev/pricing", "https://acme.dev/pricing"))
        assertEquals("ftp://acme.dev/x", sharedWords("ftp://acme.dev/x", "A file"))
    }

    @Test
    fun subjectAloneOrNothing() {
        assertEquals("Meeting notes", sharedWords(null, "Meeting notes"))
        assertNull(sharedWords(" ", null))
        assertNull(sharedWords(null, null))
    }
}
