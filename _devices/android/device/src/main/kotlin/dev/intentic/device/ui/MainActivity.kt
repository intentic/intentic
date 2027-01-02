package dev.intentic.device.ui

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.format.DateUtils
import android.view.View
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import dev.intentic.device.DeviceControl.Touch
import dev.intentic.device.Graph
import dev.intentic.device.IntenticDevice
import dev.intentic.device.R
import dev.intentic.device.link.LinkState
import dev.intentic.device.passwords.PasswordsClient
import dev.intentic.device.platform.SafFiles
import dev.intentic.device.policy.Confirm
import dev.intentic.device.policy.Scopes
import dev.intentic.device.policy.Switch
import dev.intentic.device.store.AccessRequest
import dev.intentic.device.store.AllowedApp
import dev.intentic.device.store.AppMode
import dev.intentic.device.store.Folder
import dev.intentic.device.store.LinkMode
import dev.intentic.device.store.Pairing
import java.text.DateFormat

/**
 * The owner's side of everything, in the order it matters: what stops the agent or waits for an answer; whether it may use
 * the phone at all; the rules somebody holds the phone to; what the agent may do, with the half of each grant that is
 * missing one press away; the folders and apps it reaches; Passwords; what it did; and how to let go. Every grant made
 * here is the phone's half of "on the sandbox card AND in the app".
 */
