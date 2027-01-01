package dev.intentic.app.shell

import android.annotation.SuppressLint
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.net.Uri
import android.text.TextUtils
import android.text.format.DateUtils
import android.text.format.Formatter
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.annotation.ColorRes
import androidx.core.graphics.ColorUtils
import androidx.core.view.ViewCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import dev.intentic.app.R
import dev.intentic.app.board.SandboxSheet
import dev.intentic.app.core.NeedsKind
import dev.intentic.app.core.NeedsRow
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SessionState
import dev.intentic.app.push.NotifyPermission
import dev.intentic.app.recovery.KeysPress
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Snapshot
import dev.intentic.app.state.Vocabulary
import dev.intentic.app.ui.Lift
import dev.intentic.app.ui.Plate
import dev.intentic.app.ui.Shadow
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.padForBars
import dev.intentic.app.device.PhoneDoor
import dev.intentic.device.IntenticDevice

/**
 * More, the bar's last tab (redesign area 3): the web phone's Menu page (`MobileMenu.vue`) drawn natively, in its
 * labelled groups of rows (the mock's `.group`, `.mrow`). A first run's checklist while it lasts, then Needs you, the rows
 * behind the tile's badge in the web's own sentences (`sandboxAttention.ts`), each with the press that answers it from
 * here while the page says so ([PageShells]), and what is only worth knowing; then the open sandbox's places the bar has
 * no tile for, each opening its web screen: first those its views add ([Sections]: Asks, the Inbox, Automations), each
 * saying how much waits there, then its own, Connections saying how many computers are live; who else is there now; then This phone, whose
 * Notifications row says whether this phone is told, whose Agent on this phone row where the phone stands as a
 * sandbox's tool (device/IntenticPhone.kt), and, while it keeps any, the recovery keys of PCs (recovery/); then the Account, every row of the board's avatar's sheet ([AccountPlaces],
 * redesign area 3b), so there is no avatar here to open a sheet that repeats the page under it. Sandboxes are the
 * board's sandbox sheet.
 */
