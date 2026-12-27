package dev.intentic.app.web

import android.Manifest
import android.webkit.PermissionRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Who among the pages in the web screen may ask for the microphone and the camera, and for what else nobody may. */
class MediaAccessTest {
    private val origin = "https://app.intentic.dev"

    private fun needed(asker: String, vararg resources: String) = MediaAccess.needed(origin, asker, resources.toList())

    @Test
    fun theWebEditorMayAskForBoth() {
        assertEquals(listOf(Manifest.permission.RECORD_AUDIO), needed("https://app.intentic.dev/", PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        assertEquals(
            listOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO),
            needed("https://app.intentic.dev", PermissionRequest.RESOURCE_VIDEO_CAPTURE, PermissionRequest.RESOURCE_AUDIO_CAPTURE),
        )
    }

    @Test
    fun nobodyElseMay() {
        assertNull(needed("https://port-a.example.dev/", PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        assertNull(needed("https://app.intentic.dev.example.com/", PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        assertNull(needed("http://app.intentic.dev/", PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        assertNull(needed("https://app.intentic.dev:8443/", PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        assertNull(needed("", PermissionRequest.RESOURCE_AUDIO_CAPTURE))
    }

    @Test
    fun anythingBesideThemIsRefusedWhole() {
        assertNull(needed("https://app.intentic.dev/", PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID))
        assertNull(needed("https://app.intentic.dev/", PermissionRequest.RESOURCE_AUDIO_CAPTURE, PermissionRequest.RESOURCE_MIDI_SYSEX))
        assertNull(needed("https://app.intentic.dev/"))
    }
}
