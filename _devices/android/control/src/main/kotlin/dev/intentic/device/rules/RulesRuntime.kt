package dev.intentic.device.rules

import android.app.Activity
import android.app.AlarmManager
import android.app.Application
import android.app.KeyguardManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.SharedPreferences
import android.database.ContentObserver
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.accessibilityservice.AccessibilityService
import android.util.Log
import android.widget.LinearLayout
import androidx.core.content.ContextCompat
import dev.intentic.device.Graph
import dev.intentic.device.link.LinkState
import dev.intentic.device.store.KeyValue
import dev.intentic.device.tools.NoticeRecord
import dev.intentic.device.touch.ServiceSetting
import dev.intentic.device.touch.TouchService
import dev.intentic.device.ui.Ui
import org.json.JSONObject
import java.io.File
import java.time.ZoneId
import java.util.UUID

/**
 * [KeyValue] that is on the disk before it answers. The rules' own few values: a release half done, or an app closed, must
 * be known to the next process whatever ended this one.
 */
private class DurablePrefs(private val prefs: SharedPreferences) : KeyValue {
    override fun getString(key: String): String? = prefs.getString(key, null)

    override fun putString(key: String, value: String?) = write(prefs.getString(key, null) != value) { if (value == null) it.remove(key) else it.putString(key, value) }

    override fun getBoolean(key: String, default: Boolean): Boolean = prefs.getBoolean(key, default)

    override fun putBoolean(key: String, value: Boolean) = write(!prefs.contains(key) || prefs.getBoolean(key, false) != value) { it.putBoolean(key, value) }

    override fun getLong(key: String, default: Long): Long = prefs.getLong(key, default)

    override fun putLong(key: String, value: Long) = write(!prefs.contains(key) || prefs.getLong(key, 0) != value) { it.putLong(key, value) }

    private inline fun write(differs: Boolean, change: (SharedPreferences.Editor) -> Unit) {
        if (differs) {
            prefs.edit().also(change).commit()
        }
    }
}

private object PhoneClock : RuleClock {
    override fun wall(): Long = System.currentTimeMillis()

    override fun elapsed(): Long = SystemClock.elapsedRealtime()

    override fun zone(): ZoneId = ZoneId.systemDefault()
}

/**
 * The rules wired to this phone: the keeper, the thread it works on, and everything that wakes it (the listening service,
 * the screen, apps coming and going, time, a restart). On a phone that was never sent a rule none of it is started: a cold
 * start reads one small preferences file and stops there.
 */
object RulesRuntime : PhoneRules {
    private lateinit var app: Application
    private val main = Handler(Looper.getMainLooper())
    private val worker by lazy { Handler(HandlerThread("intentic-rules").apply { start() }.looper) }
    private val kv by lazy { DurablePrefs(app.getSharedPreferences("intentic_rules", Context.MODE_PRIVATE)) }
    private val apps by lazy { PhoneApps(app) }
    private val owner by lazy { DeviceOwner(app, kv) }
    val notifier by lazy { RulesNotifier(app) }
    private val keeperHolder = lazy { RulesKeeper(kv, SignalLog(File(app.filesDir, "signals.jsonl")) { UUID.randomUUID().toString() }, PhoneClock, Phone) }
    val keeper: RulesKeeper by keeperHolder

    private val startedAt = SystemClock.elapsedRealtime()

    private val kept by lazy { KeptServices(app) }

    /**
     * One of this app's accessibility services. Android letting go of it is not always somebody switching it off: it does so
     * for a few seconds of its own accord too (a testing tool reading the screen, a service it starts again).
     */
    private class Watched(private val bound: () -> Boolean, private val service: String) {
        private var was = false
        private var goneAt = startedAt

        /**
         * Whether it runs, or null while that is not certain. Switched off in Android's settings is certain at once; only "on,
         * and not here yet" is worth waiting for, at a start and after a gap alike: whoever manages the phone is told of a
         * loss, and one of a few seconds is none.
         */
        fun state(): Boolean? {
            val now = SystemClock.elapsedRealtime()
            if (bound()) {
                was = true
                return true
            }
            if (was) {
                was = false
                goneAt = now
                worker.postDelayed(::checkAccess, SETTLE_MS + 1_000)
            }
            return if (now - goneAt > SETTLE_MS || !switchedOn(service)) false else null
        }
    }