@SuppressLint("ViewConstructor")
class MoreView(
    private val activity: ComponentActivity,
    private val place: (path: String, title: String) -> Unit,
    private val places: AccountPlaces,
) : LinearLayout(activity) {
    private val ui = Ui(activity)
    private val needsGroup = group()
    private val needsLabel = label(activity.getString(R.string.shared_needs))
    private val notesGroup = group()
    private val notesLabel = label(activity.getString(R.string.shared_worth_knowing))
    private val startGroup = group()
    private val hereLabel = label(activity.getString(R.string.shared_here_now))
    private val hereGroup = group()
    // What the page says of its own frame, as the groups above stand.
    private var page: PageShell? = null
    private val sandboxLabel = label("")
    private val sandboxGroup = group()
    private val phoneGroup = group()
    private val notificationsValue = value("")
    private val phoneValue = value("")
    private var phoneRow: View? = null
    // The recovery keys this phone keeps for Intentic OS PCs: a row of This phone while there are any.
    private val keysValue = value("").apply { fontFeatureSettings = "tnum" }
    private val keysRow = menuRow(R.drawable.glyph_key, activity.getString(R.string.recovery_keys_title), keysValue) { KeysPress.open(activity) }
    private val phoneChanged: () -> Unit = { if (isShown) sayPhone() }
    private var stopObserving: (() -> Unit)? = null
    private var needs: List<NeedsRow> = emptyList()
    private var sandbox: SandboxRow? = null
    private var canPin = false
    // Redesign area 3b: the Account group, and the Connections row's count of live computers.
    private val accountGroup = group()
    private var email: String? = null
    private var accountTold: Pair<PageShell.Start?, String?>? = null
    private val scroller = ScrollView(activity)

    /** Told each scroll, by how far (positive toward the end) and whether it stands at either end: the dock's. */
    var scrolled: (dy: Int, atStart: Boolean, atEnd: Boolean) -> Unit = { _, _, _ -> }
    private var live: UInt? = null
    private var linksRow: View? = null
    private var linksValue: TextView? = null
    // The places views add, as the rows stand: each one's row and its count, by path.
    private var doors: List<Section> = emptyList()
    private val doorRows = HashMap<String, Pair<View, TextView>>()
    private var stopSections: (() -> Unit)? = null

    /**
     * What the Notifications row's press does (redesign area 7): asks for Android's leave to notify while Android lets the
     * app ask, else opens Android's notification settings for the app; the row says the state again after either.
     */
    var notificationsPressed: () -> Unit = { NotifyPermission.press(activity, ::sayNotifications) }

    init {
        orientation = VERTICAL
        activity.lifecycle.addObserver(
            LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_RESUME && isShown) {
                    sayNotifications()
                    sayPhone()
                    sayKeys()
                    refreshPin()
                }
            },
        )
        val title = ui.barTitle(activity.getString(R.string.browsers_browsers_more)).apply {
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
            setPadding(ui.dp(6), 0, 0, 0)
            // As tall as the board's header, so the screens' names stand on one line across the dock's tabs.
            minHeight = ui.dp(56)
            gravity = android.view.Gravity.CENTER_VERTICAL
        }
        addView(
            ui.row(title).apply {
                setPadding(ui.dp(14), 0, ui.dp(2), 0)
                padForBars(bottom = false)
            },
        )
        phoneGroup.addView(
            menuRow(R.drawable.glyph_bell, activity.getString(R.string.settings_section_notifications), notificationsValue) { notificationsPressed() },
        )
        phoneRow = menuRow(R.drawable.glyph_mobile, activity.getString(R.string.shell_mobile_menu_agent_on_phone), phoneValue) { phonePressed() }
        phoneGroup.addView(phoneRow)
        divide(phoneGroup)
        sayKeys()
        fillStart()
        fillNeeds()
        fillHere()
        fillPlaces(sandbox)
        fillAccount()
        places.observe(::fillAccount)
        val column = ui.column(
            startGroup,
            needsLabel,
            needsGroup,
            notesLabel,
            notesGroup,
            sandboxLabel,
            sandboxGroup,
            hereLabel,
            hereGroup,
            label(activity.getString(R.string.shell_mobile_menu_phone)),
            phoneGroup,
            label(activity.getString(R.string.shell_words_account)),
            accountGroup,
        ).apply {
            setPadding(ui.dp(12), 0, ui.dp(12), ui.dp(24))
            // The groups' drops fall past their edges.
            clipChildren = false
            clipToPadding = false
            padForBars(top = false, bottom = false)
        }
        addView(
            scroller.apply {
                // The groups run on under the dock's glass; the end is padded by what the dock keeps ([dock]).
                clipToPadding = false
                isVerticalScrollBarEnabled = false
                addView(column)
                setOnScrollChangeListener { view, _, y, _, before -> scrolled(y - before, !view.canScrollVertically(-1), !view.canScrollVertically(1)) }
            },
            LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f),
        )
    }

    /** The dock keeps [footprint] px of the window's foot: the last group clears it. */
    fun dock(footprint: Int) {
        if (scroller.paddingBottom != footprint) scroller.setPadding(0, 0, 0, footprint)
    }

    /** Back to the first group, as a press on the picked More tab asks. */
    fun toTop() = scroller.smoothScrollTo(0, 0)

    /** Redraws only the group whose words moved: Needs you on a new count, the places on another sandbox or tier. */
    fun render(snapshot: Snapshot) {
        val nextEmail = (snapshot.session as? SessionState.SignedIn)?.content?.email
        if (nextEmail != email) {
            email = nextEmail
            fillAccount()
        }
        val nextNeeds = snapshot.barCounts?.needs.orEmpty()
        if (nextNeeds != needs) {
            needs = nextNeeds
            if (page?.needs == null) fillNeeds()
        }
        val open = snapshot.openSandbox
        if (open != sandbox) {
            sandbox = open
            fillPlaces(open)
        }
        val nextLive = snapshot.barCounts?.live
        if (nextLive != live) {
            live = nextLive
            sayLive()
        }
        told()
    }

    /** What the page says of its own frame, as it stands now: only the groups whose words moved are drawn again. */
    fun told() {
        val next = PageShells.now
        val before = page
        if (next == before) return
        page = next
        if (next?.start != before?.start) fillStart()
        if (next?.needs != before?.needs) fillNeeds()
        if (next?.here.orEmpty() != before?.here.orEmpty()) fillHere()
        if (next?.connections != before?.connections) sayLive()
        if (places.told != accountTold) fillAccount()
    }

    // The app's notifications can be turned off in Android's settings while it is away: said again each time More shows,
    // and as the app comes back from those settings with More on screen.
    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        if (!isVisible) return
        sayNotifications()
        sayPhone()
        sayKeys()
        refreshPin()
        // Asked each time More shows, as the avatar's sheet asks: a sandbox deleted elsewhere is a row at once.
        places.count()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        stopObserving = IntenticDevice.observe(phoneChanged)
        stopSections = Sections.observe(::saySections)
        saySections()
    }

    override fun onDetachedFromWindow() {
        stopObserving?.invoke()
        stopObserving = null
        stopSections?.invoke()
        stopSections = null
        super.onDetachedFromWindow()
    }

    // Where this phone stands as a sandbox's tool, in the web's words for a connection: not connected (never paired, or
    // unpaired), connected, connecting, asleep (it dials in when the sandbox wakes it), paused.
    private fun sayPhone() {
        val word = activity.getString(
            when (IntenticDevice.status()) {
                IntenticDevice.Status.UNPAIRED -> R.string.settings_access_map_not_connected
                IntenticDevice.Status.PAUSED -> R.string.agents_child_rows_paused
                IntenticDevice.Status.CONNECTED -> R.string.shared_connected
                IntenticDevice.Status.CONNECTING -> R.string.sandbox_device_screen_connecting
                IntenticDevice.Status.ASLEEP -> R.string.settings_access_map_state_asleep
            },
        )
        if (phoneValue.text.toString() == word) return
        phoneValue.text = word
        phoneRow?.contentDescription = "${activity.getString(R.string.shell_mobile_menu_agent_on_phone)}, $word"
    }

    // The keys' row while any are kept, with how many; laid again only when it comes or goes.
    private fun sayKeys() {
        val shown = KeysPress.shown(activity)
        val there = keysRow.parent != null
        if (shown) {
            val count = KeysPress.count(activity)
            if (keysValue.text.toString() != count) keysValue.text = count
            keysRow.contentDescription = listOf(activity.getString(R.string.recovery_keys_title), count).filter(String::isNotEmpty).joinToString(", ")
        }
        if (shown == there) return
        if (shown) phoneGroup.addView(keysRow) else phoneGroup.removeView(keysRow)
        divide(phoneGroup)
        // The row that is last now has no rule under it, whichever it is.
        phoneGroup.getChildAt(phoneGroup.childCount - 1)?.foreground = null
    }

    // Without an open sandbox there is nobody to connect to, and the phone's own screen takes a pairing code.
    private fun phonePressed() {
        val connect = PhoneDoor.page()
        if (connect != null && sandbox != null) place(connect, activity.getString(R.string.shell_mobile_menu_agent_on_phone)) else PhoneDoor.settings(activity)
    }

    // Redesign area 7: on, off (a press asks), or blocked (only Android's settings can turn them on).
    private fun sayNotifications() {
        val word = activity.getString(
            when (NotifyPermission.state(activity)) {
                NotifyPermission.State.ON -> R.string.chat_composer_more_on
                NotifyPermission.State.OFF -> R.string.chat_composer_more_off
                NotifyPermission.State.BLOCKED -> R.string.needs_card_switch_off
            },
        )
        if (notificationsValue.text.toString() == word) return
        notificationsValue.text = word
        phoneGroup.getChildAt(0)?.contentDescription = "${activity.getString(R.string.settings_section_notifications)}, $word"
    }

    // What somebody owes and what is only worth knowing, apart, as the web's Menu lists them: in the page's own sentences
    // while it stands on the sandbox, with the press it offers under one, and before that in the core's shorter ones.
    private fun fillNeeds() {
        val told = page?.needs
        val (owed, notes) = if (told != null) {
            told.partition { it.owed }.map { rows -> rows.flatMap(::needRows) }
        } else {
            needs.partition { it.owed }.map { rows -> rows.map(::needRow) }
        }
        fillRows(needsLabel, needsGroup, owed)
        fillRows(notesLabel, notesGroup, notes)
    }

    private fun <T, R> Pair<List<T>, List<T>>.map(each: (List<T>) -> List<R>): Pair<List<R>, List<R>> = each(first) to each(second)

    private fun needRow(row: NeedsRow): View {
        val answered = whereNeeds(row)
        return menuRow(answered.icon, sentence(row), null, wrap = true) { place(answered.path, activity.getString(answered.label(AppState.snapshot.words))) }
    }

    private fun needRows(need: PageShell.Need): List<View> {
        val glyph = SectionGlyph(need.glyph, ui.color(if (need.tone == TileBadge.WARNING) R.color.warning else R.color.accent))
        // The bar goes by the page's own name.
        val row = menuRow(glyph, need.says, null, wrap = true) { place(need.path, "") }
        val press = need.press ?: return listOf(row)
        row.tag = JOINED
        return listOf(row, pressRow(press.label, need.failure ?: need.pressSays, need.failure != null, need.busy) { PageShells.press(press.id) })
    }

    // The press that answers the row over it without leaving here: its words in the link's ink under that row's, what it
    // costs or why it was refused, and a turning mark in the glyph's place while it is under way.
    private fun pressRow(title: String, says: String?, failed: Boolean, busy: Boolean, onClick: () -> Unit): View {
        val slot = LayoutParams(ui.dp(18), ui.dp(18)).apply { marginEnd = ui.dp(12) }
        val lead = if (busy) {
            ProgressBar(activity, null, android.R.attr.progressBarStyleSmall).apply {
                isIndeterminate = true
                indeterminateTintList = ColorStateList.valueOf(ui.color(R.color.link))
                importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            }
        } else {
            View(activity)
        }
        val words = ui.column(ui.text(title, Ui.Type.ITEM, R.color.link)).apply {
            says?.let { addView(ui.text(it, Ui.Type.META, if (failed) R.color.danger else R.color.muted)) }
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
        }
        return ui.row(lead.apply { layoutParams = slot }, words).apply {
            minimumHeight = ui.dp(50)
            setPadding(ui.dp(14), ui.dp(4), ui.dp(14), ui.dp(8))
            isEnabled = !busy
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
        }
    }

    private fun fillRows(label: View?, group: LinearLayout, rows: List<View>) {
        group.removeAllViews()
        val shown = if (rows.isEmpty()) GONE else VISIBLE
        label?.visibility = shown
        group.visibility = shown
        rows.forEach(group::addView)
        divide(group)
    }

    // A first run's checklist, first while it lasts; put away, the account's rows bring it back.
    private fun fillStart() {
        val start = page?.start?.takeIf { it.press == null }
        fillRows(null, startGroup, listOfNotNull(start?.let { menuRow(R.drawable.glyph_list_check, it.label, value(it.says.orEmpty())) { place(it.path, it.label) } }))
        start?.says?.let { startGroup.getChildAt(0).contentDescription = "${start.label}, $it" }
    }

    // Who else is on the sandbox now, and what each is doing.
    private fun fillHere() = fillRows(hereLabel, hereGroup, page?.here.orEmpty().map(::personRow))

    private fun personRow(person: PageShell.Person): View {
        val face = PersonFace(ui, person).apply { layoutParams = LayoutParams(ui.dp(FACE), ui.dp(FACE)).apply { marginEnd = ui.dp(12) } }
        val words = ui.column(
            ui.text(person.name, Ui.Type.ITEM).apply {
                isSingleLine = true
                ellipsize = TextUtils.TruncateAt.END
            },
            ui.text(person.says, Ui.Type.META, R.color.muted).apply {
                isSingleLine = true
                ellipsize = TextUtils.TruncateAt.END
            },
        ).apply { layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f) }
        return ui.row(face, words).apply {
            minimumHeight = ui.dp(50)
            setPadding(ui.dp(14), ui.dp(8), ui.dp(14), ui.dp(8))
            ViewCompat.setScreenReaderFocusable(this, true)
        }
    }

    private fun refreshPin() {
        val open = sandbox ?: return
        if (canPin != SandboxPin.supported(activity)) fillPlaces(open)
    }

    private fun fillPlaces(open: SandboxRow?) {
        sandboxGroup.removeAllViews()
        val shown = if (open == null) GONE else VISIBLE
        sandboxLabel.visibility = shown
        sandboxGroup.visibility = shown
        if (open == null) return
        sandboxLabel.text = open.name
        sandboxLabel.contentDescription = "${open.name}, ${SandboxSheet.placement(activity, open)}"
        linksRow = null
        linksValue = null
        doorRows.clear()
        doors = Sections.of(open.id).map(Section::door)
        for (door in doors) {
            val count = value("").apply { fontFeatureSettings = "tnum" }
            val glyph = door.glyph?.let { SectionGlyph(it, ui.color(R.color.accent)) } ?: ui.icon(R.drawable.glyph_box, R.color.accent)
            val row = menuRow(glyph, door.label, count) { place(door.path, door.label) }
            doorRows[door.path] = row to count
            sandboxGroup.addView(row)
        }
        for (screen in boxPlaces(open.role)) {
            val title = activity.getString(screen.label)
            // A guest's one business in the sandbox's settings is its own card in Access.
            val path = if (screen.path == SETTINGS && open.role == "guest") "$SETTINGS/access" else screen.path
            val count = if (screen.path == CAPABILITIES) value("") else null
            val row = menuRow(screen.icon, title, count) { place(path, title) }
            if (count != null) {
                linksRow = row
                linksValue = count
            }
            sandboxGroup.addView(row)
        }
        canPin = SandboxPin.supported(activity)
        if (canPin && !open.unfinished) {
            sandboxGroup.addView(menuRow(R.drawable.logo_home, activity.getString(R.string.shell_mobile_menu_pin_sandbox), null, wrap = true, goes = AccountPlaces.Goes.ACTS) {
                SandboxPin.ask(activity, open)
            })
        }
        divide(sandboxGroup)
        sayLive()
        saySections()
    }

    // How much waits in each place a view adds; the rows are laid anew only when the places themselves are others.
    private fun saySections() {
        val open = sandbox ?: return
        val sections = Sections.of(open.id)
        if (sections.map(Section::door) != doors) return fillPlaces(open)
        for (section in sections) {
            val (row, value) = doorRows[section.path] ?: continue
            val words = if (section.count > 0) badgeFigure(section.count) else ""
            if (value.text.toString() != words) value.text = words
            value.setTextColor(ui.color(countInk(section.tone)))
            val said = section.says ?: words
            row.contentDescription = if (said.isEmpty()) null else "${section.label}, $said"
        }
    }

    // "3 live" on Connections (redesign area 3b), whose Devices the computers are: those that answer, as the core last read
    // them; nothing until then. What waits there instead, while something does.
    private fun sayLive() {
        val value = linksValue ?: return
        val held = page?.connections?.takeIf { it.count > 0 }
        val count = live?.toInt()
        val words = held?.let { badgeFigure(it.count) } ?: count?.let { activity.resources.getQuantityString(R.plurals.sandbox_device_board_live_count, it, it) }.orEmpty()
        value.text = words
        value.setTextColor(ui.color(countInk(held?.tone)))
        val title = activity.getString(R.string.shared_capabilities)
        linksRow?.contentDescription = if (words.isEmpty()) null else "$title, ${held?.says ?: words}"
    }

    @ColorRes
    private fun countInk(tone: String?): Int =
        when (tone) {
            TileBadge.DANGER -> R.color.danger
            TileBadge.WARNING -> R.color.warning
            else -> R.color.muted
        }

    // The account's places, from the sheet's own list: drawn again only when its rows change (a new count, another account).
    private fun fillAccount() {
        accountTold = places.told
        accountGroup.removeAllViews()
        for (row in places.rows(email)) {
            val value = row.value?.let { value(it).apply { fontFeatureSettings = "tnum" } }
            accountGroup.addView(
                menuRow(row.icon, row.title, value, goes = row.goes) { row.open() }.apply {
                    row.described?.let { contentDescription = "${row.title}, $it" }
                },
            )
        }
        divide(accountGroup)
    }

    // The web's sentence for each row, the count or name it carries put in.
    private fun sentence(row: NeedsRow): String {
        val res = activity.resources
        val count = row.count.toInt()
        val name = row.subject.orEmpty()
        val detail = row.detail.orEmpty()
        val free = Formatter.formatShortFileSize(activity, row.bytes?.toLong() ?: 0L)
        val ago = row.since?.let { DateUtils.getRelativeTimeSpanString(it.toLong(), System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString() }.orEmpty()
        val day = row.since?.let { DateUtils.formatDateTime(activity, it.toLong(), DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_YEAR) }.orEmpty()
        return when (row.kind) {
            NeedsKind.Disk -> activity.getString(R.string.sandbox_sandbox_attention_disk_low, free, count.toString())
            NeedsKind.Gpu -> activity.getString(R.string.sandbox_sandbox_attention_gpu_paused)
            NeedsKind.Away -> activity.getString(R.string.sandbox_sandbox_attention_computer_away, name, ago)
            NeedsKind.Uninstalled -> activity.getString(R.string.sandbox_sandbox_attention_computer_uninstalled, name, ago, detail)
            NeedsKind.Unlinked -> activity.getString(R.string.sandbox_sandbox_attention_computer_unlinked, name, ago, detail)
            NeedsKind.CiDiskUnkept -> activity.getString(R.string.sandbox_sandbox_attention_ci_disk_unkept, name, free, detail)
            NeedsKind.CiDiskStopped -> activity.getString(R.string.sandbox_sandbox_attention_ci_disk_stopped, name, ago, free, detail)
            NeedsKind.CiDiskFailing -> activity.getString(R.string.sandbox_sandbox_attention_ci_disk_failing, name, free, detail)
            NeedsKind.CiDiskShort -> activity.getString(R.string.sandbox_sandbox_attention_ci_disk_short, name, free, detail)
            NeedsKind.CiDiskHeld -> activity.getString(R.string.sandbox_sandbox_attention_ci_disk_held, name, free, detail)
            NeedsKind.BackupDamaged -> activity.getString(R.string.sandbox_device_backups_trouble_damaged, name)
            NeedsKind.BackupDamagedOutside -> activity.getString(R.string.sandbox_device_backups_trouble_damaged_outside, name)
            NeedsKind.BackupUntrusted -> activity.getString(R.string.sandbox_device_backups_trouble_restore_failed, name)
            NeedsKind.BackupNoWorkspace -> activity.getString(R.string.sandbox_device_backups_trouble_no_workspace, name)
            NeedsKind.BackupPartial -> activity.getString(R.string.sandbox_device_backups_trouble_partial, name)
            NeedsKind.BackupSmaller -> activity.getString(R.string.sandbox_device_backups_trouble_smaller, name)
            NeedsKind.BackupOld -> activity.getString(R.string.sandbox_device_backups_trouble_old, name, day)
            NeedsKind.BackupOutsideOld -> activity.getString(R.string.sandbox_device_backups_trouble_outside_old, name, day)
            NeedsKind.BackupOutsideNone -> activity.getString(R.string.sandbox_device_backups_trouble_outside_none, name)
            NeedsKind.Backup -> listOfNotNull(activity.getString(R.string.workspace_backup_not_backed_up), row.subject).joinToString(" · ")
            NeedsKind.NoAccount -> activity.getString(R.string.sandbox_sandbox_attention_no_ai_account_connected)
            NeedsKind.Rebuild -> activity.getString(R.string.sandbox_sandbox_attention_rebuild_needed_to_finish)
            NeedsKind.Apply -> activity.getString(R.string.sandbox_sandbox_attention_apply_to_finish)
            NeedsKind.Building -> activity.getString(R.string.sandbox_sandbox_attention_environment_building)
            NeedsKind.Proposal -> activity.getString(R.string.sandbox_sandbox_attention_agent_proposed_change_to)
            NeedsKind.MovedExtension -> activity.getString(R.string.sandbox_sandbox_attention_extension_moved, detail)
            NeedsKind.Extensions -> res.getQuantityString(R.plurals.sandbox_sandbox_attention_extensions_waiting, count, count)
            NeedsKind.Sync -> activity.getString(R.string.sandbox_sandbox_attention_desktop_sync_stopped, name)
            NeedsKind.NoRemote -> activity.getString(R.string.sandbox_sandbox_attention_no_repository_to_push_to)
            NeedsKind.Ports -> res.getQuantityString(R.plurals.sandbox_sandbox_attention_ports_taken, count, count)
            NeedsKind.Update -> activity.getString(R.string.sandbox_sandbox_attention_new_sandbox_version_available)
            NeedsKind.UpdateReady -> activity.getString(R.string.sandbox_sandbox_attention_sandbox_update_ready_to)
            NeedsKind.Access -> res.getQuantityString(R.plurals.sandbox_sandbox_attention_people_ask_for_access, count, count)
            NeedsKind.Unread -> res.getQuantityString(R.plurals.sandbox_sandbox_attention_messages_unread, count, count)
            NeedsKind.Contacts -> res.getQuantityString(R.plurals.sandbox_sandbox_attention_contact_requests, count, count)
        }
    }

    private fun menuRow(icon: Int, title: String, value: TextView?, wrap: Boolean = false, goes: AccountPlaces.Goes = AccountPlaces.Goes.IN, onClick: () -> Unit): View =
        menuRow(ui.icon(icon, R.color.accent), title, value, wrap, goes, onClick)

    // One row of a group (the mock's `.mrow`): its glyph in the accent, its words, a value, and a chevron (the web's
    // external-link mark on one that leaves the app, as the avatar's sheet draws it, and none on one that goes nowhere);
    // 50 tall.
    private fun menuRow(
        icon: Drawable,
        title: String,
        value: TextView?,
        wrap: Boolean = false,
        goes: AccountPlaces.Goes = AccountPlaces.Goes.IN,
        onClick: () -> Unit,
    ): View {
        val glyph = ImageView(activity).apply {
            setImageDrawable(icon)
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LayoutParams(ui.dp(18), ui.dp(18)).apply { marginEnd = ui.dp(12) }
        }
        val words = ui.text(title, Ui.Type.ITEM).apply {
            maxLines = if (wrap) 6 else 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
        }
        val chevron = ImageView(activity).apply {
            if (goes == AccountPlaces.Goes.ACTS) visibility = GONE
            setImageDrawable(ui.icon(if (goes == AccountPlaces.Goes.OUT) R.drawable.glyph_external_link else R.drawable.glyph_chevron_right, R.color.faint))
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LayoutParams(ui.dp(14), ui.dp(14)).apply { marginStart = ui.dp(10) }
        }
        return ui.row(glyph, words).apply {
            value?.let(::addView)
            addView(chevron)
            minimumHeight = ui.dp(50)
            setPadding(ui.dp(14), ui.dp(8), ui.dp(14), ui.dp(8))
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
        }
    }

    private fun value(text: String): TextView = ui.text(text, Ui.Type.META, R.color.muted).apply {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        // An address longer than the row gives up its middle, never the row's name.
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.MIDDLE
        maxWidth = ui.dp(VALUE_WIDTH)
    }

    // A group's label, the lane's (`.lane`): muted, a heading to TalkBack.
    private fun label(text: String): TextView =
        ui.text(text, Ui.Type.LABEL, R.color.muted).apply {
            ViewCompat.setAccessibilityHeading(this, true)
            setPadding(ui.dp(4), ui.dp(14), ui.dp(4), ui.dp(8))
        }

    // A group: the card's face, 18 round, its rows clipped to it, with the card's drop baked in (no elevation).
    private fun group(): LinearLayout =
        LinearLayout(activity).apply {
            orientation = VERTICAL
            background = Plate(
                corners = FloatArray(4) { ui.px(GROUP_RADIUS) },
                colors = intArrayOf(ui.color(R.color.card_face_top), ui.color(R.color.card_face_bottom)),
                angle = 145f,
                lip = ui.color(R.color.card_lip),
                hair = ui.px(1f),
                shadow = Shadow.of(activity, Lift.CARD, GROUP_RADIUS, ui.night),
            )
        }

    // The hairline under every row but the last (`.mrow` and its `:last-child`), and each row's press in the group's
    // shape: the first one's top corners round, the last one's bottom ones.
    private fun divide(group: LinearLayout) {
        val last = group.childCount - 1
        for (index in 0..last) {
            val row = group.getChildAt(index)
            row.background = press(top = index == 0, bottom = index == last)
            if (index < last && row.tag != JOINED) row.foreground = Hairline(ui.color(R.color.line_subtle), ui.px(1f))
        }
    }

    private fun press(top: Boolean, bottom: Boolean): RippleDrawable {
        val t = if (top) ui.px(GROUP_RADIUS) else 0f
        val b = if (bottom) ui.px(GROUP_RADIUS) else 0f
        val mask = GradientDrawable().apply {
            setColor(Color.WHITE)
            cornerRadii = floatArrayOf(t, t, t, t, b, b, b, b)
        }
        return RippleDrawable(ColorStateList.valueOf(ui.color(R.color.primary_tint)), null, mask)
    }

    private companion object {
        const val GROUP_RADIUS = 18f
        const val VALUE_WIDTH = 200
        const val FACE = 28

        /** The tag of a row the next one belongs to: no rule stands between them. */
        const val JOINED = "joined"

        /** Where a row is answered, under the name its page goes by, and the row's glyph. */
        private class Answered(val icon: Int, val path: String, val label: (Vocabulary) -> Int)

        // The computer's own page; one of its systems (`rig::wsl:arch`) is on that computer's.
        private fun backupsOf(row: NeedsRow): String = "$DEVICES?device=${Uri.encode(row.subject.orEmpty().substringBefore("::"))}#backups"

        // As `sandboxAttention.ts` points them.
        private fun whereNeeds(row: NeedsRow): Answered =
            when (row.kind) {
                NeedsKind.Disk -> Answered(R.drawable.glyph_database, "/sandbox#sandbox-storage") { R.string.sandbox_access_profiles_sandbox }
                NeedsKind.Gpu -> Answered(R.drawable.glyph_exclamation_triangle, "/sandbox") { R.string.sandbox_access_profiles_sandbox }
                NeedsKind.Away, NeedsKind.Uninstalled, NeedsKind.Unlinked, NeedsKind.Sync, NeedsKind.Ports ->
                    Answered(R.drawable.glyph_desktop, DEVICES) { R.string.sandbox_words_devices_section }
                NeedsKind.CiDiskUnkept, NeedsKind.CiDiskStopped, NeedsKind.CiDiskFailing, NeedsKind.CiDiskShort, NeedsKind.CiDiskHeld ->
                    Answered(R.drawable.glyph_database, DEVICES) { R.string.sandbox_words_devices_section }
                NeedsKind.BackupDamaged, NeedsKind.BackupDamagedOutside, NeedsKind.BackupUntrusted, NeedsKind.BackupNoWorkspace, NeedsKind.BackupPartial,
                NeedsKind.BackupSmaller, NeedsKind.BackupOld, NeedsKind.BackupOutsideOld ->
                    Answered(R.drawable.glyph_history, backupsOf(row)) { R.string.sandbox_words_devices_section }
                // What neither git nor another place has is put on git: a second copy that costs no disk.
                NeedsKind.BackupOutsideNone -> when (row.detail) {
                    null -> Answered(R.drawable.glyph_history, backupsOf(row)) { R.string.sandbox_words_devices_section }
                    "root" -> Answered(R.drawable.glyph_history, PUBLISH) { R.string.sandbox_words_environment }
                    else -> Answered(R.drawable.glyph_history, "/workspace?panel=changes", Vocabulary::changes)
                }
                NeedsKind.Backup -> Answered(R.drawable.glyph_cloud_upload, "/workspace?panel=changes", Vocabulary::changes)
                NeedsKind.NoAccount -> Answered(R.drawable.glyph_sparkles, "/sandbox/models") { R.string.shared_models }
                NeedsKind.Rebuild, NeedsKind.Apply ->
                    Answered(R.drawable.glyph_exclamation_triangle, "/sandbox/environment#sandbox-rebuild") { R.string.sandbox_words_environment }
                NeedsKind.Building -> Answered(R.drawable.glyph_box, "/sandbox/environment#sandbox-rebuild") { R.string.sandbox_words_environment }
                NeedsKind.Proposal -> Answered(R.drawable.glyph_exclamation_triangle, "/sandbox/environment") { R.string.sandbox_words_environment }
                NeedsKind.MovedExtension -> Answered(R.drawable.glyph_extensions, "$CAPABILITIES/extension") { R.string.shared_capabilities }
                NeedsKind.Extensions -> Answered(R.drawable.glyph_extensions, "/sandbox/extensions") { R.string.sandbox_sandbox_nav_extensions }
                NeedsKind.NoRemote -> Answered(R.drawable.glyph_code, PUBLISH) { R.string.sandbox_words_environment }
                NeedsKind.Update, NeedsKind.UpdateReady ->
                    Answered(R.drawable.glyph_arrow_circle_up, "/sandbox#sandbox-update-action") { R.string.sandbox_access_profiles_sandbox }
                NeedsKind.Access -> Answered(R.drawable.glyph_users, "/sandbox/access") { R.string.sandbox_words_access }
                NeedsKind.Unread -> Answered(R.drawable.glyph_envelope, "/messages") { R.string.sandbox_contacts_view_title }
                NeedsKind.Contacts -> Answered(R.drawable.glyph_users, "/messages") { R.string.sandbox_contacts_view_title }
            }
    }
}

