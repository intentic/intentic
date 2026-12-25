package dev.intentic.app.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// The addresses `nativeApp.ts`'s downloadAddress writes: the file's name after `#save=`, escaped as encodeURIComponent does.
class DownloadsTest {
    private val file = "https://box.example/workspace/media?ticket=t"

    @Test
    fun aDownloadIsSavedUnderTheNameThePageGaveIt() {
        assertEquals("handover.docx", savedName("$file#save=handover.docx"))
        assertEquals("Q3 wyniki + plan.xlsx", savedName("$file#save=Q3%20wyniki%20%2B%20plan.xlsx"))
        assertEquals("żółw #2.pdf", savedName("$file#save=%C5%BC%C3%B3%C5%82w%20%232.pdf"))
    }

    @Test
    fun anAddressThatAsksForNoNameIsNotSaved() {
        assertNull(savedName(file))
        assertNull(savedName("$file#top"))
        assertNull(savedName("$file#save="))
        assertNull(savedName("$file#save=%zz"))
    }

    @Test
    fun aNameIsNeverAPathNorHoldsWhatStorageRefuses() {
        assertEquals("passwd", savedName("$file#save=..%2F..%2Fetc%2Fpasswd"))
        assertNull(savedName("$file#save=docs%2F.."))
        assertNull(savedName("$file#save=docs%2F"))
        assertEquals("a_b_c.txt", savedName("$file#save=a%3Ab%3Fc.txt"))
    }
}
