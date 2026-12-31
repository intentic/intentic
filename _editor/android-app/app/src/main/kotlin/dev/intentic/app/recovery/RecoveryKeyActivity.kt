package dev.intentic.app.recovery

import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.graphics.text.LineBreaker
import android.os.Bundle
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import dev.intentic.app.R
import dev.intentic.app.ui.Lift
import dev.intentic.app.ui.Looks
import dev.intentic.app.ui.Plate
import dev.intentic.app.ui.Shadow
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.padForBars
import dev.intentic.device.platform.Sealed
import java.text.DateFormat
import java.util.Date
import java.util.UUID

/**
 * Where this phone keeps the recovery keys of Intentic OS PCs, and shows one while its PC cannot unlock its disk. It opens
 * from the PC's QR code ([KeyLinkActivity], which hands it the key in memory) with that key and the press that keeps it;
 * and from the app's own places (This phone in More, the assistant's menu, the sign-in screen, an account with no sandbox)
 * with the keys kept: one at once, several as a list. It needs nobody signed in, no sandbox and no network, and it starts
 * no connection: the core and the phone's link to a sandbox are never told it is open (IntenticApp).
 *
 * Who sees a key: whoever looks at the screen, after the phone's own lock for one already kept ([PhoneLock]), and TalkBack
 * for them. The window is FLAG_SECURE and the groups are [Sealed], so no screenshot, screen sharing, Recents picture,
 * agent or other accessibility service gets them. Nothing here copies, shares, logs or notifies a key.
 *
 * A key just scanned stays on screen as it was once kept, so the group the PC then asks for is there to read. Kept, it asks
 * for the lock again once the screen has been out of sight.
 */
class RecoveryKeyActivity : ComponentActivity() {
    private lateinit var ui: Ui
    private lateinit var kept: KeptKeys
    private lateinit var lock: PhoneLock
    private lateinit var title: TextView
    private lateinit var holder: FrameLayout
    private var madeIn = 0

    // The link just scanned (by its token in [arrived]), and what keeping it did; null once it is only a kept key.
    private var scan: String? = null
    private var keeping: KeptKeys.Keeping? = null

    // The kept key on screen, by its letters, and whether the list is what Back returns to.
    private var picked: String? = null
    private var fromList = false

