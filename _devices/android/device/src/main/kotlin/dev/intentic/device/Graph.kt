package dev.intentic.device

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import dev.intentic.device.link.AndroidLinkHost
import dev.intentic.device.link.ConnectionService
import dev.intentic.device.link.ExecutorScheduler
import dev.intentic.device.link.LinkController
import dev.intentic.device.link.OkHttpSockets
import dev.intentic.device.platform.AndroidApps
import dev.intentic.device.platform.AndroidClipboard
import dev.intentic.device.platform.Awake
import dev.intentic.device.platform.DeviceFacts
import dev.intentic.device.platform.Form
import dev.intentic.device.platform.KeystoreKey
import dev.intentic.device.platform.Notifier
import dev.intentic.device.platform.SafFiles
import dev.intentic.device.platform.ScreenSession
import dev.intentic.device.passwords.PasswordsHub
import dev.intentic.device.policy.Gate
import dev.intentic.device.policy.ScopeStore
import dev.intentic.device.protocol.JsonRpcPeer
import dev.intentic.device.protocol.McpServer
import dev.intentic.device.protocol.PhonePeer
import dev.intentic.device.remote.PhoneRemote
import dev.intentic.device.remote.RemoteDoor
import dev.intentic.device.remote.RemoteParts
import dev.intentic.device.rules.PhoneRules
import dev.intentic.device.store.AccessRequests
import dev.intentic.device.store.ActivityLog
import dev.intentic.device.store.AesGcmBox
import dev.intentic.device.store.AppAllowList
import dev.intentic.device.store.FolderStore
import dev.intentic.device.store.Pairing
import dev.intentic.device.store.PairingStore
import dev.intentic.device.store.PrefsKeyValue
import dev.intentic.device.store.Settings
import dev.intentic.device.tools.FrameLog
import dev.intentic.device.tools.LogNotices
import dev.intentic.device.tools.NoticeLog
import dev.intentic.device.tools.Registry
import dev.intentic.device.tools.ToolDeps
import dev.intentic.device.ui.MainActivity
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Told when anything the screens or the notification show may have changed. Listeners run on the main thread. */
class Changes {
    private val listeners = CopyOnWriteArrayList<() -> Unit>()
    private val main = Handler(Looper.getMainLooper())
    private val pending = AtomicBoolean(false)
    private val dispatch = Runnable {
        pending.set(false)
        for (listener in listeners) {
            listener()
        }
    }

    fun add(listener: () -> Unit) {
        listeners += listener
    }

    fun remove(listener: () -> Unit) {
        listeners -= listener
    }

    fun fire() {
        if (pending.compareAndSet(false, true)) {
            main.post(dispatch)
        }
    }
}

/**
 * The phone's parts. [IntenticDevice.install] hands over the application and its [DeviceHost] as the app's process
 * starts; each part is built the first time something reaches for it. Services, receivers and the tile all live in the
 * same process and start after it, so each reaches what it needs here instead of building its own, and an app that
 * carries this library for a person who never pairs (the editor's app) builds nothing beyond the preferences a cold
 * start or a boot reads.
 */
object Graph {
    val changes = Changes()

    private lateinit var app: Application
    lateinit var host: DeviceHost
        private set

    /** The rules this phone holds its apps to by itself, or null in a build that cannot. */
    val rules: PhoneRules? get() = host.control.rules(watch)

    /** Who manages this phone, or null while nobody does. */
    fun managedBy(): String? = rules?.manager()

    private fun managed(): Boolean = managedBy() != null

    private val kv by lazy { PrefsKeyValue(app.getSharedPreferences("intentic_device", Context.MODE_PRIVATE)) }

    val settings: Settings by lazy {
        Settings(kv, ::managed).also {
            it.onPauseChanged { paused ->
                log.event(if (paused) "The agent was paused" else "The agent was resumed")
                if (paused) {
                    screen.stop()
                }
                door.allowedChanged()
                changes.fire()
            }
        }
    }
    val pairings: PairingStore by lazy { PairingStore(kv, AesGcmBox { KeystoreKey.get() }) }
    val scopes: ScopeStore by lazy { ScopeStore(kv) }
    val folders: FolderStore by lazy { FolderStore(kv) }
    val allowList: AppAllowList by lazy { AppAllowList(kv, ::managed) }
    val requests: AccessRequests by lazy { AccessRequests(kv) }
    val log: ActivityLog by lazy { ActivityLog(File(app.filesDir, "activity.jsonl")) }

    /** Every notification the phone posts; its channels are made the first time one is needed. */
    val notifier: Notifier by lazy { Notifier(app, watch, host.wear).also { it.createChannels() } }
    val apps: AndroidApps by lazy { AndroidApps(app, requests, notifier) { managed() && host.control.accessibilityBound() } }
    val screen: ScreenSession by lazy { ScreenSession(app, watch) }
    val awake: Awake by lazy { Awake(app) }
    val notices: NoticeLog by lazy { NoticeLog(app.packageName) }
    val frames = FrameLog()

    /** A phone or a Wear OS watch: what the screens show and which tools are answered. Only an app with [DeviceHost.Wear] is ever a watch. */
    val form: Form by lazy { if (host.wear != null) Form.of(app) else Form.PHONE }
    val watch: Boolean get() = form == Form.WATCH
    val passwords: PasswordsHub by lazy { PasswordsHub.boxFrom(kv) { KeystoreKey.get() } }

    private val workers by lazy { Executors.newCachedThreadPool { runnable -> Thread(runnable, "intentic-call").apply { isDaemon = true } } }