/** Somebody's face where there is no picture of them, as the web's Avatar draws it: their initials on their own colour, grey while they are away. */
@SuppressLint("ViewConstructor")
private class PersonFace(ui: Ui, private val person: PageShell.Person) : View(ui.context) {
    private val disc = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
        color = ColorUtils.HSLToColor(floatArrayOf(person.hue, if (person.idle) 0f else 0.55f, 0.28f))
    }
    private val ink = ui.paint(Ui.Type.LABEL, Color.WHITE).apply { textAlign = android.graphics.Paint.Align.CENTER }

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    override fun onDraw(canvas: android.graphics.Canvas) {
        ink.textSize = height * 0.4f
        canvas.drawCircle(width / 2f, height / 2f, height / 2f, disc)
        canvas.drawText(person.initials, width / 2f, height / 2f - (ink.descent() + ink.ascent()) / 2, ink)
    }
}

/** A 1 px rule along a row's foot, drawn as its foreground so the row needs no extra view. */
private class Hairline(color: Int, private val height: Float) : android.graphics.drawable.Drawable() {
    private val paint = android.graphics.Paint().apply { this.color = color }

    override fun draw(canvas: android.graphics.Canvas) {
        val box = bounds
        canvas.drawRect(box.left.toFloat(), box.bottom - height, box.right.toFloat(), box.bottom.toFloat(), paint)
    }

