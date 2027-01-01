package dev.intentic.app.usage

import android.app.Activity
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.core.view.ViewCompat
import dev.intentic.app.R
import dev.intentic.app.board.ageOf
import dev.intentic.app.board.AgeText
import dev.intentic.app.conversation.PickSheet
import dev.intentic.app.conversation.ProviderMarks
import dev.intentic.app.core.AccountStanding
import dev.intentic.app.core.AccountUsage
import dev.intentic.app.core.PlanLimit
import dev.intentic.app.core.ProviderUsage
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Ui
import dev.intentic.app.web.WebActivity
import java.text.NumberFormat

/**
 * Every account's limits, behind a press on the board's strip ([UsageStrip]): a provider at a time, each account with a
 * line for each limit, the bars in one column so two accounts are compared at a glance, and when each limit starts again.
 * An account that has to be signed in to again says so with the way to do it. It follows the core while it is up.
 */
class UsageSheet(private val activity: Activity, private val ui: Ui) {
    private val words = AllowanceWords(activity)
    private val ages = AgeText(activity)
    private var shown: List<ProviderUsage> = emptyList()
    private val sections = HashMap<String, View>()
    // The figures' one column: room for the longest of them.
    private val figures = ui.widthOf(NumberFormat.getPercentInstance().format(1), NAME)

    /** Opened at [provider], the one pressed. */
    fun show(provider: String? = null) {
        shown = AppState.snapshot.usage
        val sheet = PickSheet(activity, ui, activity.getString(R.string.chat_chat_capacity_rail_allowance_left)).fill(::draw)
        val watching = AppState.watch { next ->
            if (next.usage != shown) {
                shown = next.usage
                sheet.refill()
            }
        }
        sheet.gone(watching::close)
        sheet.show()
        if (shown.firstOrNull()?.id != provider) sections[provider]?.let(sheet::scrollTo)
    }

    private fun draw(sheet: PickSheet) {
        sections.clear()
        val (measured, silent) = shown.partition { provider -> provider.accounts.any { it.limits.isNotEmpty() || !Allowances.serves(it) } }
        measured.forEachIndexed { at, provider -> provider(sheet, provider, first = at == 0) }
        // Those whose plans say nothing of themselves share a line: there is nothing to read in one apiece.
        if (silent.isNotEmpty()) {
            sheet.note("${silent.joinToString(", ") { it.label }}: ${activity.getString(R.string.chat_chat_capacity_no_published_limits)}")
        }
    }

    private fun provider(sheet: PickSheet, provider: ProviderUsage, first: Boolean) {
        val alone = provider.accounts.singleOrNull()
        val mark = ImageView(activity).apply {
            setImageDrawable(ui.icon(ProviderMarks.drawable(provider.id).takeIf { it != 0 } ?: R.drawable.glyph_sparkles, R.color.content))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(ui.dp(18), ui.dp(18)).apply { marginEnd = ui.dp(10) }
        }
        val name = ui.text(provider.label, Ui.Type.HEADER).apply {
            maxLines = 1
            ViewCompat.setAccessibilityHeading(this, true)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        }
        val heading = ui.row(mark, name).apply { setPadding(ui.dp(20), ui.dp(if (first) 8 else 24), ui.dp(20), ui.dp(4)) }
        alone?.label?.takeIf { it.isNotBlank() && it != provider.label }?.let { heading.addView(aside(it)) }
        sheet.custom(heading)
        sections[provider.id] = heading
        provider.accounts.forEach { account ->
            // A single account is the provider's: its name stands beside it, not over its limits.
            val name = if (alone == null) accountName(provider, account) else null
            val standing = standing(account)
            when {
                standing != null -> sheet.custom(blocked(account, name, standing))
                name != null -> sheet.custom(name.apply { setPadding(ui.dp(20), ui.dp(14), ui.dp(20), ui.dp(2)) })
            }
            account.limits.forEach { sheet.custom(line(it)) }
            if (account.limits.isEmpty() && Allowances.serves(account)) sheet.custom(quiet(activity.getString(R.string.chat_chat_capacity_no_reading_yet)))
            stale(account)?.let { sheet.custom(quiet(it)) }
        }
    }

