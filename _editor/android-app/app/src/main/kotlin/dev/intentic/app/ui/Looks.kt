package dev.intentic.app.ui

import android.app.Activity
import android.content.Context
import android.content.res.Configuration
import android.os.Build
import android.view.ContextThemeWrapper
import dev.intentic.app.R

/**
 * The look the app wears, one of the web's (Settings ▸ Appearance): `system` follows the phone, `light` and `dark` pin a
 * scheme, and `sanctum`, `silver` and `sunset` are the web's dark skins; Sunset is the default. The native screens have
 * two night looks (scripts/theme.mjs): Sunset's own slate, and Sanctum's stone, which `dark`, `sanctum` and `silver` draw
 * as. The web's settings change it (the WebView's `setLook`), it is kept across starts, and the WebView is handed it on
 * its first load.
 *
 * Android picks a set of colours by the phone's configuration, which knows day and night and no third. So under Sunset an
 * activity's own configuration also says a country code no network has ([DUSK]), and Sunset's colours are the resources for it
 * (`values-mcc998-night`): every colour, theme and drawable finds them by itself, as it finds the night's.
 */
object Looks {
    private const val DEFAULT = "sunset"
    private const val PREFS = "look"
    private const val KEY = "look"
    private const val DUSK = 998
    val NAMES = setOf("system", "light", "dark", "sanctum", "silver", "sunset")

    @Volatile var name = DEFAULT
        private set

    /** Night over the phone's own setting, or null to follow it. */
    @Volatile var night: Boolean? = null

    /** Moves on with every change, so a screen made before it knows to be made again. */
    @Volatile var generation = 0
        private set

    fun load(context: Context) {
        choose(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, DEFAULT) ?: DEFAULT, null)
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
        if (name == "sunset") worn.mcc = DUSK
        activity.applyOverrideConfiguration(worn)
    }

    /** Whether [context], an activity's, wears Sunset: its picture stands behind the board. */
    fun dusk(context: Context): Boolean = context.resources.configuration.mcc == DUSK

    /**
     * Names the window Android draws before the app's next first frame, after the look worn now: the system draws it in the
     * phone's own day or night. (2026-12-26) A phone by day opened Sunset on a cream screen. Android 12 on; it is kept.
     */
    fun starting(activity: Activity) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        activity.splashScreen.setSplashScreenTheme(
            when (name) {
                "sunset" -> R.style.Starting_Sunset
                "light" -> R.style.Starting_Light
                "system" -> R.style.Starting
                else -> R.style.Starting_Dark
            },
        )
    }

    /** An activity made under an older look is made again: called from its onResume with the generation it was made in. */
    fun refresh(activity: Activity, madeIn: Int) {
        if (madeIn != generation) activity.recreate()
    }
}
