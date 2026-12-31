package dev.intentic.app.recovery

import dev.intentic.app.secret.KeyWrap
import java.io.File
import java.nio.file.Files
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// A plain JVM AES key stands in for the Keystore's: what is kept, how, and what keeping again does, are under test.
class KeptKeysTest {
    private val dir: File = Files.createTempDirectory("recovery-keys").toFile()
    private val file = File(dir, KeptKeys.FILE)
    private val secret: SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val wrap = KeyWrap { secret }
    private var now = 1_000L
    private val keys = KeptKeys(file, wrap) { now }

    private val strix = RecoveryKey("HBJUFRFKVRDICBNIJLJJVIEEK", "ROG Strix G731GV")
    private val strixNew = RecoveryKey("LFRBRDENBUHBDTRTDIDUTBEIL", "ROG Strix G731GV")
    private val office = RecoveryKey("BRBIIBFKTEFEKGREHNENDBHVD", "ThinkCentre M70q")
    private val unnamed = RecoveryKey("TLUUUNKIGIIDKVELUKDRETGLB", null)

    private fun kept(): List<KeptKeys.Kept> = (keys.read() as KeptKeys.Shelf.Keys).keys

    @Test
    fun nothingKeptIsAnEmptyShelfAndNoFile() {
        assertEquals(KeptKeys.Shelf.Keys(emptyList()), keys.read())
        assertEquals(0, keys.count())
        assertFalse(file.exists())
    }

    @Test
    fun aKeyIsKeptOnlyWrapped() {
        assertEquals(KeptKeys.Keeping.KEPT, keys.keep(strix))
        val written = file.readText()
        assertFalse("no group in the clear", strix.groups.any { it in written })
        assertFalse(written.contains("ROG Strix"))
        assertTrue(wrap.unwrap(written)!!.decodeToString().contains(strix.letters))
        assertFalse(File(dir, "${KeptKeys.FILE}.partial").exists())
        assertEquals(listOf(KeptKeys.Kept(strix, 1_000L, older = false)), kept())
    }

    @Test
    fun theSameKeyScannedAgainChangesNothing() {
        keys.keep(strix)
        val before = file.readBytes()
        val changed = file.lastModified()
        now = 9_000L
        assertEquals(KeptKeys.Keeping.ALREADY, keys.keep(strix))
        // Even under another name, as a PC renamed since.
        assertEquals(KeptKeys.Keeping.ALREADY, keys.keep(strix.copy(pc = "Desk")))
        assertArrayEquals("not written again", before, file.readBytes())
        assertEquals(changed, file.lastModified())
        assertEquals(listOf(KeptKeys.Kept(strix, 1_000L, older = false)), kept())
    }

    @Test
    fun severalPcsAreKeptNewestFirst() {
        keys.keep(strix)
        now = 2_000L
        keys.keep(office)
        now = 3_000L
        keys.keep(unnamed)
        assertEquals(listOf(unnamed, office, strix), kept().map { it.key })
        assertTrue(kept().none { it.older })
        assertEquals(3, keys.count())
    }

    @Test
    fun aPcsNewKeyIsKeptBesideItsOldOneWhichSaysItIsOlder() {
        keys.keep(strix)
        now = 2_000L
        keys.keep(office)
        now = 3_000L
        assertEquals(KeptKeys.Keeping.KEPT, keys.keep(strixNew))
        assertEquals(
            listOf(KeptKeys.Kept(strixNew, 3_000L, false), KeptKeys.Kept(office, 2_000L, false), KeptKeys.Kept(strix, 1_000L, true)),
            kept(),
        )
    }

    @Test
    fun twoPcsWithNoNameAreNotOneAnothersOlder() {
        keys.keep(unnamed)
        now = 2_000L
        keys.keep(RecoveryKey(strix.letters, null))
        assertTrue(kept().none { it.older })
    }

    @Test
    fun removingOneKeepsTheOthers() {
        keys.keep(strix)
        now = 2_000L
        keys.keep(office)
        keys.remove(strix.letters)
        assertEquals(listOf(office), kept().map { it.key })
        assertEquals(1, keys.count())
        keys.remove(office.letters)
        assertEquals(0, keys.count())
        assertEquals(KeptKeys.Shelf.Keys(emptyList()), keys.read())
    }

    @Test
    fun anotherKeeperOnTheSameFileReadsTheSameKeys() {
        keys.keep(strix)
        assertEquals(listOf(strix), (KeptKeys(file, wrap).read() as KeptKeys.Shelf.Keys).keys.map { it.key })
    }

    @Test
    fun aFileThisPhoneCannotOpenIsSaidAndSetAsideNeverWrittenOver() {
        keys.keep(strix)
        val old = file.readText()
        val other = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val lost = KeptKeys(file, KeyWrap { other })
        assertEquals(KeptKeys.Shelf.Unreadable, lost.read())
        assertNull("no count to show", lost.count())
        lost.remove(strix.letters)
        assertEquals("removing writes nothing over it", old, file.readText())
        assertEquals(KeptKeys.Keeping.KEPT, lost.keep(office))
        assertEquals(old, File(dir, "${KeptKeys.FILE}.unreadable").readText())
        assertEquals(listOf(office), (lost.read() as KeptKeys.Shelf.Keys).keys.map { it.key })
    }

    @Test
    fun aDamagedFileIsUnreadable() {
        file.writeText(wrap.wrap("not a list".encodeToByteArray()))
        assertEquals(KeptKeys.Shelf.Unreadable, keys.read())
        file.writeText("garbage")
        assertEquals(KeptKeys.Shelf.Unreadable, keys.read())
    }

    @Test
    fun keptKeysSayNoLettersWhenPrintedOrLogged() {
        keys.keep(strix)
        val said = "${keys.read()}"
        assertFalse(said, strix.groups.any { it in said })
    }
}