    // "work@acme.example", and beside it whether an agent naming no account would run on it.
    private fun accountName(provider: ProviderUsage, account: AccountUsage): View {
        val said = account.label ?: account.id
        val name = ui.text(said, NAME).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.MIDDLE
        }
        if (account.id != provider.next) return ui.column(name)
        val picked = activity.getString(R.string.chat_picker_accounts_auto_picked)
        // Under the name where the line has no room for both.
        val room = activity.resources.displayMetrics.widthPixels - ui.dp(2 * 20 + 12)
        if (ui.widthOf(said, NAME) + ui.widthOf(picked, Ui.Type.META) > room) return ui.column(name, ui.text(picked, Ui.Type.META, R.color.muted))
        return ui.row(name, aside(picked))
    }

    // What sits at a heading's end, muted, giving way to it.
    private fun aside(said: String): View =
        ui.text(said, Ui.Type.META, R.color.muted).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.MIDDLE
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(12) }
        }

    // What keeps an account from taking a turn, where its limits do not already say it.
    private fun standing(account: AccountUsage): String? {
        if (account.state == AccountStanding.Spent && account.limits.any(PlanLimit::spent)) return null
        return words.standing(account)?.let { said -> listOfNotNull(said.replaceFirstChar { it.titlecase() }, account.reason).joinToString(": ") }
    }

    // An account that cannot serve: its [name], where the provider has others, over what is wrong, with the way out where there is one.
    private fun blocked(account: AccountUsage, name: View?, standing: String): View {
        val lifts = account.state == AccountStanding.Spent || account.state == AccountStanding.Waiting
        val texts = ui.column().apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            name?.let(::addView)
            addView(
                ui.text(standing, Ui.Type.META, if (lifts) R.color.muted else R.color.danger).apply {
                    maxLines = 3
                    ellipsize = TextUtils.TruncateAt.END
                },
            )
        }
        return ui.row(texts).apply {
            minimumHeight = ui.dp(48)
            setPadding(ui.dp(20), ui.dp(if (name == null) 0 else 10), ui.dp(12), 0)
            // The sign-in is the web's page: its provider's own window, with the account named.
            if (account.state == AccountStanding.SignIn || account.state == AccountStanding.Verify) {
                addView(ui.button(activity.getString(R.string.ui_action_reconnect), Ui.Tier.ACCENT) {
                    WebActivity.open(activity, WebActivity.onSandbox("/sandbox/models", AppState.snapshot.open), activity.getString(R.string.shared_models))
                }.apply { layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(12) } })
            }
        }
    }

    // One limit: its name over when it starts again, its bar in every row's one column, and what is left of it.
    private fun line(limit: PlanLimit): View {
        val name = ui.text(words.long(limit), Ui.Type.ITEM.weighted(400)).apply {
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }
        val texts = ui.column(name).apply { layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f) }
        // At this pace it is gone before it starts again: that is the thing to know of it.
        val soon = words.runsOut(limit)
        val again = words.resets(limit)
        (soon ?: again)?.let { said ->
            texts.addView(ui.text(said.replaceFirstChar { it.titlecase() }, Ui.Type.META, if (soon != null) R.color.warning else R.color.muted))
        }
        val bar = AllowanceBar(ui).apply {
            layoutParams = LinearLayout.LayoutParams(ui.dp(BAR), ui.dp(BAR_THICK)).apply { marginStart = ui.dp(12) }
            show(limit)
        }
        val figure = ui.text(words.percent(limit), NAME, if (Allowances.level(limit) == Level.EMPTY) R.color.danger else R.color.content).apply {
            maxLines = 1
            fontFeatureSettings = "tnum"
            gravity = Gravity.END
            layoutParams = LinearLayout.LayoutParams(figures, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
        }
        return ui.row(texts, bar, figure).apply {
            setPadding(ui.dp(20), ui.dp(5), ui.dp(20), ui.dp(5))
            contentDescription = listOfNotNull(words.long(limit), words.left(limit), soon, again).joinToString(", ")
            isFocusable = true
            for (at in 0 until childCount) getChildAt(at).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
    }

    // A reading some time old says so: another device may have spent more since.
    private fun stale(account: AccountUsage): String? {
        val read = account.measuredAt?.toLong()?.takeIf { account.limits.isNotEmpty() } ?: return null
        val now = System.currentTimeMillis()
        if (now - read < STALE_MS) return null
        return activity.getString(R.string.chat_chat_capacity_rail_last_read_age, ages.of(ageOf(read.toDouble(), now))).replaceFirstChar { it.titlecase() }
    }

    private fun quiet(said: String): View =
        ui.text(said, Ui.Type.META, R.color.subtle).apply { setPadding(ui.dp(20), ui.dp(2), ui.dp(20), ui.dp(4)) }

    private companion object {
        const val BAR = 96
        const val BAR_THICK = 6
        val NAME = Ui.Type.ITEM.weighted(600)
        const val STALE_MS = 30 * 60_000L
    }
}
