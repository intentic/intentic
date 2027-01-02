package dev.intentic.device.rules

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.telecom.TelecomManager
import java.util.concurrent.ConcurrentHashMap

/**
 * The apps on this phone as the rules see them: which a person can open, which no rule may ever close, and which windows
 * are no app at all. "Every app but these" is only as good as this list, which is why the direct build may see every
 * package (QUERY_ALL_PACKAGES).
 */
class PhoneApps(private val context: Context) {
    private val packages: PackageManager = context.packageManager
    private val names = ConcurrentHashMap<String, String>()
    private val builtInCache = ConcurrentHashMap<String, Boolean>()
    private val screenCache = ConcurrentHashMap<String, Boolean>()

    @Volatile
    private var openable = Held<Set<String>>(OPENABLE_MS)

    @Volatile
    private var staticNever = Held<Set<String>>(OPENABLE_MS)

    @Volatile
    private var defaultHome = Held<String?>(NEVER_MS)

    @Volatile
    private var never = Held<Set<String>>(NEVER_MS)

    /** What was looked up, and until when it is believed: Android tells of a new app, but not of a new default keyboard. */
    private class Held<T>(private val forMs: Long) {
        private var value: T? = null
        private var resolved = false
        private var at = 0L

        @Synchronized
        fun get(look: () -> T): T {
            val now = SystemClock.elapsedRealtime()
            if (resolved && now - at < forMs) {
                @Suppress("UNCHECKED_CAST")
                return value as T
            }
            return look().also {
                value = it
                resolved = true
                at = now
            }
        }
    }

    fun changed() {
        openable = Held(OPENABLE_MS)
        staticNever = Held(OPENABLE_MS)
        defaultHome = Held(NEVER_MS)
        never = Held(NEVER_MS)
        names.clear()
        builtInCache.clear()
        screenCache.clear()
    }

    fun openable(): Set<String> = openable.get { handling(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)) - context.packageName }

    fun never(): Set<String> = never.get(::lookUpNever)

    private fun lookUpStaticNever(): Set<String> {
        val dial = Intent(Intent.ACTION_DIAL, Uri.parse("tel:112"))
        val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        return buildSet {
            add(context.packageName)
            addAll(ALWAYS_OPEN)
            addAll(handling(dial).filter(::builtIn))
            EMERGENCY.forEach { addAll(handling(Intent(it)).filter(::builtIn)) }
            addAll(handling(home).filter(::builtIn))
            defaultFor(Intent(Settings.ACTION_SETTINGS))?.let(::add)
            defaultFor(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))?.let(::add)
        }
    }

    private fun lookUpNever(): Set<String> {
        val base = staticNever.get(::lookUpStaticNever)
        val telecom = context.getSystemService(TelecomManager::class.java)
        val keyboard = Settings.Secure.getString(context.contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)?.substringBefore('/')?.ifEmpty { null }
        val dialer = telecom?.defaultDialerPackage
        val systemDialer = if (Build.VERSION.SDK_INT >= 29) telecom?.systemDialerPackage else null
        val home = currentHome()
        if ((dialer == null || dialer in base) &&
            (systemDialer == null || systemDialer in base) &&
            (home == null || home in base) &&
            (keyboard == null || keyboard in base)
        ) {
            return base
        }
        return buildSet(base.size + 4) {
            addAll(base)
            // The dialler in use, and the phone's own: an emergency call must work whatever the first one is.
            dialer?.let(::add)
            systemDialer?.let(::add)
            // The home screen in use, and the phone's own under it. An app that merely says it could be one is an app.
            home?.let(::add)
            keyboard?.let(::add)
        }
    }

    private fun currentHome(): String? = defaultHome.get { defaultFor(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)) }

    /**
     * Whether a window of [pkg] is an app somebody is using. The notification shade, the keyboard, a permission question and
     * the share sheet are the phone's own parts, shown over an app that is still the one in use.
     */
    fun isApp(pkg: String): Boolean = pkg in openable() || !builtIn(pkg)

    fun isHome(pkg: String): Boolean = pkg == context.packageName || pkg == currentHome()

    /** Whether [window] is one of [pkg]'s own screens, rather than something it floats over another app. */
    fun isScreen(pkg: String, window: String?): Boolean {
        if (window == null) {
            return false
        }
        val key = "$pkg/$window"
        screenCache[key]?.let { return it }
        val found = try {
            packages.getActivityInfo(android.content.ComponentName(pkg, window), PackageManager.MATCH_DISABLED_COMPONENTS)
            true
        } catch (ignored: PackageManager.NameNotFoundException) {
            false
        }
        if (screenCache.size < MAX_SCREEN_CACHE) {
            screenCache[key] = found
        }
        return found
    }

    fun label(pkg: String): String =
        names.getOrPut(pkg) {
            try {
                packages.getApplicationLabel(packages.getApplicationInfo(pkg, 0)).toString()
            } catch (ignored: PackageManager.NameNotFoundException) {
                pkg
            }
        }

    /** Apps put on this phone after it was made, by name: a phone's own apps are not installed or removed. */
    fun added(): Map<String, String> {
        val result = LinkedHashMap<String, String>()
        for (info in packages.getInstalledApplications(0)) {
            if (info.flags and ApplicationInfo.FLAG_SYSTEM == 0 && info.packageName != context.packageName) {
                val appLabel = names[info.packageName] ?: packages.getApplicationLabel(info).toString().also { names[info.packageName] = it }
                result[info.packageName] = appLabel
            }
        }
        return result
    }

    private fun builtIn(pkg: String): Boolean =
        builtInCache.getOrPut(pkg) {
            try {
                packages.getApplicationInfo(pkg, 0).flags and ApplicationInfo.FLAG_SYSTEM != 0
            } catch (ignored: PackageManager.NameNotFoundException) {
                false
            }
        }

    // Asking for everything that answers an intent, with nothing left out because it is suspended or not the default.
    private fun handling(intent: Intent): Set<String> = packages.queryIntentActivities(intent, PackageManager.MATCH_ALL).map { it.activityInfo.packageName }.toSet()

    private fun defaultFor(intent: Intent): String? = packages.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName

    companion object {
        private const val OPENABLE_MS = 10 * 60_000L
        private const val NEVER_MS = 10_000L
        private const val MAX_SCREEN_CACHE = 512

        private val EMERGENCY = listOf("com.android.phone.EmergencyDialer.DIAL", "android.telephony.action.EMERGENCY_ASSISTANCE")

        /** By name, for the ones no intent finds: where calls, consent, settings and this app itself live. */
        private val ALWAYS_OPEN = DeviceOwner.INTENTIC + listOf(
            "android",
            "com.android.phone",
            "com.android.server.telecom",
            "com.android.incallui",
            "com.android.dialer",
            "com.google.android.dialer",
            "com.samsung.android.dialer",
            "com.samsung.android.incallui",
            "com.android.emergency",
            "com.google.android.apps.safetyhub",
            "com.sec.android.app.safetyassurance",
            "com.android.settings",
            "com.android.systemui",
            "com.android.permissioncontroller",
            "com.google.android.permissioncontroller",
            "com.android.packageinstaller",
            "com.google.android.packageinstaller",
        )
    }
}
