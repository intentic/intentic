package dev.intentic.app.board

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.net.Uri
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat
import dev.intentic.app.R
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.Placement
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.shell.PageShell
import dev.intentic.app.shell.PageShells
import dev.intentic.app.shell.SandboxPin
import dev.intentic.app.shell.countBadge
import dev.intentic.app.shell.sandboxLogo
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Ui

/**
 * The sandbox sheet: every sandbox the account can open as a grid of tiles, as the web's rail and a phone's home screen
 * draw them. A tile is the sandbox's logo over its name, what waits there for the reader in the logo's upper right, and
 * whether it is awake in its lower right (the web's `SandboxPresenceDot.vue`): green awake, green pulsing while its agents
 * work, grey while it starts, red while it does not answer, nothing while it sleeps. One that cannot be reached now is
 * faded: red where it should be up, and with no dot where it sleeps on a computer that is off, which only the page can
 * tell from one that a press wakes ([PageShells]). The open one stands on a raised plate. A setup left unfinished is faded with its name in the warning's ink and
 * opens Home, which finishes it. At the top, where a shell has them ([adds]): the way to Home itself, and Add, the web's
 * own Add sandbox dialog. Where each one runs is not here:
 * More says it for the open one. The shell keeps one and [prepare]s it while the app is idle; a showing with nothing
 * changed builds no tile.
 */
