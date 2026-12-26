package dev.intentic.app.ui

import android.app.Activity
import android.content.Context
import android.content.res.Configuration
import android.view.ContextThemeWrapper

/**
 * The look the app wears, one of the web's (Settings ▸ Appearance): `system` follows the phone, `light` and `dark` pin a
 * scheme, and `sanctum`, `silver` and `sunset` are the web's dark skins; Sunset is the default. The native screens have one night look, Sanctum's
 * (scripts/theme.mjs), which `dark`, `sanctum`, `silver` and `sunset` all draw as. The web's settings change it (the
 * WebView's `setLook`), it is kept across starts, and the WebView is handed it on its first load.
 */
object Looks {
    private const val PREFS = "look"
    private const val KEY = "look"
    val NAMES = setOf("system", "light", "dark", "sanctum", "silver", "sunset")

    @Volatile var name = "sunset"
        private set

    /** Night over the phone's own setting, or null to follow it. */
    @Volatile var night: Boolean? = null

    /** Moves on with every change, so a screen made before it knows to be made again. */
    @Volatile var generation = 0
        private set

    fun load(context: Context) {
        choose(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "sunset") ?: "sunset", null)
    }

    /** Wears [look] app-wide, and keeps it when [context] is given. A word not among [NAMES] is ignored. */
    fun choose(look: String, context: Context?) {
        if (look !in NAMES) return
        context?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)?.edit()?.putString(KEY, look)?.apply()
        if (look == name && generation > 0) return
        name = look
        night = when (look) {
            "light" -> false
            "dark", "sanctum", "silver", "sunset" -> true
            else -> null
        }
        generation++
    }

    /** What a preview has the screens wear over the phone's own settings (its size of text); null in use. */
    @Volatile var trial: Configuration? = null

    /** Called from an activity's attachBaseContext, before anything reads its resources. */
    fun apply(activity: ContextThemeWrapper, base: Configuration) {
        val night = night
        val trial = trial
        if (night == null && trial == null) return
        val worn = if (trial == null) Configuration() else Configuration(trial)
        if (night != null) {
            val mode = if (night) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
            worn.uiMode = (base.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or mode
        }
        activity.applyOverrideConfiguration(worn)
    }

    /** An activity made under an older look is made again: called from its onResume with the generation it was made in. */
    fun refresh(activity: Activity, madeIn: Int) {
        if (madeIn != generation) activity.recreate()
    }
}