    private val remoteParts = lazy {
        PhoneRemote(
            RemoteParts(
                app = app, name = DeviceFacts.name(form), version = host.version, control = host.control, sharing = screen, awake = awake,
                scopes = scopes::current, paused = { settings.paused }, noticeVisible = notifier::screenNoticeVisible,
                sandboxUrl = { pairings.get()?.sandboxUrl }, askToShare = { notifier.askToShareScreen(forPerson = true) },
                keepLink = { link.activity() }, watchChanged = ::screenShownChanged, note = log::event,
                scheduler = ExecutorScheduler(), threads = workers,
            ),
        ).also { built -> changes.add(built::changed) }
    }

    /** Whether somebody in the sandbox's editor sees this screen now. */
    val watched: Boolean get() = remoteParts.isInitialized() && remoteParts.value.watched

    /** What the sandbox reaches the screen's view through. Nothing of it is built until the sandbox first asks. */
    private val door = object : RemoteDoor {
        override fun start(params: JSONObject): JSONObject = remoteParts.value.start(params)

        override fun allowedChanged() {
            if (remoteParts.isInitialized()) remoteParts.value.allowedChanged()
        }
    }

    private fun screenShownChanged() {
        notifier.screenShown(sharing = screen.isActive(), watched = watched)
        changes.fire()
    }

    /** The person at the phone stopped whoever sees the screen, agent or person. */
    fun stopShowing() {
        if (watched) {
            remoteParts.value.stop()
        }
        if (screen.isActive()) {
            log.event("The owner stopped screen sharing")
            screen.stop()
        }
    }

    private val linkParts = lazy {
        val facts = DeviceFacts(app, settings, folders, allowList, notices, form, host)
        val deps = ToolDeps(
            facts::json, scopes::current, host.control.screen(screen), frames, apps, allowList, folders,
            SafFiles(app), AndroidClipboard(app), LogNotices(notices),
        )
        val gate = Gate(scopes::current, { settings.paused }, { managed() || notifier.noticeVisible() })
        val mcp = McpServer(Registry.tools(deps, host.control.tools(deps), watch), gate, log, host.version) { link.activity() }
        val rpc = JsonRpcPeer(PhonePeer(facts::json, scopes, mcp, rules, door.takeUnless { watch }))
        LinkController(
            host = AndroidLinkHost(app),
            sockets = OkHttpSockets(OkHttpSockets.client()),
            scheduler = ExecutorScheduler(),
            version = host.version,
            answer = { frame ->
                awake.hold(AWAKE_PER_CALL_MS)
                rpc.handle(frame)
            },
            worker = workers,
        )
    }

    val link: LinkController by linkParts

    /** Whether the link was built yet: something that only reports on it need not build it. */
    val linkBuilt: Boolean get() = linkParts.isInitialized()

    fun install(application: Application, deviceHost: DeviceHost) {
        app = application
        host = deviceHost
        deviceHost.wear?.let { wear ->
            // The pause tile beside the watch face shows the switch as it is now.
            changes.add { if (watch) wear.refresh(application) }
        }
    }

    /** How the person knows this app, in the screens and notifications. */
    val appName: String get() = host.appName

    /** The screen the phone's settings open as: the watch's own on a watch, else [MainActivity]. */
    fun home(): Class<out Activity> = host.wear?.takeIf { watch }?.home ?: MainActivity::class.java

    /** The application context, for what is built outside an activity. */
    fun appContext(): Context = app

    /**
     * Starts the connection from somewhere Android allows it: the app open, a push, boot. The link is built here, on the
     * caller's thread: left to the service it was built on the main one, and its TLS setup held the app's first screen.
     */
    fun connect(context: Context) {
        if (pairings.get() == null) {
            return
        }
        val built = link
        if (!ConnectionService.start(context)) {
            built.wake()
        }
    }

    /** Stores a pairing the sandbox just enrolled. A different sandbox starts with nothing granted. */
    fun pair(pairing: Pairing) {
        val old = pairings.get()
        if (old != null && old.sandboxUrl != pairing.sandboxUrl) {
            clearGrants()
        }
        pairings.save(pairing)
        rules?.paired(pairing.sandboxUrl)
        // The new sandbox sends its own switches on connect; until it does every one counts as off.
        scopes.clear()
        door.allowedChanged()
        log.event("Paired with ${hostOf(pairing.sandboxUrl)}")
        link.pairingChanged()
        changes.fire()
    }

    /**
     * The owner unpaired, or the sandbox revoked this phone: the link closes and nothing granted under the pairing survives.
     * A managed phone's own user is stopped before they get here (`rules.keepsPairing`), never by this.
     */
    fun unpair(why: String?) {
        link.stop()
        pairings.clear()
        scopes.clear()
        door.allowedChanged()
        clearGrants()
        screen.stop()
        notifier.cancelAsks()
        // After the pairing is gone, so a release that is cut short is finished when the app next starts.
        rules?.unpaired()
        why?.let { log.event(it) }
        link.pairingChanged()
        changes.fire()
    }

    /** The folders and apps the owner allowed, the requests waiting, and what the build adds to them. Persisted folder permissions go back to Android. */
    private fun clearGrants() {
        for (folder in folders.clear()) {
            releaseFolder(folder.uri)
        }
        allowList.clear()
        requests.clear()
        host.control.clearGrants()
    }

    fun releaseFolder(uri: String) {
        try {
            app.contentResolver.releasePersistableUriPermission(Uri.parse(uri), Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        } catch (error: RuntimeException) {
            // Already released, or never held: nothing to give back.
        }
    }

    /** The part of a sandbox address a person recognizes. */
    fun hostOf(url: String): String = runCatching { URI(url).host }.getOrNull() ?: url

    private const val AWAKE_PER_CALL_MS = 60_000L
}