class SandboxSheet(
    private val activity: Activity,
    private val pick: (SandboxRow) -> Unit,
    private val place: (path: String, title: String) -> Unit,
    private val adds: Boolean = true,
) {
    private val sheet = Sheet(activity)
    private val ui = sheet.ui
    private var drawn: List<Tile>? = null
    private var canPin = false

    /** Built ahead, for the first press: its window, and its tiles as they stand. */
    fun prepare(snapshot: Snapshot) {
        fill(snapshot)
        sheet.prepare()
    }

    fun show(snapshot: Snapshot) {
        fill(snapshot)
        sheet.show()
    }

    fun dismiss() = sheet.dismiss()

    // What one tile shows: a showing whose tiles all read the same builds nothing.
    private data class Tile(val sandbox: SandboxRow, val open: Boolean, val waiting: Int, val presence: Presence, val working: Int)

    private fun fill(snapshot: Snapshot) {
        val offline = offline(activity)
        val page = PageShells.now
        val tiles = snapshot.sandboxes.map { sandbox ->
            val open = sandbox.id == snapshot.open
            val waits = snapshot.waiting.firstOrNull { it.sandbox == sandbox.id }
            val working = if (open) snapshot.board.orEmpty().count { it.working } else waits?.working?.toInt() ?: 0
            Tile(sandbox, open, if (open) 0 else waits?.needsYou?.toInt() ?: 0, presenceOf(sandbox, open, snapshot, working, offline, page), working)
        }
        val supported = SandboxPin.supported(activity)
        if (tiles == drawn && canPin == supported) return
        canPin = supported
        drawn = tiles
        sheet.clear()
        sheet.title(activity.getString(R.string.sandbox_sandbox_switcher_sandboxes), if (adds) ui.row(homeButton(), addButton()) else null)
        val grid = ui.column().apply { setPadding(ui.dp(GUTTER), ui.dp(4), ui.dp(GUTTER), 0) }
        for (line in tiles.chunked(COLUMNS)) {
            val row = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
            for (index in 0 until COLUMNS) {
                val cell = line.getOrNull(index)?.let(::tile) ?: View(activity)
                row.addView(cell, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            }
            grid.addView(row)
        }
        sheet.body.addView(grid)
    }

    // Out to the web's view of them all, from the head of the list it zooms out of (`MobileMenu.vue`).
    private fun homeButton(): View {
        val label = activity.getString(R.string.home_open)
        return ui.iconButton(R.drawable.glyph_th_large, label) {
            sheet.dismiss()
            place(HOME, label)
        }.apply {
            setImageDrawable(ui.icon(R.drawable.glyph_th_large, R.color.muted).apply { setBounds(0, 0, ui.dp(18), ui.dp(18)) })
            scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
            setPadding(ui.dp(15), ui.dp(15), ui.dp(15), ui.dp(15))
        }
    }

    // The mock's `boring sm` Add: the boring plate 28 tall inside a finger's 48, its plus before its word.
    private fun addButton(): TextView {
        val label = activity.getString(R.string.sandbox_words_add_sandbox)
        return ui.button(activity.getString(R.string.ui_action_add), Ui.Tier.BORING) {
            sheet.dismiss()
            place(ADD, label)
        }.apply {
            contentDescription = label
            setCompoundDrawablesRelative(ui.icon(R.drawable.glyph_plus, R.color.button_boring_content).apply { setBounds(0, 0, ui.dp(14), ui.dp(14)) }, null, null, null)
            compoundDrawablePadding = ui.dp(6)
            background = ui.press(ui.buttonFace(Ui.Tier.BORING), Ui.BUTTON_RADIUS, insetY = 10)
            setPadding(ui.dp(10), 0, ui.dp(10), 0)
        }
    }

    private fun tile(tile: Tile): View {
        val sandbox = tile.sandbox
        val faded = sandbox.unfinished || tile.presence == Presence.FAULT || tile.presence == Presence.AWAY
        val logo = sandboxLogo(ui, sandbox.name, sandbox.logo, LOGO).apply {
            alpha = if (faded) FADED else 1f
            layoutParams = FrameLayout.LayoutParams(ui.dp(LOGO), ui.dp(LOGO), Gravity.CENTER)
        }
        // The logo with its two corners: the count up and right, the dot down and right, each a little outside it.
        val face = FrameLayout(activity).apply {
            clipChildren = false
            addView(logo)
            if (tile.waiting > 0) {
                addView(
                    countBadge(ui, tile.waiting),
                    FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, ui.dp(18), Gravity.TOP or Gravity.END),
                )
            }
            if (tile.presence != Presence.NONE && tile.presence != Presence.AWAY) {
                addView(PresenceDot(ui, tile.presence), FrameLayout.LayoutParams(ui.dp(DOT), ui.dp(DOT), Gravity.BOTTOM or Gravity.END))
            }
            layoutParams = LinearLayout.LayoutParams(ui.dp(LOGO + 2 * CORNER), ui.dp(LOGO + 2 * CORNER)).apply { gravity = Gravity.CENTER_HORIZONTAL }
        }
        val ink = if (sandbox.unfinished) R.color.warning else if (tile.open) R.color.content else R.color.muted
        val name = ui.text(sandbox.name, if (tile.open) NAME.weighted(600) else NAME, ink).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            // One line, as a launcher writes an app's name: a long one shrinks a little before it is cut. Two lines broke
            // `shinobi-society` inside its last word.
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setAutoSizeTextTypeUniformWithConfiguration(10, 12, 1, android.util.TypedValue.COMPLEX_UNIT_SP)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(2) }
        }
        val cell = ui.column(face, name).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(ui.dp(4), ui.dp(8), ui.dp(4), ui.dp(10))
            background = if (tile.open) ui.press(ui.raisedFace(16f), 16f, insetX = 2, insetY = 2) else ui.press(null, 16f, insetX = 2, insetY = 2)
            isClickable = true
            isFocusable = true
            isSelected = tile.open
            contentDescription = listOfNotNull(
                sandbox.name,
                activity.getString(R.string.shared_shared).takeIf { sandbox.shared },
                if (sandbox.unfinished) activity.getString(R.string.shared_unfinished_setup) else note(tile),
                tile.waiting.takeIf { it > 0 }?.let { activity.resources.getQuantityString(R.plurals.agents_agents_view_waiting_in_sandbox, it, it.toString(), sandbox.name) },
            ).joinToString(", ")
            setOnClickListener {
                sheet.dismiss()
                when {
                    sandbox.unfinished -> place("$ADD&finish=${Uri.encode(sandbox.id)}", activity.getString(R.string.sandbox_words_finish_setting_up, sandbox.name))
                    !tile.open -> pick(sandbox)
                }
            }
            if (canPin && !sandbox.unfinished) {
                setOnLongClickListener {
                    sheet.dismiss()
                    SandboxPin.ask(activity, sandbox)
                    true
                }
                ViewCompat.replaceAccessibilityAction(this, AccessibilityActionCompat.ACTION_LONG_CLICK, activity.getString(R.string.shell_mobile_menu_pin_sandbox), null)
            }
        }
        return cell
    }

    // What the dot says, for TalkBack, which does not see it (the web's `presenceNote`).
    private fun note(tile: Tile): String? =
        when (tile.presence) {
            Presence.WORKING -> activity.resources.getQuantityString(R.plurals.sandbox_sandbox_switcher_agents_working, tile.working, tile.working.toString())
            Presence.AWAKE -> activity.getString(R.string.sandbox_sandbox_switcher_awake)
            Presence.STARTING -> activity.getString(R.string.sandbox_sandbox_switcher_starting)
            Presence.FAULT -> activity.getString(R.string.sandbox_sandbox_switcher_not_answering)
            Presence.AWAY -> activity.getString(R.string.sandbox_sandbox_switcher_asleep_computer_off)
            Presence.NONE -> activity.getString(R.string.sandbox_sandbox_switcher_asleep_short).takeIf { tile.sandbox.asleep }
        }

    /** Whether a sandbox is awake, as its tile's dot says it (the web's `sandboxPresence.ts`). */
    enum class Presence { WORKING, AWAKE, STARTING, FAULT, AWAY, NONE }

    /** The dot in a tile's lower right, ringed in the sheet's ground; pulsing while agents work, unless motion is off. */
    @SuppressLint("ViewConstructor")
    private class PresenceDot(ui: Ui, private val presence: Presence) : View(ui.context) {
        private val ink = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = ui.color(
                when (presence) {
                    Presence.WORKING, Presence.AWAKE -> R.color.success
                    Presence.STARTING -> R.color.subtle
                    else -> R.color.danger
                },
            )
        }
        private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ui.color(R.color.overlay) }
        private var pulse: ValueAnimator? = null

        init {
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }

        override fun onDraw(canvas: Canvas) {
            val r = minOf(width, height) / 2f
            canvas.drawCircle(width / 2f, height / 2f, r, ring)
            canvas.drawCircle(width / 2f, height / 2f, r * 0.72f, ink)
        }

        override fun onAttachedToWindow() {
            super.onAttachedToWindow()
            if (presence != Presence.WORKING || !ValueAnimator.areAnimatorsEnabled()) return
            pulse = ValueAnimator.ofFloat(1f, 0.35f).apply {
                duration = PULSE_MS
                repeatMode = ValueAnimator.REVERSE
                repeatCount = ValueAnimator.INFINITE
                addUpdateListener { ink.alpha = ((it.animatedValue as Float) * 255).toInt(); invalidate() }
                start()
            }
        }

        override fun onDetachedFromWindow() {
            pulse?.cancel()
            pulse = null
            super.onDetachedFromWindow()
        }
    }

    companion object {
        private const val COLUMNS = 4
        private const val LOGO = 48
        private const val CORNER = 4
        private const val DOT = 14
        private const val GUTTER = 10
        private const val FADED = 0.4f
        private const val PULSE_MS = 1000L
        private val NAME = Ui.Type(12.1f, 500, 1.3f)

        /**
         * A sandbox's presence. The open one says it by its link (and by its own board for its agents at work); the
         * others by the last read of what waits there, which leaves out one that sleeps or did not answer. A lost link is
         * no fault of the sandbox's while the phone is [offline]. Of the others only the [page] says which sleep on the
         * reader's own computers, so without its word one that did not answer is not called broken.
         */
        fun presenceOf(sandbox: SandboxRow, open: Boolean, snapshot: Snapshot, working: Int, offline: Boolean, page: PageShell?): Presence {
            if (sandbox.unfinished) return Presence.NONE
            when (sandbox.hostedState) {
                "down" -> return Presence.FAULT
                "starting" -> return Presence.STARTING
            }
            if (open) {
                return when (snapshot.links[sandbox.id]) {
                    LinkState.Live -> if (working > 0) Presence.WORKING else Presence.AWAKE
                    LinkState.Waking -> Presence.STARTING
                    is LinkState.Reconnecting -> if (sandbox.asleep || offline) Presence.NONE else Presence.FAULT
                    else -> Presence.NONE
                }
            }
            if (page != null && sandbox.id in page.away) return Presence.AWAY
            if (sandbox.asleep || page != null && sandbox.id in page.asleep) return Presence.NONE
            val read = snapshot.waiting.firstOrNull { it.sandbox == sandbox.id } ?: return Presence.NONE
            return when {
                read.asleep -> if (page != null && !offline) Presence.FAULT else Presence.NONE
                read.working == null -> Presence.NONE
                working > 0 -> Presence.WORKING
                else -> Presence.AWAKE
            }
        }

        /** Where it runs, in the placement's long words (`placement.ts`), for More's open sandbox. */
        fun placement(context: Context, sandbox: SandboxRow): String {
            val detail = sandbox.placementDetail
            return when (sandbox.placement) {
                Placement.Cloud -> if (detail != null) context.getString(R.string.sandbox_placement_cloud_detail_region, detail) else context.getString(R.string.sandbox_placement_cloud_detail)
                Placement.Own -> if (detail != null) context.getString(R.string.sandbox_placement_own_detail_host, detail) else context.getString(R.string.sandbox_placement_own_detail)
                Placement.Shared -> context.getString(R.string.sandbox_placement_shared_detail)
            }
        }

        private const val HOME = "/home"

        /** Home with its Add sandbox dialog open, or finishing the one named after it (the web's `finishOnHome.ts`). */
        private const val ADD = "/home?add=sandbox"

        private val TIERS = listOf("guest", "viewer", "collaborator", "writer", "maintainer", "owner")

        /** The web's `tierAtLeast`. */
        fun atLeast(tier: String?, floor: String): Boolean = tier != null && TIERS.indexOf(tier) >= TIERS.indexOf(floor)

        /** The web's `canDrive`: who may give an agent work, a guest with work of their own among them. */
        fun drives(tier: String?): Boolean = tier == "guest" || atLeast(tier, "collaborator")
    }
}