    // Whether the kept key on screen is shown (the phone's lock given, or none to give) since the screen came into sight,
    // whether the lock is being asked, and what Android said if it was not given; "" for a turn away or a Hide.
    private var unlocked = false
    private var asking = false
    private var resumed = false
    private var refusal: CharSequence? = null
    private var page: KeyPage? = null

    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        Looks.apply(this, base.resources.configuration)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // Before anything is drawn: no screenshot, recording, screen sharing or Recents picture of this window, ever.
        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        madeIn = Looks.generation
        ui = Ui(this)
        kept = KeptKeys.on(this)
        lock = PhoneLock.used
        ui.ground(this)
        title = ui.barTitle("").apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(4) }
        }
        val back = ui.iconButton(R.drawable.ic_back, getString(R.string.ui_action_back)) { stepBack() }
        val bar = ui.row(back, title).apply {
            setPadding(ui.dp(4), ui.dp(4), ui.dp(16), ui.dp(4))
            padForBars(bottom = false)
        }
        holder = FrameLayout(this).apply { layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f) }
        setContentView(ui.column(bar, holder))
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = stepBack()
        })
        // Made again under a new look: the same place, never the key itself, which is read again from where it is kept.
        scan = savedInstanceState?.getString(SCAN) ?: intent.getStringExtra(SCAN)
        // The key on screen, by when it was kept: its letters go into no Bundle, which Android holds outside this process.
        picked = savedInstanceState?.getLong(PICKED, -1L)?.takeIf { it >= 0 }?.let { at ->
            (kept.read() as? KeptKeys.Shelf.Keys)?.keys?.firstOrNull { it.kept == at }?.key?.letters
        }
        fromList = savedInstanceState?.getBoolean(FROM_LIST) ?: false
        arrive()
        render()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        // Another code scanned while this screen was up: that one, from the start.
        val next = intent.getStringExtra(SCAN) ?: return
        scan?.let(arrived::remove)
        scan = next
        picked = null
        fromList = false
        arrive()
        render()
    }

    override fun onStart() {
        super.onStart()
        Sealed.shown(this)
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        Looks.refresh(this, madeIn)
        askIfDue()
    }

    override fun onPause() {
        resumed = false
        super.onPause()
    }

    override fun onStop() {
        Sealed.gone(this)
        if (!isChangingConfigurations) hideAgain()
        super.onStop()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(SCAN, scan)
        val at = picked?.let { letters -> (kept.read() as? KeptKeys.Shelf.Keys)?.keys?.firstOrNull { it.key.letters == letters }?.kept }
        if (at != null) outState.putLong(PICKED, at)
        outState.putBoolean(FROM_LIST, fromList)
    }

    override fun onDestroy() {
        if (isFinishing) scan?.let(arrived::remove)
        super.onDestroy()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // Turned on its side or back: laid out for the screen's new shape.
        page = null
        render()
    }

    // A key just scanned is told apart from one already here once, as it arrives: the same key twice changes nothing.
    private fun arrive() {
        val read = scan?.let(arrived::get) as? KeyLink.Read.Key ?: return
        keeping = keeping ?: KeptKeys.Keeping.ALREADY.takeIf { (kept.read() as? KeptKeys.Shelf.Keys)?.keys?.any { it.key.letters == read.key.letters } == true }
    }

    // Out of sight: a kept key needs the lock again, and one just scanned and kept is a kept key from now on.
    private fun hideAgain() {
        unlocked = false
        refusal = null
        val read = scan?.let(arrived::get) as? KeyLink.Read.Key
        if (read != null && keeping != null) {
            arrived.remove(scan)
            scan = null
            keeping = null
            picked = read.key.letters
            fromList = false
        }
        page = null
        render()
    }

    private fun stepBack() {
        if (picked != null && fromList) {
            picked = null
            fromList = false
            page = null
            render()
            return
        }
        finish()
    }

    // --- What is on screen ------------------------------------------------------------------------------------------

    private fun render() {
        val read = scan?.let(arrived::get)
        when {
            read is KeyLink.Read.Key -> showKey(read.key, null)
            read is KeyLink.Read.Refused -> words(
                getString(R.string.recovery_keys_no_link),
                read.group?.let { getString(R.string.recovery_keys_group_wrong, "$it") } ?: getString(R.string.recovery_keys_scan_again),
            )
            // Scanned in a process since ended: there is nothing in memory to show, so what is kept is.
            else -> showKept()
        }
    }

    private fun showKept() {
        when (val shelf = kept.read()) {
            KeptKeys.Shelf.Unreadable -> words(getString(R.string.recovery_keys_title), getString(R.string.recovery_keys_unreadable))
            is KeptKeys.Shelf.Keys -> {
                val keys = shelf.keys
                val one = keys.firstOrNull { it.key.letters == picked } ?: keys.singleOrNull()
                when {
                    keys.isEmpty() -> words(getString(R.string.recovery_keys_none), getString(R.string.recovery_keys_none_how))
                    one != null && (picked != null || keys.size == 1) -> {
                        picked = one.key.letters
                        showKey(one.key, one)
                    }
                    else -> {
                        picked = null
                        list(keys)
                    }
                }
            }
        }
    }

    /** One key's page: [held] is how it is kept, or null for a key just scanned. Laid once, then changed in place. */
    private fun showKey(key: RecoveryKey, held: KeptKeys.Kept?) {
        title.text = ""
        val now = page?.takeIf { it.key == key && it.held == held } ?: KeyPage(key, held).also {
            page = it
            show(it.view)
        }
        now.update()
        askIfDue()
    }

    private fun list(keys: List<KeptKeys.Kept>) {
        page = null
        title.text = getString(R.string.recovery_keys_title)
        val group = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = Plate(
                corners = FloatArray(4) { ui.px(GROUP_RADIUS) },
                colors = intArrayOf(ui.color(R.color.card_face_top), ui.color(R.color.card_face_bottom)),
                angle = 145f,
                lip = ui.color(R.color.card_lip),
                hair = ui.px(1f),
                shadow = Shadow.of(this@RecoveryKeyActivity, Lift.CARD, GROUP_RADIUS, ui.night),
            )
        }
        keys.forEachIndexed { index, each ->
            if (index > 0) group.addView(View(this).apply {
                setBackgroundColor(ui.color(R.color.line_subtle))
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, ui.dp(1)).apply { marginStart = ui.dp(44) }
            })
            group.addView(keyRow(each, top = index == 0, bottom = index == keys.lastIndex))
        }
        show(column(ui.spaced(group, top = 8), note(getString(R.string.recovery_keys_only_here), top = 14)))
    }

    // A PC in the list: its name, when it was kept, and whether a newer key of the same name came after it.
    private fun keyRow(each: KeptKeys.Kept, top: Boolean, bottom: Boolean): View {
        val glyph = ImageView(this).apply {
            setImageDrawable(ui.icon(R.drawable.glyph_desktop, R.color.accent))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(ui.dp(18), ui.dp(18)).apply { marginEnd = ui.dp(14) }
        }
        val words = ui.column(
            ui.text(each.key.pc ?: getString(R.string.recovery_keys_a_pc), Ui.Type.ITEM).apply {
                maxLines = 2
                ellipsize = TextUtils.TruncateAt.END
            },
            ui.text(when_(each), Ui.Type.META, R.color.muted),
        ).apply { layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f) }
        val chevron = ImageView(this).apply {
            setImageDrawable(ui.icon(R.drawable.glyph_chevron_right, R.color.faint))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(ui.dp(14), ui.dp(14)).apply { marginStart = ui.dp(10) }
        }
        return ui.row(glyph, words, chevron).apply {
            minimumHeight = ui.dp(60)
            setPadding(ui.dp(14), ui.dp(10), ui.dp(14), ui.dp(10))
            // The press in the group's shape: the first row's top corners round, the last one's bottom ones.
            val radius = ui.px(GROUP_RADIUS)
            val (t, b) = (if (top) radius else 0f) to (if (bottom) radius else 0f)
            background = RippleDrawable(
                ColorStateList.valueOf(ui.color(R.color.primary_tint)),
                null,
                GradientDrawable().apply {
                    setColor(Color.WHITE)
                    cornerRadii = floatArrayOf(t, t, t, t, b, b, b, b)
                },
            )
            isClickable = true
            isFocusable = true
            setOnClickListener {
                picked = each.key.letters
                fromList = true
                render()
            }
        }
    }

    // A page with nothing but its headline and a line: no link, no key, or keys that cannot be opened.
    private fun words(headline: String, line: String) {
        page = null
        title.text = ""
        show(column(ui.title(headline), ui.text(line, Ui.Type.LEAD, R.color.muted)))
    }

    private fun show(content: View) {
        holder.removeAllViews()
        holder.addView(
            ScrollView(this).apply {
                isFillViewport = true
                isVerticalScrollBarEnabled = false
                // Focused as a whole by a keyboard's keys, the system would wash the entire screen in its highlight.
                defaultFocusHighlightEnabled = false
                addView(content)
                padForBars(top = false)
            },
        )
    }

    private fun column(vararg views: View): LinearLayout =
        ui.column(*views).apply {
            setPadding(ui.dp(24), ui.dp(12), ui.dp(24), ui.dp(24))
            clipChildren = false
            clipToPadding = false
        }

    private fun note(text: String, top: Int, ink: Int = R.color.muted): TextView =
        ui.spaced(ui.text(text, Ui.Type.META, ink).apply { breakStrategy = LineBreaker.BREAK_STRATEGY_BALANCED }, top = top) as TextView

    // "Kept 30 Dec 2026", and "Older key" when another of the same name was kept after it.
    private fun when_(each: KeptKeys.Kept): String {
        val day = getString(R.string.recovery_keys_kept_on, DateFormat.getDateInstance(DateFormat.MEDIUM, resources.configuration.locales[0]).format(Date(each.kept)))
        // Its words kept together where the line breaks: "Older key" on the next line, never "key" alone.
        return if (each.older) "$day · ${getString(R.string.recovery_keys_older).replace(' ', '\u00A0')}" else day
    }

    // --- The lock -----------------------------------------------------------------------------------------------------

    // A kept key on screen is asked for once each time it comes into sight, and shown at once on a phone with no lock;
    // turned away or hidden, its Show asks again.
    private fun askIfDue() {
        val shown = page ?: return
        // Not before onResume: Android's lock asked over a screen not yet in front would come up behind it, or not at all.
        if (shown.held == null || unlocked || asking || refusal != null || !resumed) return
        if (lock.has(this)) return ask(shown)
        unlocked = true
        shown.update()
    }

    private fun ask(shown: KeyPage) {
        asking = true
        lock.ask(this, shown.name) { given, why ->
            asking = false
            unlocked = given
            // A turn away is no failure: Show stands there to ask again.
            refusal = if (given) null else why ?: ""
            page?.update()
        }
    }

    private fun remove(key: RecoveryKey) {
        AlertDialog.Builder(this)
            .setTitle(R.string.recovery_keys_remove_title)
            .setMessage(R.string.recovery_keys_remove_loses)
            .setNegativeButton(R.string.ui_action_cancel, null)
            .setPositiveButton(R.string.recovery_keys_remove_confirm) { _, _ ->
                kept.remove(key.letters)
                val left = kept.count() ?: 0
                if (left == 0 || !fromList) return@setPositiveButton finish()
                picked = null
                fromList = false
                page = null
                render()
            }
            .show()
    }

    /**
     * One key: whose it is, its five groups, the one press it asks for and what stays true of it. The groups, the headline
     * and the press keep their places whatever happens to it: kept, shown, hidden, nothing moves.
     */
    private inner class KeyPage(val key: RecoveryKey, val held: KeptKeys.Kept?) {
        val name = key.pc?.let { getString(R.string.recovery_keys_key_of, it) } ?: getString(R.string.recovery_keys_key_of_a_pc)
        private val groups = KeyGroups(ui)
        private val press = FrameLayout(this@RecoveryKeyActivity).apply { minimumHeight = ui.dp(48) }
        private val said = note("", top = 4, ink = R.color.danger).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        private val removal = ui.button(getString(R.string.recovery_keys_remove), Ui.Tier.QUIET) { remove(key) }.apply {
            setTextColor(ui.color(R.color.danger))
            // Its words in line with the notes above it, its press reaching past them.
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                topMargin = ui.dp(16)
                marginStart = -paddingStart
            }
        }
        val view: View = layout()

        private fun layout(): View {
            val headline = ui.title(name)
            val since = held?.let { ui.text(when_(it), Ui.Type.META, R.color.muted).apply { setPadding(0, 0, 0, ui.dp(4)) } }
            val foot = ui.column(
                said,
                note(getString(R.string.recovery_keys_only_here), top = 12),
            )
            if (held != null && !lock.has(this@RecoveryKeyActivity)) foot.addView(note(getString(R.string.recovery_keys_no_lock), top = 8, ink = R.color.warning))
            if (held != null) foot.addView(removal)
            val config = resources.configuration
            // Sideways there is room beside the groups and none under them: the words to their left.
            if (config.orientation == Configuration.ORIENTATION_LANDSCAPE && config.screenWidthDp >= SIDE_BY_SIDE) {
                val left = ui.column(headline).apply {
                    since?.let(::addView)
                    addView(ui.spaced(press, top = 12))
                    addView(foot)
                    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = ui.dp(24) }
                }
                groups.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
                return ui.row(left, groups).apply {
                    gravity = Gravity.TOP
                    setPadding(ui.dp(24), ui.dp(4), ui.dp(24), ui.dp(24))
                    clipChildren = false
                    clipToPadding = false
                }
            }
            return column(headline).apply {
                since?.let(::addView)
                addView(ui.spaced(groups, top = 16))
                addView(ui.spaced(press, top = 16))
                addView(foot)
            }
        }

        /** The groups shown or hidden, and the press for now: Keep, Kept, Show or Hide. */
        fun update() {
            val open = held == null || unlocked
            groups.show(if (open) key.groups else null)
            // Read off while it is typed on the PC: the phone does not go dark and locked in the middle of it.
            if (open) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            said.text = refusal?.takeIf { it.isNotEmpty() && !open }
            said.visibility = if (said.text.isNullOrEmpty()) View.GONE else View.VISIBLE
            removal.visibility = if (open) View.VISIBLE else View.INVISIBLE
            press.removeAllViews()
            press.addView(
                when {
                    held == null && keeping == null -> ui.button(getString(R.string.recovery_keys_keep), Ui.Tier.ACCENT, wide = true) { keep(key) }
                    held == null -> done(if (keeping == KeptKeys.Keeping.KEPT) R.string.recovery_keys_kept else R.string.recovery_keys_already_kept)
                    open -> ui.button(getString(R.string.recovery_keys_hide), Ui.Tier.QUIET, wide = true) { hide() }
                    else -> ui.button(getString(R.string.recovery_keys_show), Ui.Tier.ACCENT, wide = true) { reveal() }
                },
                FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT),
            )
        }

        // Where the press stood: what keeping did, with a tick, as tall as the press so nothing under it moves.
        private fun done(words: Int): View =
            ui.text(getString(words), Ui.Type.WIDE_BUTTON, R.color.success).apply {
                gravity = Gravity.CENTER
                minHeight = ui.dp(48)
                setCompoundDrawablesRelative(ui.icon(R.drawable.ic_check, R.color.success).apply { setBounds(0, 0, ui.dp(16), ui.dp(16)) }, null, null, null)
                compoundDrawablePadding = ui.dp(8)
                accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            }.let { words ->
                // Its tick and words in the middle of the press's width, as the press's label stood.
                FrameLayout(this@RecoveryKeyActivity).apply {
                    addView(words, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
                    minimumHeight = ui.dp(48)
                }
            }

        private fun keep(key: RecoveryKey) {
            keeping = kept.keep(key)
            update()
        }

        private fun reveal() {
            refusal = null
            if (lock.has(this@RecoveryKeyActivity)) return ask(this)
            unlocked = true
            update()
        }

        private fun hide() {
            unlocked = false
            refusal = ""
            update()
        }
    }

    companion object {
        private const val SCAN = "scan"
        private const val PICKED = "picked"
        private const val FROM_LIST = "fromList"
        private const val GROUP_RADIUS = 18f
        private const val SIDE_BY_SIDE = 560

        // What scanned links held, by token, while their screen is up: in this process's memory only, never in an intent,
        // which Android keeps in its own records of the task and may write to disk with it.
        private val arrived = java.util.concurrent.ConcurrentHashMap<String, KeyLink.Read>()

        /** The keys kept here: one at once, several as a list. */
        fun intent(context: Context): Intent = Intent(context, RecoveryKeyActivity::class.java)

        /** What a scanned link held, on its own screen in the app's task. */
        fun scanned(context: Context, read: KeyLink.Read): Intent {
            val token = UUID.randomUUID().toString()
            arrived[token] = read
            return intent(context).putExtra(SCAN, token).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    }
}