    override fun setAlpha(alpha: Int) = Unit

    override fun setColorFilter(colorFilter: android.graphics.ColorFilter?) = Unit

    @Deprecated("Deprecated in Java", ReplaceWith("PixelFormat.TRANSLUCENT", "android.graphics.PixelFormat"))
    override fun getOpacity(): Int = android.graphics.PixelFormat.TRANSLUCENT
}

private const val SETTINGS = "/sandbox"
private const val DEVICES = "/devices"
private const val PUBLISH = "/sandbox/environment#sandbox-publish"
private const val CAPABILITIES = "/capabilities"

/** One of the open sandbox's places the bar has no tile for: its words, glyph, route, and the tier it asks for. */
internal data class BoxPlace(val label: Int, val icon: Int, val path: String, val floor: String)

// The legacy routes the web reads (sandbox-contract app-routes/legacy.ts), `?sandbox=` added by the shell. The terminal
// is the whole sandbox, so its page turns away anyone below a maintainer, as the web's own More leaves it out for them.
private val BOX_PLACES = listOf(
    BoxPlace(R.string.shared_terminal, R.drawable.glyph_terminal, "/terminal", floor = "maintainer"),
    BoxPlace(R.string.shared_browsers, R.drawable.glyph_browsers, "/browsers", floor = "viewer"),
    BoxPlace(R.string.shared_capabilities, R.drawable.glyph_plug, CAPABILITIES, floor = "maintainer"),
    BoxPlace(R.string.sandbox_access_profiles_sandbox, R.drawable.glyph_cog, SETTINGS, floor = "guest"),
)

/** The places More offers someone of [role] on the open sandbox. */
internal fun boxPlaces(role: String?): List<BoxPlace> = BOX_PLACES.filter { SandboxSheet.atLeast(role, it.floor) }
