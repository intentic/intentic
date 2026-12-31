package dev.intentic.app.shell

import android.annotation.SuppressLint
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
import android.text.format.DateUtils
import android.text.format.Formatter
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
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
 * labelled groups of rows (the mock's `.group`, `.mrow`). Needs you first, the rows behind the tile's badge in the web's
 * own sentences (`sandboxAttention.ts`), and what is only worth knowing; then the open sandbox's places the bar has no
 * tile for, each opening its web screen: first those its views add ([Sections]: Asks, the Inbox, Automations), each
 * saying how much waits there, then its own, Devices saying how many computers are live; then This phone, whose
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
    // Redesign area 3b: the Account group, and the Devices row's count of live computers.
    private val accountGroup = group()
    private var email: String? = null
    private val scroller = ScrollView(activity)

    /** Told each scroll, by how far (positive toward the end) and whether it stands at either end: the dock's. */
    var scrolled: (dy: Int, atStart: Boolean, atEnd: Boolean) -> Unit = { _, _, _ -> }
    private var live: UInt? = null
    private var devicesRow: View? = null
    private var devicesValue: TextView? = null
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
        fillNeeds(needs)
        fillPlaces(sandbox)
        fillAccount()
        places.observe(::fillAccount)
        val column = ui.column(
            needsLabel,
            needsGroup,
            notesLabel,
            notesGroup,
            sandboxLabel,
            sandboxGroup,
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
            fillNeeds(nextNeeds)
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

    // What somebody owes and what is only worth knowing, apart, as the web's Menu lists them.
    private fun fillNeeds(rows: List<NeedsRow>) {
        val (owed, notes) = rows.partition { it.owed }
        fillRows(needsLabel, needsGroup, owed)
        fillRows(notesLabel, notesGroup, notes)
    }

    private fun fillRows(label: View, group: LinearLayout, rows: List<NeedsRow>) {
        group.removeAllViews()
        val shown = if (rows.isEmpty()) GONE else VISIBLE
        label.visibility = shown
        group.visibility = shown
        for (row in rows) {
            val answered = whereNeeds(row.kind)
            group.addView(menuRow(answered.icon, sentence(row), null, wrap = true) { place(answered.path, activity.getString(answered.label(AppState.snapshot.words))) })
        }
        divide(group)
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
        devicesRow = null
        devicesValue = null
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
            val count = if (screen.path == DEVICES) value("") else null
            val row = menuRow(screen.icon, title, count) { place(path, title) }
            if (count != null) {
                devicesRow = row
                devicesValue = count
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
            value.setTextColor(ui.color(if (section.tone == "danger") R.color.danger else if (section.tone == "warning") R.color.warning else R.color.muted))
            val said = section.says ?: words
            row.contentDescription = if (said.isEmpty()) null else "${section.label}, $said"
        }
    }

    // "3 live" on Devices (redesign area 3b): the computers that answer, as the core last read them; nothing until then.
    private fun sayLive() {
        val value = devicesValue ?: return
        val count = live?.toInt()
        val words = count?.let { activity.resources.getQuantityString(R.plurals.sandbox_device_board_live_count, it, it) }.orEmpty()
        if (value.text.toString() == words) return
        value.text = words
        val title = activity.getString(R.string.sandbox_words_devices_section)
        devicesRow?.contentDescription = if (words.isEmpty()) null else "$title, $words"
    }

    // The account's places, from the sheet's own list: drawn again only when its rows change (a new count, another account).
    private fun fillAccount() {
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
            maxLines = if (wrap) 3 else 1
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
            if (index < last) row.foreground = Hairline(ui.color(R.color.line_subtle), ui.px(1f))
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

        /** Where a row is answered, under the name its page goes by, and the row's glyph. */
        private class Answered(val icon: Int, val path: String, val label: (Vocabulary) -> Int)

        // As `sandboxAttention.ts` points them.
        private fun whereNeeds(kind: NeedsKind): Answered =
            when (kind) {
                NeedsKind.Disk -> Answered(R.drawable.glyph_database, "/sandbox#sandbox-storage") { R.string.sandbox_access_profiles_sandbox }
                NeedsKind.Gpu -> Answered(R.drawable.glyph_exclamation_triangle, "/sandbox") { R.string.sandbox_access_profiles_sandbox }
                NeedsKind.Away, NeedsKind.Uninstalled, NeedsKind.Unlinked, NeedsKind.Sync, NeedsKind.Ports ->
                    Answered(R.drawable.glyph_desktop, DEVICES) { R.string.sandbox_words_devices_section }
                NeedsKind.CiDiskUnkept, NeedsKind.CiDiskStopped, NeedsKind.CiDiskFailing, NeedsKind.CiDiskShort, NeedsKind.CiDiskHeld ->
                    Answered(R.drawable.glyph_database, DEVICES) { R.string.sandbox_words_devices_section }
                NeedsKind.Backup -> Answered(R.drawable.glyph_cloud_upload, "/workspace?panel=changes", Vocabulary::changes)
                NeedsKind.NoAccount -> Answered(R.drawable.glyph_sparkles, "/sandbox/models") { R.string.shared_models }
                NeedsKind.Rebuild, NeedsKind.Apply ->
                    Answered(R.drawable.glyph_exclamation_triangle, "/sandbox/environment#sandbox-rebuild") { R.string.sandbox_words_environment }
                NeedsKind.Building -> Answered(R.drawable.glyph_box, "/sandbox/environment#sandbox-rebuild") { R.string.sandbox_words_environment }
                NeedsKind.Proposal -> Answered(R.drawable.glyph_exclamation_triangle, "/sandbox/environment") { R.string.sandbox_words_environment }
                NeedsKind.MovedExtension -> Answered(R.drawable.glyph_extensions, "$CAPABILITIES/extension") { R.string.shared_capabilities }
                NeedsKind.Extensions -> Answered(R.drawable.glyph_extensions, "/sandbox/extensions") { R.string.sandbox_sandbox_nav_extensions }
                NeedsKind.NoRemote -> Answered(R.drawable.glyph_code, "/sandbox/environment#sandbox-publish") { R.string.sandbox_words_environment }
                NeedsKind.Update, NeedsKind.UpdateReady ->
                    Answered(R.drawable.glyph_arrow_circle_up, "/sandbox#sandbox-update-action") { R.string.sandbox_access_profiles_sandbox }
                NeedsKind.Access -> Answered(R.drawable.glyph_users, "/sandbox/access") { R.string.sandbox_words_access }
                NeedsKind.Unread -> Answered(R.drawable.glyph_envelope, "/messages") { R.string.sandbox_contacts_view_title }
                NeedsKind.Contacts -> Answered(R.drawable.glyph_users, "/messages") { R.string.sandbox_contacts_view_title }
            }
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
private const val CAPABILITIES = "/capabilities"

/** One of the open sandbox's places the bar has no tile for: its words, glyph, route, and the tier it asks for. */
internal data class BoxPlace(val label: Int, val icon: Int, val path: String, val floor: String)

// The legacy routes the web reads (sandbox-contract app-routes/legacy.ts), `?sandbox=` added by the shell. The terminal
// is the whole sandbox, so its page turns away anyone below a maintainer, as the web's own More leaves it out for them.
private val BOX_PLACES = listOf(
    BoxPlace(R.string.shared_terminal, R.drawable.glyph_terminal, "/terminal", floor = "maintainer"),
    BoxPlace(R.string.sandbox_words_devices_section, R.drawable.glyph_desktop, DEVICES, floor = "maintainer"),
    BoxPlace(R.string.shared_browsers, R.drawable.glyph_browsers, "/browsers", floor = "viewer"),
    BoxPlace(R.string.shared_capabilities, R.drawable.glyph_plug, CAPABILITIES, floor = "maintainer"),
    BoxPlace(R.string.sandbox_access_profiles_sandbox, R.drawable.glyph_cog, SETTINGS, floor = "guest"),
)

/** The places More offers someone of [role] on the open sandbox. */
internal fun boxPlaces(role: String?): List<BoxPlace> = BOX_PLACES.filter { SandboxSheet.atLeast(role, it.floor) }