    private val hearing = Watched({ ListenService.instance != null }, ListenService::class.java.name)
    private val touching = Watched({ TouchService.instance != null }, TouchService::class.java.name)

    @Volatile
    private var awake = false

    internal val isAwake: Boolean get() = awake

    private var staying = false

    @Volatile
    private var heardAt = 0L

    private val tick = Runnable { keeper.apply() }

    fun start(application: Application) {
        app = application
        if (RulesKeeper.concerns(kv)) {
            rouse()
        }
    }

    /** There are rules here, or were a moment ago: hear what they need. Once per process. */
    private fun rouse() {
        if (awake) {
            return
        }
        awake = true
        worker.post {
            keeper.start(Graph.pairings.held())
            keeper.screen(screenOn())
            keeper.appsChanged()
            standing()
        }
        val screen = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_USER_PRESENT)
        }
        ContextCompat.registerReceiver(app, screenReceiver, screen, ContextCompat.RECEIVER_NOT_EXPORTED)
        val installed = IntentFilter().apply {
            addAction(Intent.ACTION_PACKAGE_ADDED)
            addAction(Intent.ACTION_PACKAGE_REMOVED)
            addDataScheme("package")
        }
        ContextCompat.registerReceiver(app, appsReceiver, installed, ContextCompat.RECEIVER_NOT_EXPORTED)
        // Notification access and the touch service come and go through the library, which says so here.
        Graph.changes.add { worker.post(::checkAccess) }
        val switched = object : ContentObserver(worker) {
            override fun onChange(selfChange: Boolean) = checkAccess()
        }
        app.contentResolver.registerContentObserver(Settings.Secure.getUriFor(Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES), false, switched)
        // Android binds this app's services some seconds after it starts it, so nothing is called lost before then.
        worker.postDelayed(::checkAccess, SETTLE_MS + 1_000)
    }

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val on = screenOn()
            worker.post {
                keeper.screen(on)
                if (on) checkIn()
            }
        }
    }

    private val appsReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            // An update removes and adds the app in one breath: it neither came nor went.
            if (intent.action == Intent.ACTION_PACKAGE_REMOVED && intent.getBooleanExtra(Intent.EXTRA_REPLACING, false)) {
                return
            }
            worker.post {
                apps.changed()
                keeper.appsChanged()
            }
        }
    }

    // Lit but locked shows no app, only the lock screen over one.
    private fun screenOn(): Boolean =
        app.getSystemService(PowerManager::class.java).isInteractive && !app.getSystemService(KeyguardManager::class.java).isKeyguardLocked

    // --- what the phone says ----------------------------------------------------------------------------------------------

    /** The listening service came or went. */
    fun listening() {
        worker.post {
            if (awake) {
                keeper.screen(screenOn())
                keeper.apply()
            }
            checkAccess()
            Graph.changes.fire()
        }
    }

    fun heard(event: Heard) {
        if (!awake) {
            return
        }
        worker.post {
            val pkg = event.pkg
            if (!apps.isApp(pkg)) {
                return@post
            }
            when (event.what) {
                Heard.What.WINDOW -> when {
                    apps.isHome(pkg) -> keeper.front(null)
                    // Something an app floats over another (a chat bubble, a banner) does not make it the one in use.
                    apps.isScreen(pkg, event.window) -> keeper.front(pkg)
                }
                Heard.What.SCROLLED -> keeper.scrolled(pkg)
                // A key of the keyboard is not a tap in the keyboard's app, nor a press on the home screen one in an app.
                Heard.What.TAPPED -> if (pkg !in apps.never()) keeper.tapped(pkg)
                Heard.What.TYPED -> if (pkg !in apps.never()) keeper.typed(pkg)
            }
        }
    }

    /** Something outside may have changed what holds: a restart, the clock, being made the owner. */
    fun look() {
        if (!awake) {
            return
        }
        worker.post {
            apps.changed()
            keeper.screen(screenOn())
            keeper.appsChanged()
            standing()
        }
    }

    /** Whether the phone can still do what its rules need, once Android has had the time to start what it starts. */
    private fun checkAccess() {
        if (!awake) {
            return
        }
        // First: what this app may switch back on is not lost.
        if (keeper.manager() != null) {
            kept.switchOn()
        }
        val settled = SystemClock.elapsedRealtime() - startedAt > SETTLE_MS
        keeper.access(hearing.state(), if (settled || Graph.notices.connected) Graph.notices.connected else null, touching.state(), notifier.visible())
    }

    fun listeningSwitchedOn(): Boolean = switchedOn(ListenService::class.java.name)

    private fun switchedOn(service: String): Boolean =
        ServiceSetting.enabled(Settings.Secure.getString(app.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES), app.packageName, service)

    // --- the wire -----------------------------------------------------------------------------------------------------------

    /** Asked on every call and by screens, on phones that were never sent a rule too, where the keeper is not made for it. */
    override fun manager(): String? = if (keeperHolder.isInitialized() || RulesKeeper.concerns(kv)) keeper.manager() else null

    override fun facts(): RulesFacts {
        if (!keeperHolder.isInitialized() && !RulesKeeper.concerns(kv)) {
            val listening = ListenService.instance != null
            val off = kv.getBoolean("off", false)
            return RulesFacts(
                revision = kv.getLong("revision", 0),
                management = kv.getString("management") ?: Management.NONE.key,
                enforcement = if (listening && !off) "basic" else "none",
                watching = listening,
            )
        }
        return keeper.facts()
    }

    override fun sectionKey(): Any? {
        if (!keeperHolder.isInitialized() && !RulesKeeper.concerns(kv)) {
            return null
        }
        val summary = keeper.sectionSummary()
        if (summary.management != Management.PENDING && summary.management != Management.ACCEPTED && (!summary.hasPolicy || summary.policyEmpty)) {
            return null
        }
        val switchedOn = !summary.listening && summary.management != Management.PENDING && !summary.switchedOff && listeningSwitchedOn()
        return summary to switchedOn
    }

    override fun setRules(params: JSONObject) {
        heardAt = SystemClock.elapsedRealtime()
        keeper.setRules(params)
        rouse()
        worker.post {
            keeper.appsChanged()
            checkAccess()
            standing()
        }
    }

    override fun signals(ask: JSONObject): JSONObject {
        heardAt = SystemClock.elapsedRealtime()
        return keeper.signals(ask)
    }

    override fun noticed(record: NoticeRecord) {
        if (awake) {
            worker.post { keeper.noticed(record) }
        }
    }

    override fun keepsPairing(sandboxUrl: String?): String? = keeper.keepsPairing(sandboxUrl)

    override fun paired(sandboxUrl: String) = keeper.paired(sandboxUrl)

    override fun unpaired() {
        keeper.forget()
        standing()
    }

    override fun section(activity: Activity, ui: Ui, content: LinearLayout) = RulesScreens.section(activity, ui, content)

    // --- being heard ---------------------------------------------------------------------------------------------------------

    /** What runs beside the rules for as long as there are any: the notice that names the manager, and the hourly check-in. */
    private fun standing() {
        val view = keeper.view()
        val manager = view.manager.takeIf { view.management == Management.ACCEPTED }
        if (manager != null) {
            // A pause made before is not one the user can end now, and a phone that is let go comes back without it.
            Graph.settings.endPause()
            kept.switchOn()
        }
        // Being managed keeps the link up, so taking it on or being let go is a change of how this phone connects.
        if ((manager != null) != staying) {
            staying = manager != null
            Graph.link.settingsChanged()
            Graph.connect(app)
        }
        RulesService.show(app, manager)
        CheckInJob.schedule(app, calls())
    }

    /** Whether the sandbox is still owed a call: a phone just released has no rules left, and has yet to say that it was. */
    private fun calls(): Boolean = keeper.view().any || keeper.log.waiting() > 0

    /** The screen came on, or a while passed: an hour without the sandbox is long enough, whatever held the hourly job up. */
    fun checkIn() {
        val quiet = SystemClock.elapsedRealtime() - heardAt
        if (Graph.pairings.held() && calls() && (heardAt == 0L || quiet > CheckInJob.PERIOD_MS)) {
            call()
        }
    }

    /** Dials the sandbox, or on a link that is up says what waits: one that stays connected would otherwise never be asked for it. */
    fun call() {
        if (keeper.log.waiting() > 0) Graph.link.ready() else Graph.link.wake()
    }

    fun label(pkg: String): String = apps.label(pkg)

    /** The phone's user wants this app to own the phone no longer, and nobody manages it. */
    fun giveUpOwnership() {
        worker.post {
            if (keeper.view().management != Management.ACCEPTED) {
                // Everything a release does, not only the last of it: should this app ever have lost its own record of what it
                // closed and locked, this is the way out that still works.
                owner.release(emptySet())
                Graph.log.event("This app gave up owning this phone")
                Graph.changes.fire()
            }
        }
    }

    fun connected(): Boolean = Graph.linkBuilt && Graph.link.state == LinkState.CONNECTED

    fun onWorker(act: () -> Unit) {
        worker.post(act)
    }

    private object Phone : RulesPhone {
        override fun sandbox(): String? = Graph.pairings.get()?.sandboxUrl

        override fun owner(): Boolean = owner.held()

        override fun listening(): Boolean = ListenService.instance != null

        override fun neverClosed(): Set<String> = apps.never()

        override fun apps(): Set<String> = apps.openable()

        override fun added(): Map<String, String> = apps.added()

        override fun label(pkg: String): String = apps.label(pkg)

        override fun suspend(packages: Set<String>, closed: Boolean): Set<String> = owner.suspend(packages, closed)

        override fun suspended(pkg: String): Boolean = owner.suspended(pkg)

        override fun lock() = owner.lock()

        override fun release(ours: Set<String>) {
            owner.release(ours)
            notifier.cancelAnnounced()
            RulesService.show(app, null)
        }

        override fun sendAway(closed: Closed) {
            main.post {
                // Home first, so the notice stands on the home screen and not on the app it is about; both in one call, because
                // the home button pressed for somebody arrives when Android gets to it, which can be on top of the notice.
                val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                try {
                    app.startActivities(arrayOf(home, ClosedActivity.intent(app, closed.pkg)))
                } catch (error: RuntimeException) {
                    Log.w("IntenticRules", "Android would not show the notice", error)
                    ListenService.instance?.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME)
                }
            }
        }

        override fun remind(title: String, text: String) {
            if (notifier.visible()) {
                notifier.remind(title, text)
            } else {
                main.post { open(ClosedActivity.reminder(app, title, text)) }
            }
        }

        override fun askManaged(manager: String?) = notifier.askManaged(manager)

        override fun tell(title: String, text: String) = notifier.tell(title, text)

        override fun announce(id: String, title: String, text: String, instead: Instead?, forMs: Long, quiet: Boolean) {
            if (quiet || notifier.visible()) {
                notifier.announce(id, title, text, instead, forMs, quiet)
            } else {
                main.post { open(ClosedActivity.reminder(app, title, text)) }
            }
        }

        override fun explain(text: String?) = owner.explain(text)

        override fun urgent() {
            Graph.link.ready()
            // For a phone with no network now: Android runs this as soon as there is one.
            CheckInJob.soon(app)
        }

        private val alarmIntent by lazy {
            PendingIntent.getBroadcast(app, 0, Intent(app, RulesReceiver::class.java).setAction(RulesReceiver.ACTION_LOOK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        private var alarmArmed = false

        override fun again(inMs: Long?) {
            worker.removeCallbacks(tick)
            if (inMs == null) {
                if (alarmArmed) {
                    app.getSystemService(AlarmManager::class.java).cancel(alarmIntent)
                    alarmArmed = false
                }
                return
            }
            // The handler is exact while the phone is awake, which is whenever somebody is using it. The alarm is for a phone
            // that sleeps or a process that ended. Android may bring it up to an hour late, which nobody meets: the screen
            // coming on looks too, before an app can be opened.
            worker.postDelayed(tick, inMs + 1)
            if (inMs >= ALARM_FROM_MS) {
                app.getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + inMs + 1, alarmIntent)
                alarmArmed = true
            }
        }

        override fun changed() = Graph.changes.fire()

        override fun note(text: String) = Graph.log.event(text)

        private fun open(intent: Intent) {
            try {
                app.startActivity(intent)
            } catch (error: RuntimeException) {
                Log.w("IntenticRules", "Android would not show the notice", error)
            }
        }
    }

    private const val SETTLE_MS = 60_000L
    private const val ALARM_FROM_MS = 60_000L
}
