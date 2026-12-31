package dev.intentic.app

import android.app.Activity
import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import dev.intentic.app.recovery.KeptKeys
import dev.intentic.app.recovery.KeyLink
import dev.intentic.app.recovery.PhoneLock
import dev.intentic.app.recovery.RecoveryKey
import dev.intentic.app.recovery.RecoveryKeyActivity
import dev.intentic.app.secret.KeyWrap
import java.io.File
import java.time.LocalDate
import java.time.ZoneId
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/**
 * Preview builds only. The recovery keys of Intentic OS PCs, kept in a file of the preview's own (never this build's), with
 * the phone's lock stood in for. `adb shell am start -n dev.intentic.app.debug/dev.intentic.app.PreviewKeys --es state <state>`:
 * `scanned` a PC's code just opened (`--then 'tap Keep on this phone'` keeps it), `unnamed` one from a PC with no name,
 * `again` one already kept, `newer` a PC's new key while its old one is kept, `wrong` a code whose third group does not
 * check, `nolink` a link with no key; opened from the app: `one` key, `list` of three (one an older key of the same PC),
 * `none` and `unreadable` (kept under a Keystore key this phone no longer has). `--es lock` is how the phone's lock answers:
 * `given` (the default), `cancel`, `refuse` or `none` (the phone has no lock). Any preview takes `--es keys one|list|none`
 * for what is kept while it shows: `first --es keys list` is the sign-in screen with its way to them.
 */
class PreviewKeys : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PreviewStage.from(this)
        val state = intent.getStringExtra("state") ?: "scanned"
        val shelf = when (state) {
            "again", "one", "newer" -> "one"
            "list" -> "list"
            "unreadable" -> "unreadable"
            else -> "none"
        }
        stand(this, shelf, intent.getStringExtra("lock") ?: "given")
        val link = when (state) {
            "scanned", "again" -> "${KeyLink.PAGE}#$STRIX&ROG+Strix+G731GV"
            "unnamed" -> "${KeyLink.PAGE}#$THINKCENTRE"
            "newer" -> "${KeyLink.PAGE}#$NEWER&ROG+Strix+G731GV"
            // The third group's first letter misread: C for D.
            "wrong" -> "${KeyLink.PAGE}#${STRIX.replaceRange(10, 11, "C")}&ROG+Strix+G731GV"
            "nolink" -> "${KeyLink.PAGE}#"
            else -> null
        }
        startActivity(link?.let { RecoveryKeyActivity.scanned(this, KeyLink.read(it)) } ?: RecoveryKeyActivity.intent(this))
        finish()
    }

    companion object {
        // Three keys whose every group checks, as an Intentic OS PC makes them.
        private const val STRIX = "HBJUFRFKVRDICBNIJLJJVIEEK"
        private const val NEWER = "LFRBRDENBUHBDTRTDIDUTBEIL"
        private const val THINKCENTRE = "BRBIIBFKTEFEKGREHNENDBHVD"

        // The preview's own key, for the life of its process: its file is written anew each time.
        private val key: SecretKey by lazy { KeyGenerator.getInstance("AES").apply { init(256) }.generateKey() }

        /**
         * Kept while a preview shows: `one`, `list`, `none` or `unreadable`, under a lock that answers [lock]; null gives
         * the build's own keys and the phone's own lock back.
         */
        fun stand(context: Context, shelf: String?, lock: String = "given") {
            if (shelf == null) {
                KeptKeys.use(null)
                PhoneLock.used = PhoneLock.Android
                return
            }
            val file = File(context.cacheDir, "preview-recovery-keys").apply { delete() }
            var day = LocalDate.of(2026, 12, 30)
            val keys = KeptKeys(file, KeyWrap { key }, clock = { day.atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli() })
            fun keep(letters: String, pc: String?, on: LocalDate) {
                day = on
                keys.keep(RecoveryKey(letters, pc))
            }
            when (shelf) {
                "one" -> keep(STRIX, "ROG Strix G731GV", LocalDate.of(2026, 3, 14))
                "list" -> {
                    keep(STRIX, "ROG Strix G731GV", LocalDate.of(2026, 3, 14))
                    keep(THINKCENTRE, "ThinkCentre M70q", LocalDate.of(2026, 11, 2))
                    keep(NEWER, "ROG Strix G731GV", LocalDate.of(2026, 12, 28))
                }
                "unreadable" -> file.writeText("AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAA")
            }
            KeptKeys.use(keys)
            PhoneLock.used = Lock(lock)
        }
    }

    // The phone's lock, answered at once as [how] says.
    private class Lock(private val how: String) : PhoneLock {
        override fun has(activity: ComponentActivity) = how != "none"

        override fun ask(activity: ComponentActivity, title: String, done: (given: Boolean, why: CharSequence?) -> Unit) {
            Handler(Looper.getMainLooper()).post {
                when (how) {
                    "given" -> done(true, null)
                    "refuse" -> done(false, "Too many attempts. Try again in 30 seconds.")
                    else -> done(false, null)
                }
            }
        }
    }
}
