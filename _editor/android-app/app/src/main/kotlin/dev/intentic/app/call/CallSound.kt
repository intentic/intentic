package dev.intentic.app.call

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.annotation.RequiresApi

/**
 * Where a call is heard while it is on: in the headset where one is on, else out loud for a video call and at the ear for
 * a voice one, and again as a headset comes or goes. The WebView sends every call to the loudspeaker by itself, so its
 * choice is put right as it makes it. What else was playing stops for the call, which a WebView of 2021 (91) did not see
 * to and one of 2025 (133) does. The phone has its own sound back with [close].
 */
internal class CallSound(context: Context) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .build()
    private var video = false

    // How often the WebView's choice is put right before it is let be, counted again for each choice of ours.
    private var corrections = 0

    private val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) = choose()
        override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) = choose()
    }
    private val moved: Any? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) AudioManager.OnCommunicationDeviceChangedListener { now -> correct(now) } else null

    init {
        audio.requestAudioFocus(focus)
        audio.mode = AudioManager.MODE_IN_COMMUNICATION
        audio.registerAudioDeviceCallback(devices, main)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audio.addOnCommunicationDeviceChangedListener(main::post, moved as AudioManager.OnCommunicationDeviceChangedListener)
    }

    fun route(video: Boolean) {
        this.video = video
        choose()
    }

    private fun choose() {
        corrections = 0
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) wanted()?.let(audio::setCommunicationDevice) else chooseBefore12()
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private fun wanted(): AudioDeviceInfo? {
        val here = audio.availableCommunicationDevices
        val kind = kindFor(here.map { it.type }, video)
        return here.firstOrNull { it.type == kind }
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private fun correct(now: AudioDeviceInfo?) {
        val wanted = wanted() ?: return
        if (now?.type == wanted.type || corrections >= CORRECTIONS) return
        corrections += 1
        audio.setCommunicationDevice(wanted)
    }

    @Suppress("DEPRECATION")
    private fun chooseBefore12() {
        val kind = kindFor(audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { it.type }, video)
        val bluetooth = kind == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
        if (bluetooth) audio.startBluetoothSco() else audio.stopBluetoothSco()
        audio.isBluetoothScoOn = bluetooth
        audio.isSpeakerphoneOn = kind == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
    }

    fun close() {
        audio.unregisterAudioDeviceCallback(devices)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            audio.removeOnCommunicationDeviceChangedListener(moved as AudioManager.OnCommunicationDeviceChangedListener)
            audio.clearCommunicationDevice()
        } else {
            @Suppress("DEPRECATION")
            run {
                audio.isBluetoothScoOn = false
                audio.stopBluetoothSco()
                audio.isSpeakerphoneOn = false
            }
        }
        // This app's ask for the phone, taken back; not what the phone was in before, which may be another app's call.
        audio.mode = AudioManager.MODE_NORMAL
        audio.abandonAudioFocusRequest(focus)
    }

    companion object {
        private const val CORRECTIONS = 3

        // By the wire first: it was plugged in for this.
        private val HEADSETS = listOf(
            AudioDeviceInfo.TYPE_WIRED_HEADSET,
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
            AudioDeviceInfo.TYPE_USB_HEADSET,
            AudioDeviceInfo.TYPE_BLE_HEADSET,
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
            AudioDeviceInfo.TYPE_HEARING_AID,
        )

        /** The kind of device, of those [here], a call is heard in; null leaves it to Android. A tablet has no earpiece. */
        fun kindFor(here: List<Int>, video: Boolean): Int? {
            val own = listOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, AudioDeviceInfo.TYPE_BUILTIN_EARPIECE)
            return (HEADSETS + if (video) own else own.reversed()).firstOrNull { it in here }
        }
    }
}
