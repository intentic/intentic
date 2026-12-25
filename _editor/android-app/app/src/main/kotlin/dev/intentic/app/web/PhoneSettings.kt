package dev.intentic.app.web

import android.app.LocaleManager
import android.os.Build
import android.os.LocaleList
import androidx.activity.ComponentActivity
import dev.intentic.app.push.NotifyPermission

/**
 * What a page may change on this phone: whether it shows the app's notifications, and the language the app wears. Android
 * keeps both, so the page asks (`nativeApp.ts`'s `notifications` and `setLanguage`), told by its address which of them this
 * phone has to change ([offered]).
 */
internal object PhoneSettings {
    private val LANGUAGES = setOf("en", "de", "es", "fr", "pl")

    /** For `&settings=`: a language of the app's own came with Android 13; before it the app wears the phone's. */
    fun offered(sdk: Int = Build.VERSION.SDK_INT): String = if (sdk >= Build.VERSION_CODES.TIRAMISU) "notifications,language" else "notifications"

    /** The language a page names, or null for one the app is not written in. */
    fun languageOf(tag: String): String? = tag.takeIf(LANGUAGES::contains)

    fun notifications(activity: ComponentActivity) = NotifyPermission.press(activity) {}

    /** Android keeps it for the app and makes every screen again in it; the warm page hears `languagechange`. */
    fun language(activity: ComponentActivity, tag: String) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val language = languageOf(tag) ?: return
        activity.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags(language)
    }
}
