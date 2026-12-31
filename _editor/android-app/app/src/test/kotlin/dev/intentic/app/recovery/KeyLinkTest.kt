package dev.intentic.app.recovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The link an Intentic OS PC puts in its QR code, and the checks of _hosts/os/base/disk/recovery_key.blood.
class KeyLinkTest {
    private fun key(link: String): RecoveryKey = (KeyLink.read(link) as KeyLink.Read.Key).key

    @Test
    fun thePcsLinkHoldsItsKeyAndName() {
        val key = key("https://intentic.dev/phone/key#$LETTERS&ROG+Strix+G731GV")
        assertEquals(LETTERS, key.letters)
        assertEquals("ROG Strix G731GV", key.pc)
        assertEquals(listOf("HBJUF", "RFKVR", "DICBN", "IJLJJ", "VIEEK"), key.groups)
    }

    @Test
    fun aPcWithNoNameGivesNone() {
        assertNull(key("https://intentic.dev/phone/key#$LETTERS").pc)
        assertNull(key("https://intentic.dev/phone/key#$LETTERS&").pc)
        assertNull(key("https://intentic.dev/phone/key#$LETTERS&+++").pc)
    }

    @Test
    fun aNameIsReadAsThePcWroteIt() {
        assertEquals("my-pc_2.local", key("https://intentic.dev/phone/key#$LETTERS&my-pc_2.local").pc)
        // Cut short at 21 signs by the PC, perhaps on a space.
        assertEquals("ROG Strix G731GV Pro", key("https://intentic.dev/phone/key#$LETTERS&ROG+Strix+G731GV+Pro+").pc)
        assertEquals("a b", key("https://intentic.dev/phone/key#$LETTERS&+a++b").pc)
        assertEquals("x".repeat(21), key("https://intentic.dev/phone/key#$LETTERS&${"x".repeat(21)}").pc)
    }

    @Test
    fun theSitesOwnSlashAndCapitalsInItsAddressAreTaken() {
        assertEquals(LETTERS, key("https://intentic.dev/phone/key/#$LETTERS&ROG").letters)
        assertEquals(LETTERS, key("HTTPS://INTENTIC.DEV/phone/key#$LETTERS").letters)
    }

    @Test
    fun aLinkWithNoKeyIsRefusedWithoutAGroup() {
        val none = KeyLink.Read.Refused(null)
        listOf(
            "https://intentic.dev/phone/key",
            "https://intentic.dev/phone/key#",
            "https://intentic.dev/phone/key#&ROG",
            // Not the PC's letters: lower case, dashes, a digit, letters the PC never uses.
            "https://intentic.dev/phone/key#${LETTERS.lowercase()}",
            "https://intentic.dev/phone/key#HBJUF-RFKVR-DICBN-IJLJJ-VIEEK",
            "https://intentic.dev/phone/key#${LETTERS.dropLast(1)}0",
            "https://intentic.dev/phone/key#${LETTERS.dropLast(1)}O",
            "https://intentic.dev/phone/key#${LETTERS.dropLast(1)}A",
            // Too few or too many.
            "https://intentic.dev/phone/key#${LETTERS.dropLast(1)}",
            "https://intentic.dev/phone/key#${LETTERS}C",
            "https://intentic.dev/phone/key#${LETTERS.take(20)}",
            // A name too long, or with signs the PC never writes.
            "https://intentic.dev/phone/key#$LETTERS&${"x".repeat(22)}",
            "https://intentic.dev/phone/key#$LETTERS&ROG%20Strix",
            "https://intentic.dev/phone/key#$LETTERS&ROG Strix",
            "https://intentic.dev/phone/key#$LETTERS&a&b",
            "https://intentic.dev/phone/key#$LETTERS&<b>",
            // Another page, site or scheme, or a query.
            "https://intentic.dev/phone/pair#$LETTERS",
            "https://intentic.dev/phone/key/x#$LETTERS",
            "https://intentic.dev/phone/key?k=1#$LETTERS",
            "https://intentic.dev.example/phone/key#$LETTERS",
            "http://intentic.dev/phone/key#$LETTERS",
            "intentic://phone/key#$LETTERS",
            "",
        ).forEach { assertEquals(it, none, KeyLink.read(it)) }
    }

    @Test
    fun aGroupThatDoesNotCheckIsNamed() {
        for (group in 0 until RecoveryKey.GROUPS) {
            for (at in 0 until RecoveryKey.SIZE) {
                val misread = LETTERS.toCharArray().also { letters ->
                    val was = letters[group * 5 + at]
                    letters[group * 5 + at] = RecoveryKey.LETTERS.first { it != was }
                }.concatToString()
                assertEquals("$misread", KeyLink.Read.Refused(group + 1), KeyLink.read("https://intentic.dev/phone/key#$misread&ROG"))
            }
        }
    }

    @Test
    fun twoGroupsSwappedAreCaughtByTheirPlace() {
        val swapped = LETTERS.substring(5, 10) + LETTERS.substring(0, 5) + LETTERS.substring(10)
        assertEquals(KeyLink.Read.Refused(1), KeyLink.read("https://intentic.dev/phone/key#$swapped"))
    }

    @Test
    fun eachGroupChecksAsThePcChecksIt() {
        LETTERS.chunked(5).forEachIndexed { g, five -> assertTrue(RecoveryKey.groupIsRight(five, g)) }
        assertFalse(RecoveryKey.groupIsRight("HBJUF", 1))
        assertFalse(RecoveryKey.groupIsRight("HBJU", 0))
        assertFalse(RecoveryKey.groupIsRight("hbjuf", 0))
        assertNull(RecoveryKey.wrongGroup(LETTERS))
        // Keys made as the PC makes them (its check, in another language) all pass.
        listOf("LFRBRDENBUHBDTRTDIDUTBEIL", "BRBIIBFKTEFEKGREHNENDBHVD", "TLUUUNKIGIIDKVELUKDRETGLB").forEach { assertNull(it, RecoveryKey.wrongGroup(it)) }
    }

    @Test
    fun aKeySaysNoLettersWhenPrintedOrLogged() {
        val key = key("https://intentic.dev/phone/key#$LETTERS&ROG")
        assertFalse(key.toString().contains("HBJUF"))
        assertFalse(KeyLink.read("https://intentic.dev/phone/key#$LETTERS").toString().contains("HBJUF"))
    }

    private companion object {
        const val LETTERS = "HBJUFRFKVRDICBNIJLJJVIEEK"
    }
}