class MainActivity : LookActivity() {
    private lateinit var ui: Ui
    private lateinit var content: LinearLayout
    private val parts = HashMap<String, Ui.Part>()
    private val observer: () -> Unit = { render() }
    private var pendingWritable = false
    private var keyrings: PasswordsClient.Result<List<PasswordsClient.Keyring>>? = null
    private var keyringsOf: Pairing? = null

    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (!granted) {
            openNotificationSettings()
        }
        render()
    }

    private val pickFolder = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
            addFolder(uri, pendingWritable)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // A watch has a screen of its own; the launcher and every notification still open this one.
        if (Graph.watch) {
            startActivity(Intent(this, Graph.home()).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP))
            finish()
            return
        }
        pendingWritable = savedInstanceState?.getBoolean(PENDING_WRITABLE) ?: false
        ui = Ui(this)
        content = ui.column().apply { setPadding(ui.dp(12), ui.dp(4), ui.dp(12), ui.dp(32)) }
        ui.screen(this, Graph.host.screenTitle, content)
    }

    // Android may end the app while its folder picker is up: what the folder was picked for comes back with it.
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(PENDING_WRITABLE, pendingWritable)
    }

    override fun onStart() {
        super.onStart()
        Graph.changes.add(observer)
        // Opening the app is a reason to connect: "On demand" connects now and lets go after five quiet minutes.
        IntenticDevice.opened(this)
        Graph.host.control.updates?.check()
    }

    override fun onResume() {
        super.onResume()
        if (!isFinishing) render()
    }

    override fun onStop() {
        Graph.changes.remove(observer)
        super.onStop()
    }

    // --- the screen, part by part --------------------------------------------------------------------------------------

    /** One part of the screen, in the order they are first asked for; see [Ui.Part]. */
    private fun part(name: String, key: Any?, fill: (LinearLayout) -> Unit) =
        parts.getOrPut(name) { Ui.Part(this).also { content.addView(it.view) } }.show(key, fill)

    private fun render() {
        val pairing = Graph.pairings.get()
        val manager = Graph.managedBy()
        val scopes = if (pairing != null) Graph.scopes.current() else null
        val touch = if (pairing != null) Graph.host.control.touch(this) else null
        val folders = if (pairing != null) Graph.folders.all() else emptyList()
        waiting(pairing, manager)
        part("unpaired", if (pairing == null) true else null) { unpaired(it) }
        standing(pairing, manager)
        // Before everything the agent may do: who holds this phone to what is the first thing its user should find.
        part("rules", Graph.rules?.sectionKey()) { Graph.rules?.section(this, ui, it) }
        abilities(pairing, manager, scopes, touch, folders)
        folders(pairing, scopes, folders)
        apps(pairing, manager, scopes, touch)
        passwords(pairing)
        activity(pairing)
        connection(pairing, manager)
        leaving(pairing, manager)
        about()
    }

    /** What stops the agent, or waits for the person's yes or no: nothing under it matters more. */
    private fun waiting(pairing: Pairing?, manager: String?) {
        val hidden = pairing != null && !Graph.notifier.noticeVisible()
        val watched = Graph.watched
        val sharing = watched || Graph.screen.isActive()
        val requests = if (pairing == null) emptyList() else Graph.requests.all()
        val key = listOf(hidden, sharing, watched, requests, manager).takeIf { hidden || sharing || requests.isNotEmpty() }
        part("waiting", key) { into ->
            val asks = ArrayList<View>()
            // One accent press on the screen: the first thing asked.
            fun tier() = if (asks.isEmpty()) Look.Tier.ACCENT else Look.Tier.BORING
            if (hidden) {
                // A managed phone's agent works on whether its notice shows or not.
                val title = getString(if (manager == null) R.string.device_notices_off else R.string.device_notices_off_managed)
                asks += ui.ask(title, getString(R.string.device_notices_why), ui.button(getString(R.string.device_turn_on), tier()) { allowNotifications() })
            }
            for (request in requests) {
                val title = getString(if (request.mode == AppMode.READ) R.string.device_asks_look else R.string.device_asks_act, request.label)
                asks += ui.ask(
                    title,
                    request.reason.ifBlank { getString(R.string.device_no_reason) },
                    ui.button(getString(R.string.device_allow), tier()) { answer(request, allowed = true) },
                    ui.button(getString(R.string.device_deny)) { answer(request, allowed = false) },
                )
            }
            if (sharing) {
                asks += ui.ask(getString(if (watched) R.string.device_watched else R.string.device_sharing), null, ui.button(getString(R.string.device_stop_sharing)) {
                    Graph.stopShowing()
                    render()
                })
            }
            asks.forEach { into.addView(it, below(12)) }
        }
    }

    private fun answer(request: AccessRequest, allowed: Boolean) {
        val verb = if (request.mode == AppMode.READ) "look at" else "act in"
        Graph.requests.remove(request.pkg, request.mode)
        Graph.notifier.cancelAccess(request.pkg, request.mode)
        if (allowed) {
            Graph.allowList.put(AllowedApp(request.pkg, Graph.apps.find(request.pkg)?.label ?: request.label, request.mode, sensitive = false))
            Graph.log.event("The owner allowed the agent to $verb ${request.label}")
        } else {
            Graph.requests.deny(request.pkg, request.mode)
            Graph.log.event("The owner said no to the agent asking to $verb ${request.label}")
        }
        Graph.changes.fire()
    }

    private fun unpaired(into: LinearLayout) {
        into.addView(ui.title(getString(R.string.device_unpaired_title)))
        into.addView(ui.body(getString(R.string.device_unpaired_body), muted = true))
        into.addView(ui.button(getString(R.string.device_connect_phone), Look.Tier.ACCENT) { connect() }, start(10))
    }

    /** Whether the agent may use the phone at all, and where it stands. */
    private fun standing(pairing: Pairing?, manager: String?) {
        val paused = Graph.settings.paused
        val ruled = Graph.rules?.facts()?.let { it.revision > 0 } == true
        val state = if (pairing == null) null else "${getString(stateWord(paused))} · ${sandbox(pairing)}"
        part("standing", state?.let { listOf(it, paused, ruled, manager) }) { into ->
            if (manager != null) {
                into.addView(ui.group(listOf(ui.row(getString(R.string.device_managed, manager), state))))
                return@part
            }
            into.addView(ui.group(listOf(ui.toggle(getString(R.string.device_use), on = !paused, note = state) { Graph.settings.paused = !it })))
            if (paused && ruled) into.addView(ui.note(getString(R.string.device_rules_stay)))
        }
    }

    private fun stateWord(paused: Boolean): Int =
        when {
            paused -> R.string.device_state_paused
            Graph.link.state == LinkState.CONNECTED -> R.string.device_state_connected
            Graph.link.state == LinkState.CONNECTING -> R.string.device_state_connecting
            Graph.link.state == LinkState.WAITING -> R.string.device_state_waiting
            Graph.settings.mode == LinkMode.ON_DEMAND -> R.string.device_state_asleep
            else -> R.string.device_state_off
        }

    private fun sandbox(pairing: Pairing): String = Graph.host.sandboxName(pairing.sandboxUrl) ?: Graph.hostOf(pairing.sandboxUrl)

    // --- what the agent may do -----------------------------------------------------------------------------------------

    private fun abilities(pairing: Pairing?, manager: String?, scopes: Scopes?, touch: Touch?, folders: List<Folder>) {
        if (pairing == null) return part("may", null) {}
        val here = Abilities.Here(
            touch = touch?.state,
            managed = manager != null,
            seesByTouch = Build.VERSION.SDK_INT >= 30,
            sharing = Graph.screen.isActive(),
            reads = AccessRows.notificationAccessOn(this),
            folders = folders.size,
            writable = folders.count { it.writable },
            debugging = Graph.host.control.debugging(),
        )
        val may = scopes?.let { Abilities.of(it, here) }
        val people = scopes?.let { Abilities.ofPeople(it, here) }.orEmpty()
        // The manager's sandbox is not this phone's user's to open.
        val card = if (manager == null) Graph.host.sandboxCard(this, pairing) else null
        // Before each act the agent asks as the card says; only where it may act at all, and never on a managed phone.
        val confirm = scopes?.confirm?.takeIf { touch != null && manager == null && scopes.allows(Switch.CONTROL) }
        part("may", listOf(may, people, confirm, manager, card != null)) { into ->
            into.addView(ui.heading(getString(if (manager == null) R.string.device_may else R.string.device_may_managed)))
            if (may == null) {
                into.addView(ui.group(listOf(ui.row(getString(R.string.device_not_told)))))
                return@part
            }
            val open = card?.let { { startActivity(it) } }
            fun rows(of: List<Abilities.Ability>) =
                of.map { able -> ui.row(getString(able.word(touch != null)), value = getString(able.stand.word()), press = press(able, touch, open)) }.toMutableList()
            val rows = rows(may)
            confirm?.let { rows += ui.row(getString(R.string.device_confirm), note = getString(it.word()), press = open) }
            into.addView(ui.group(rows))
            into.addView(ui.heading(getString(R.string.device_people)))
            into.addView(ui.group(rows(people)))
            if (open == null && may.any { it.stand == Abilities.Stand.OFF_THERE }) into.addView(ui.note(getString(R.string.device_off_there_hint)))
        }
    }

    /** What a press on an ability does: gives the phone's half where that is Android's or this screen's to give, else opens the sandbox's switch. */
    private fun press(able: Abilities.Ability, touch: Touch?, open: (() -> Unit)?): (() -> Unit)? =
        when {
            able.stand == Abilities.Stand.OFF_THERE -> open
            able.stand == Abilities.Stand.NO_FOLDER -> { { askFolder() } }
            able.switch == Switch.NOTIFICATIONS -> { { askToRead(on = able.stand == Abilities.Stand.ON) } }
            (able.switch == Switch.CONTROL || able.switch == Switch.REMOTE_CONTROL) && touch != null -> { { askToTouch(touch) } }
            // Android's pairing code is typed into a notification, so without them there is no way in.
            able.switch == Switch.DEBUG -> { { if (NotificationManagerCompat.from(this).areNotificationsEnabled()) Graph.host.control.changeDebugging(this) else allowNotifications() } }
            else -> open
        }

    private fun Abilities.Ability.word(touches: Boolean): Int =
        when (switch) {
            Switch.SCREEN -> R.string.device_may_screen
            Switch.CONTROL -> if (touches) R.string.device_may_control else R.string.device_may_copy
            Switch.FILES -> R.string.device_may_files
            Switch.WRITE -> R.string.device_may_write
            Switch.NOTIFICATIONS -> R.string.device_may_notifications
            Switch.APPS -> R.string.device_may_apps
            Switch.DEBUG -> R.string.device_may_debug
            Switch.DESTRUCTIVE -> R.string.device_may_destructive
            Switch.REMOTE_VIEW -> R.string.device_may_screen
            Switch.REMOTE_CONTROL -> R.string.device_may_control
        }

    private fun Abilities.Stand.word(): Int =
        when (this) {
            Abilities.Stand.ON -> R.string.device_on
            Abilities.Stand.ASKS -> R.string.device_stand_asks
            Abilities.Stand.SHARING -> R.string.device_stand_sharing
            Abilities.Stand.STARTING -> R.string.device_stand_starting
            Abilities.Stand.OFF_HERE -> R.string.device_stand_off_here
            Abilities.Stand.OFF_THERE -> R.string.device_stand_off_there
            Abilities.Stand.NO_FOLDER -> R.string.device_stand_no_folder
        }

    private fun Confirm.word(): Int =
        when (this) {
            Confirm.SENSITIVE -> R.string.device_confirm_sensitive
            Confirm.ALWAYS -> R.string.device_confirm_always
            Confirm.NEVER -> R.string.device_confirm_never
        }

    private fun allowNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            openNotificationSettings()
        }
    }

    private fun openNotificationSettings() {
        startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
    }

    private fun askToRead(on: Boolean) {
        if (on) return AccessRows.openNotificationAccess(this)
        AccessRows.explain(this, getString(R.string.device_read_title), getString(R.string.device_read_body)) { AccessRows.openNotificationAccess(this) }
    }

    private fun askToTouch(touch: Touch) {
        val open = { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        if (touch.state != Touch.State.OFF) return open()
        AccessRows.explain(this, getString(R.string.device_touch_title), getString(R.string.device_touch_body, touch.label), open)
    }

    // --- folders -----------------------------------------------------------------------------------------------------

    private fun folders(pairing: Pairing?, scopes: Scopes?, folders: List<Folder>) {
        // Nothing to pick for an agent its sandbox lets into no folder; one already picked is still the person's to take back.
        val shown = pairing != null && (folders.isNotEmpty() || scopes?.allows(Switch.FILES) == true)
        part("folders", folders.takeIf { shown }) { into ->
            into.addView(ui.heading(getString(R.string.device_folders)))
            val rows = folders.map { folder ->
                ui.row(folder.name, value = getString(if (folder.writable) R.string.device_folder_write else R.string.device_folder_read)) {
                    AlertDialog.Builder(this)
                        .setTitle(folder.name)
                        .setPositiveButton(R.string.device_remove) { _, _ ->
                            Graph.folders.remove(folder.name)
                            Graph.releaseFolder(folder.uri)
                            Graph.log.event("Removed the folder ${folder.name}")
                            Graph.changes.fire()
                        }
                        .setNegativeButton(R.string.device_cancel, null)
                        .show()
                }
            }
            into.addView(ui.group(rows + ui.row(getString(R.string.device_folder_add), ink = Look.Ink.ACCENT, goes = false) { askFolder() }))
        }
    }

    private fun askFolder() {
        AlertDialog.Builder(this)
            .setTitle(R.string.device_folder_ask)
            .setItems(arrayOf(getString(R.string.device_folder_read), getString(R.string.device_folder_write))) { _, choice -> choose(writable = choice == 1) }
            .setNegativeButton(R.string.device_cancel, null)
            .show()
    }

    private fun choose(writable: Boolean) {
        pendingWritable = writable
        pickFolder.launch(null)
    }

    private fun addFolder(uri: Uri, writable: Boolean) {
        if (Graph.folders.all().any { it.uri == uri.toString() }) {
            Toast.makeText(this, R.string.device_folder_twice, Toast.LENGTH_SHORT).show()
            return
        }
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or if (writable) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0
        try {
            contentResolver.takePersistableUriPermission(uri, flags)
        } catch (error: SecurityException) {
            Toast.makeText(this, R.string.device_folder_refused, Toast.LENGTH_LONG).show()
            return
        }
        val added = Graph.folders.add(SafFiles.displayName(this, uri), uri.toString(), writable)
        Graph.log.event("Added the folder ${added.name} (${if (writable) "read and change" else "read only"})")
        Graph.changes.fire()
    }

    // --- apps --------------------------------------------------------------------------------------------------------

    private fun apps(pairing: Pairing?, manager: String?, scopes: Scopes?, touch: Touch?) {
        val allowed = if (pairing != null) Graph.allowList.all() else emptyList()
        // Only touching goes app by app. A build without it still lets an app that was allowed be taken back.
        val touches = touch != null && scopes?.allows(Switch.CONTROL) == true
        val shown = pairing != null && (touches || allowed.isNotEmpty())
        val destructive = scopes?.allows(Switch.DESTRUCTIVE) == true
        part("apps", listOf(allowed, manager, destructive).takeIf { shown }) { into ->
            into.addView(ui.heading(getString(R.string.device_apps)))
            if (manager != null) {
                into.addView(ui.group(listOf(ui.row(getString(R.string.device_apps_every, manager)))))
                return@part
            }
            val rows = allowed.map { app ->
                val asks = app.sensitive && app.mode == AppMode.ACT
                ui.row(
                    app.label,
                    note = if (asks && !destructive) getString(R.string.device_app_sensitive_off) else null,
                    value = getString(if (asks) R.string.device_app_sensitive_short else if (app.mode == AppMode.ACT) R.string.device_app_act else R.string.device_app_look),
                ) { changeApp(app) }
            }
            into.addView(ui.group(rows + ui.row(getString(R.string.device_app_add), ink = Look.Ink.ACCENT, goes = false) { addApp() }))
        }
    }

    private fun addApp() {
        val held = Graph.allowList.all().mapTo(HashSet()) { it.pkg }
        Thread({
            val available = Graph.apps.launchable().filter { it.pkg !in held }.sortedBy { it.label.lowercase() }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                AppPicker.show(this, ui, available) { app ->
                    chooseMode(app.label, held = null) { mode, sensitive ->
                        Graph.allowList.put(AllowedApp(app.pkg, app.label, mode, sensitive))
                        Graph.log.event("Allowed the agent ${if (mode == AppMode.ACT) "to act in" else "to look at"} ${app.label}")
                        Graph.changes.fire()
                    }
                }
            }
        }, "intentic-apps").start()
    }

    private fun changeApp(app: AllowedApp) =
        chooseMode(app.label, held = app) { mode, sensitive ->
            Graph.allowList.put(app.copy(mode = mode, sensitive = sensitive))
            Graph.changes.fire()
        }

    private fun chooseMode(label: String, held: AllowedApp?, chosen: (AppMode, sensitive: Boolean) -> Unit) {
        val modes = arrayOf(getString(R.string.device_app_look), getString(R.string.device_app_act), getString(R.string.device_app_sensitive))
        val now = held?.let { if (it.mode == AppMode.READ) 0 else if (it.sensitive) 2 else 1 } ?: -1
        AlertDialog.Builder(this)
            .setTitle(label)
            .setSingleChoiceItems(modes, now) { dialog, choice ->
                chosen(if (choice == 0) AppMode.READ else AppMode.ACT, choice == 2)
                dialog.dismiss()
            }
            .setNegativeButton(R.string.device_cancel, null)
            .apply {
                if (held != null) {
                    setNeutralButton(R.string.device_remove) { _, _ ->
                        Graph.allowList.remove(held.pkg)
                        Graph.log.event("Removed ${held.label} from the apps the agent may use")
                        Graph.changes.fire()
                    }
                }
            }
            .show()
    }

    // --- passwords, activity, connection -------------------------------------------------------------------------------

    private fun passwords(pairing: Pairing?) {
        if (pairing != null && keyringsOf != pairing) {
            keyringsOf = pairing
            keyrings = null
            Thread({
                val loaded = Graph.passwords.client.listKeyrings(pairing)
                runOnUiThread {
                    keyrings = loaded
                    render()
                }
            }, "intentic-keyrings").start()
        }
        val fills = if (pairing == null) null else PasswordsSection.fills(this)
        val key = if (pairing == null) null else PasswordsSection.key(this, keyrings, fills)
        part("passwords", key) { into ->
            PasswordsSection.render(this, ui, into, pairing ?: return@part, keyrings, fills) {
                keyringsOf = null
                render()
            }
        }
    }

    private fun activity(pairing: Pairing?) {
        val recent = if (pairing == null) emptyList() else Graph.log.last(3)
        val now = System.currentTimeMillis()
        val rows = recent.map { entry ->
            val at = DateUtils.formatSameDayTime(entry.time, now, DateFormat.SHORT, DateFormat.SHORT).toString()
            Triple(Did.what(this, entry), Did.outcome(entry), at)
        }
        part("activity", rows.ifEmpty { null }) { into ->
            into.addView(ui.heading(getString(R.string.device_did)))
            into.addView(ui.group(
                rows.map { (what, how, at) -> ui.row(what, note = how, value = at) } +
                    ui.row(getString(R.string.device_did_all)) { startActivity(Intent(this, ActivityLogActivity::class.java)) },
            ))
        }
    }

    private fun connection(pairing: Pairing?, manager: String?) {
        val stay = Graph.settings.mode == LinkMode.STAY
        val cut = stay && !(getSystemService(Context.POWER_SERVICE) as PowerManager).isIgnoringBatteryOptimizations(packageName)
        // A managed phone's link stays up whatever its user would choose.
        part("connection", if (pairing == null || manager != null) null else listOf(stay, cut)) { into ->
            into.addView(ui.heading(getString(R.string.device_connection)))
            val rows = arrayListOf(ui.toggle(getString(R.string.device_stay), stay, getString(R.string.device_stay_note)) { stayConnected(it) })
            if (cut) {
                rows += ui.row(getString(R.string.device_battery), ink = Look.Ink.WARNING) {
                    try {
                        startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                    } catch (none: ActivityNotFoundException) {
                        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
                    }
                }
            }
            into.addView(ui.group(rows))
        }
    }

    private fun stayConnected(stay: Boolean) {
        Graph.settings.mode = if (stay) LinkMode.STAY else LinkMode.ON_DEMAND
        Graph.log.event(if (stay) "Set to stay connected" else "Set to connect on demand")
        Graph.link.settingsChanged()
        IntenticDevice.opened(this)
        render()
    }

    // --- letting go, about -------------------------------------------------------------------------------------------

    private fun connect() = startActivity(Graph.host.doors(this).firstOrNull()?.open ?: Intent(this, PairActivity::class.java))

    /** To one of the other sandboxes this app knows, or to any by its code. */
    private fun connectAnother(pairing: Pairing) {
        val here = Graph.host.sandboxName(pairing.sandboxUrl)
        val others = Graph.host.doors(this).filter { it.sandbox != here }
        if (others.isEmpty()) return startActivity(Intent(this, PairActivity::class.java))
        AlertDialog.Builder(this)
            .setTitle(R.string.device_another)
            .setItems(others.map { it.sandbox }.toTypedArray()) { _, choice -> startActivity(others[choice].open) }
            .setNegativeButton(R.string.device_cancel, null)
            .show()
    }

    private fun leaving(pairing: Pairing?, manager: String?) {
        part("leaving", if (pairing == null) null else listOf(manager)) { into ->
            val rows = ArrayList<View>()
            if (manager == null) rows += ui.row(getString(R.string.device_another)) { connectAnother(pairing ?: return@row) }
            rows += ui.row(getString(R.string.device_unpair), ink = Look.Ink.DANGER, goes = false) { confirmUnpair() }
            into.addView(ui.group(rows), below(0).apply { topMargin = ui.dp(24) })
        }
    }

    private fun confirmUnpair() {
        val pairing = Graph.pairings.get() ?: return
        val kept = Graph.rules?.keepsPairing()
        if (kept != null) {
            AlertDialog.Builder(this).setTitle(R.string.device_stays_paired).setMessage(kept).setPositiveButton(R.string.device_ok, null).show()
            return
        }
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.device_unpair_ask, sandbox(pairing)))
            .setMessage(R.string.device_unpair_body)
            .setPositiveButton(R.string.device_unpair_yes) { _, _ -> Graph.unpair("The owner unpaired this phone") }
            .setNegativeButton(R.string.device_cancel, null)
            .show()
    }

    private fun about() {
        val updater = Graph.host.control.updates
        val updates = updater?.takeIf { it.possible() }
        val newer = updates?.available()
        val status = updates?.status()
        part("about", listOf(newer, status)) { into ->
            if (updates != null) {
                val row = if (newer != null) {
                    ui.row(getString(R.string.device_update_to, newer), note = status, ink = Look.Ink.ACCENT, goes = false) { updates.install(this) }
                } else {
                    ui.row(getString(R.string.device_updates_check), value = status, goes = false) { updates.check() }
                }
                into.addView(ui.group(listOf(row)), below(0).apply { topMargin = ui.dp(12) })
            }
            val version = if (updater != null && updates == null) R.string.device_version_built else R.string.device_version
            into.addView(ui.note(getString(version, Graph.host.version)))
        }
    }

    private fun below(margin: Int) =
        LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ui.dp(margin) }

    private fun start(top: Int) =
        LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
            topMargin = ui.dp(top)
            marginStart = ui.dp(4)
        }

    private companion object {
        const val PENDING_WRITABLE = "pendingWritable"
    }
}
