package dev.intentic.app.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PhoneSettingsTest {
    @Test
    fun offersALanguageWhereAndroidKeepsOneForAnApp() {
        assertEquals("notifications", PhoneSettings.offered(sdk = 32))
        assertEquals("notifications,language", PhoneSettings.offered(sdk = 33))
    }

    @Test
    fun wearsOnlyALanguageItIsWrittenIn() {
        assertEquals("pl", PhoneSettings.languageOf("pl"))
        assertNull(PhoneSettings.languageOf("ja"))
        assertNull(PhoneSettings.languageOf(""))
    }
}
