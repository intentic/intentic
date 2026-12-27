package dev.intentic.app.call

import android.content.pm.ServiceInfo
import android.media.AudioDeviceInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** What a call that is on takes of the phone: the service's types, and the device it is heard in. */
class OnCallTest {
    private val phone = listOf(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)

    @Test
    fun theServiceIsOfWhatTheCallMayUse() {
        val microphone = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        val camera = ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
        assertEquals(microphone, CallService.typesOf(video = false, microphone = true, camera = true))
        assertEquals(microphone or camera, CallService.typesOf(video = true, microphone = true, camera = true))
        // Android 14 ends an app whose service claims what the person has not let it use.
        assertEquals(microphone, CallService.typesOf(video = true, microphone = true, camera = false))
        assertEquals(0, CallService.typesOf(video = true, microphone = false, camera = false))
    }

    @Test
    fun aVideoCallIsOutLoudAndAVoiceOneAtTheEar() {
        assertEquals(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, CallSound.kindFor(phone, video = true))
        assertEquals(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE, CallSound.kindFor(phone, video = false))
    }

    @Test
    fun aHeadsetComesFirstAndTheWiredOneBeforeIt() {
        val both = phone + AudioDeviceInfo.TYPE_BLUETOOTH_SCO + AudioDeviceInfo.TYPE_WIRED_HEADSET
        assertEquals(AudioDeviceInfo.TYPE_WIRED_HEADSET, CallSound.kindFor(both, video = true))
        assertEquals(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, CallSound.kindFor(phone + AudioDeviceInfo.TYPE_BLUETOOTH_SCO, video = false))
    }

    @Test
    fun aTabletHasNoEarpiece() {
        assertEquals(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, CallSound.kindFor(listOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER), video = false))
        assertNull(CallSound.kindFor(emptyList(), video = false))
    }
}
