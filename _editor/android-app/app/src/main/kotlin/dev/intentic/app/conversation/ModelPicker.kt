package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import dev.intentic.app.R
import dev.intentic.app.core.AccountStanding
import dev.intentic.app.core.AccountUsage
import dev.intentic.app.core.LoopChoice
import dev.intentic.app.core.ModelChoice
import dev.intentic.app.core.ModelProvider
import dev.intentic.app.core.PlanLimit
import dev.intentic.app.core.ProviderUsage
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Ui
import dev.intentic.app.usage.AllowanceLane
import dev.intentic.app.usage.AllowanceWords
import dev.intentic.app.usage.Allowances
import dev.intentic.app.usage.Level
import java.text.NumberFormat

/** What the picker asks of the composer it picks for. */
interface PickerHost {
    val picks: Picks

    /** Before the first message, which can leave the model to Auto. */
    val opening: Boolean

    /** The model the conversation's last turn ran on, and whether one is under way on it. */
    val running: String?
    val live: Boolean

    /** The provider and model the next message goes on. */
    fun current(): Pair<String, String?>

    /** The account it goes on: the one picked, else the one the conversation is on. Null where the sandbox places it. */
    fun paidBy(): String?

    /** Asks the sandbox which account it would place a message on; [then] with it, or null where there is none to choose. Nothing where it does not answer. */
    fun place(provider: String, model: String?, then: (account: String?) -> Unit)

    /** What was last picked in this sandbox, for a provider's own page. */
    fun kept(): KeptPick?

    /** Reads the list again; [then] with why it could not be read. */
    fun load(then: (failed: String?) -> Unit)

    /** [Picks] were changed by the reader's hand. */
    fun picked()

    /** What the conversation runs on, and the tier the next message runs at. */
    val runs: Runs
    fun tier(): String?

    /** The page a model is connected on. */
    fun connect()
}

/**
 * The model picker. The providers stand in a rail along its top, each with what its accounts have left, and one of them
 * is open under it: the newest release of each of its lines, a row apiece, the older ones behind a count; then, where
 * there is more than one way to pay for them, its accounts, each with its own limits. A model is listed once: Google's
 * thinking levels are the effort's, and a vendor's API key is one more account of its sign-in. Search looks through every
 * provider and release. On a new agent the rail begins with Auto.
 *
 * The account ticked is the one the next message runs on, as the web's picker ticks it (`PickerAccounts.vue`): the one
 * picked, else the conversation's own, else the one the sandbox would place it on, which says it was picked by itself.
 *
 * A press on the rail only turns to its page; a press on a row picks it and shuts the sheet.
 */
class ModelPicker(private val activity: ComponentActivity, private val ui: Ui, private val host: PickerHost) {
    private val words = AllowanceWords(activity)
    private val picks get() = host.picks
    private val onAuto get() = host.opening && picks.auto

    // The page open under the rail: a provider's id, or [AUTO].
    private var page: String? = null
    private var older = false
    private var searching = false
    private var read = Catalog.providers.isNotEmpty()
    private var failed: String? = null
    private var usage = AppState.snapshot.usage

    // What the next message goes on as last drawn: it moves where the sandbox moves the conversation, or another device picks.
    private var goes = going()
    private var placed: Placed? = null

    /** The account the sandbox said it would place a message [on] a provider and model on. */
    private data class Placed(val on: Pair<String, String?>, val account: String?)

    // Room under the tabs for the open one's drop, which the scrolling frame would cut.
    private val rail = ui.row().apply {
        setPadding(ui.dp(12), ui.dp(2), ui.dp(12), ui.dp(6))
        clipChildren = false
        clipToPadding = false
    }
    private val railed = HorizontalScrollView(activity).apply {
        isHorizontalScrollBarEnabled = false
        clipToPadding = false
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        addView(rail)
    }
    private val glass = ui.iconButton(R.drawable.ic_chats_search, words(R.string.chat_model_picker_search_all_providers)) { search(!searching) }.apply {
        setImageDrawable(ui.icon(R.drawable.ic_chats_search, R.color.muted))
    }
    private lateinit var sheet: PickSheet

    fun show() {
        sheet = PickSheet(activity, ui, words(R.string.shared_model)).beside(glass).head(railed).searchable(words(R.string.chat_model_picker_search_models))
        sheet.search(false)
        sheet.fill(::draw)
        val watching = AppState.watch { next ->
            if (next.usage != usage || going() != goes) {
                usage = next.usage
                goes = going()
                sheet.refill()
                place()
            }
        }
        sheet.gone(watching::close)
        sheet.show()
        place()
        host.load { why ->
            failed = why
            read = true
            sheet.refill()
            // The list may have said which model the message goes on.
            if (going() != goes) {
                goes = going()
                place()
            }
        }
        reveal(glide = false)
    }

    private fun going() = host.current() to host.paidBy()

    // Asked again as what the accounts have left moves, as the web asks (`daemonPlacement.ts`): it counts what already
    // runs on each account, and the model's own limit, which nothing here knows.
    private fun place() {
        val on = host.current()
        if (onAuto || host.paidBy() != null) return
        host.place(on.first, on.second) { account ->
            val said = Placed(on, account)
            if (said != placed) {
                placed = said
                sheet.refill()
            }
        }
    }

    // The open page's tab in sight whole, with a little of the next one to say there is more.
    private fun reveal(glide: Boolean) = railed.post {
        val tab = rail.children().firstOrNull { it.isSelected } ?: return@post
        val peek = ui.dp(PEEK)
        val at = when {
            tab.left - peek < railed.scrollX -> tab.left - peek
            tab.right + peek > railed.scrollX + railed.width -> tab.right + peek - railed.width
            else -> return@post
        }.coerceAtLeast(0)
        if (glide) railed.smoothScrollTo(at, 0) else railed.scrollTo(at, 0)
    }

    private fun search(on: Boolean) {
        searching = on
        glass.setImageDrawable(ui.icon(if (on) R.drawable.ic_clear else R.drawable.ic_chats_search, R.color.muted))
        glass.contentDescription = words(if (on) R.string.ui_action_close else R.string.chat_model_picker_search_all_providers)
        sheet.steady(!on)
        sheet.search(on)
        sheet.refill()
    }

    private fun draw(sheet: PickSheet) {
        val pages = Catalog.pages()
        glass.visibility = if (searching || Catalog.providers.sumOf { it.models.size } > SEARCHED) View.VISIBLE else View.GONE
        val open = page ?: AUTO.takeIf { onAuto } ?: Catalog.page(host.current().first)?.id ?: pages.firstOrNull()?.id
        drawRail(pages, open)
        when {
            Catalog.unconnected || read && failed == null && pages.isEmpty() -> sheet.row(words(R.string.chat_model_picker_nothing_connected), icon = R.drawable.glyph_key) {
                sheet.dismiss()
                host.connect()
            }
            pages.isEmpty() -> sheet.note(words(if (failed != null) R.string.chat_model_picker_couldnt_load_models else R.string.chat_model_picker_loading_models), danger = failed != null)
            searching && sheet.query.isNotEmpty() -> drawFound(pages, sheet.query)
            open == AUTO -> drawAuto()
            else -> pages.firstOrNull { it.id == open }?.let(::drawPage)
        }
    }

    // ---- The rail.

    private fun drawRail(pages: List<ModelProvider>, open: String?) {
        val auto = host.opening && pages.isNotEmpty()
        val shown = !searching && pages.size + (if (auto) 1 else 0) > 1
        railed.visibility = if (shown) View.VISIBLE else View.GONE
        if (!shown) return
        rail.removeAllViews()
        if (auto) rail.addView(tab(AUTO, R.drawable.glyph_sparkles, words(R.string.chat_words_auto_label), null, open == AUTO))
        for (provider in pages) {
            val account = payingOf(provider)
            val standing = account?.let(words::standing)
            val left = account?.takeIf { standing == null }?.let(Allowances::tightest)
            val figure = when {
                standing != null -> standing to if (Allowances.serves(account) || account.until != null) R.color.muted else R.color.danger
                left != null -> words.left(left) to if (Allowances.level(left) == Level.EMPTY) R.color.danger else R.color.muted
                else -> null
            }
            rail.addView(tab(provider.id, markOf(provider), provider.label, figure, open == provider.id))
        }
    }

    // A provider on the rail: its mark, its name over what is left. The open one is raised, as a picked thing is.
    private fun tab(id: String, mark: Int, name: String, figure: Pair<String, Int>?, open: Boolean): View {
        val texts = ui.column(line(name, if (open) Ui.Type.ITEM.weighted(600) else Ui.Type.ITEM, R.color.content))
        figure?.let { (said, ink) -> texts.addView(line(said, Ui.Type.META, ink).apply { fontFeatureSettings = "tnum" }) }
        texts.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        val glyph = ImageView(activity).apply {
            setImageDrawable(ui.icon(mark, if (open) R.color.link else R.color.muted))
            layoutParams = LinearLayout.LayoutParams(ui.dp(18), ui.dp(18)).apply { marginEnd = ui.dp(8) }
        }
        return ui.row(glyph, texts).apply {
            minimumHeight = ui.dp(TAB)
            gravity = Gravity.CENTER_VERTICAL
            setPadding(ui.dp(12), ui.dp(4), ui.dp(14), ui.dp(4))
            background = if (open) ui.press(ui.raisedFace(), 14f) else ui.press(null, 14f)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.MATCH_PARENT)
            isClickable = true
            isFocusable = true
            isSelected = open
            contentDescription = listOfNotNull(name, figure?.first).joinToString(", ")
            for (piece in listOf(glyph, texts)) piece.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            ViewCompat.setAccessibilityDelegate(this, TabRole)
            setOnClickListener {
                if (page == id || open) return@setOnClickListener
                page = id
                older = false
                sheet.steady()
                sheet.refill()
                sheet.scrollTo()
                reveal(glide = true)
            }
        }
    }

    private fun line(said: String, type: Ui.Type, ink: Int) = ui.text(said, type, ink).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        maxWidth = ui.dp(WIDEST)
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
    }

    private object TabRole : androidx.core.view.AccessibilityDelegateCompat() {
        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
            super.onInitializeAccessibilityNodeInfo(host, info)
            info.className = "android.app.ActionBar\$Tab"
            info.isSelected = host.isSelected
        }
    }

    // ---- A page.

    private fun drawAuto() {
        sheet.row(words(R.string.chat_words_auto_label), words(R.string.chat_chat_model_picker_auto_description), R.drawable.ic_sparkles, checked = onAuto) {
            picks.auto = true
            picks.account = null
            picks.effort = null
            done()
        }
        connectMore()
    }

    private fun drawPage(offer: ModelProvider) {
        keeps()
        // A provider with no catalog (an ACP agent) is one choice of its own: its own default model.
        if (offer.models.isEmpty()) {
            sheet.row(offer.label, checked = !onAuto && host.current().first == offer.id) { pick(offer, null) }
        } else {
            val folded = offer.models.filter { it.older && !ticked(offer, it) }
            // The one picked stays in sight under its line's newest, however old it is.
            lines(offer).filter { older || it !in folded }.forEach { model(offer, it) }
            if (folded.isNotEmpty() && !older) {
                sheet.row(words(R.string.chat_model_picker_show_older, folded.size), icon = R.drawable.ic_chevron_down, dim = true) {
                    older = true
                    sheet.refill()
                }
            }
        }
        drawPayers(offer)
        if (!onAuto && Catalog.page(host.current().first)?.id == offer.id) drawKnobs()
        connectMore()
    }

    // How the model picked is run, on the page it stands on (the web's `PickerRunSettings.vue`): each only where it is a
    // choice, and none of them picks the model, so the sheet stays.
    private fun drawKnobs() {
        val loops = Catalog.provider(host.current().first)?.loops.orEmpty()
        val loop = picks.loopOn(host.runs)
        val thinks = picks.thinks(host.runs, host.tier())
        val hurries = picks.hurries(host.runs)
        val chosen = loop?.takeIf { loops.size > 1 }
        if (chosen == null && thinks == null && hurries == null) return
        sheet.divider()
        thinks?.let { on ->
            sheet.toggle(words(R.string.chat_picker_run_settings_extended_thinking), on) {
                picks.think(it, host.tier())
                host.picked()
            }
        }
        hurries?.let { on ->
            sheet.toggle(words(R.string.chat_picker_run_settings_fast_speed), on) {
                picks.fast = it
                host.picked()
            }
        }
        chosen?.let { now ->
            sheet.value(words(R.string.shared_harness), now.label) { pickLoop(loops, now) }
        }
    }

    private fun pickLoop(loops: List<LoopChoice>, now: LoopChoice) {
        PickSheet(activity, ui, words(R.string.shared_harness)).fill { choices ->
            loops.forEach { one ->
                choices.row(one.label, checked = one == now) {
                    picks.loop = one.id
                    host.picked()
                    choices.dismiss()
                    sheet.refill()
                }
            }
        }.show()
    }

    // Each line's older releases under its newest, the lines in the order their newest are in, the ones that run now first.
    private fun lines(offer: ModelProvider): List<ModelChoice> {
        val order = Allowances.readyFirst(accountsOf(offer), offer.models.filterNot { it.older }).map { it.family }.distinct()
        return offer.models.sortedBy { choice -> order.indexOf(choice.family).let { if (it < 0) order.size else it } }
    }

    private fun model(offer: ModelProvider, choice: ModelChoice, named: String? = choice.description) {
        val checked = ticked(offer, choice)
        val back = Allowances.back(accountsOf(offer), choice)
        val spent = back?.let { words.back(it) ?: words(R.string.chat_picker_accounts_allowance_used_up) }
        // Nearly every model reasons, so only the odd one out is said.
        val fast = words(R.string.chat_catalog_fast).takeIf { choice.fast }
        // Its family's own limit, where less is left of it than the rail says of the account.
        val own = if (spent == null) payingOf(offer)?.let { Allowances.own(it, choice) } else null
        val left = own?.let(words::left)
        val figure = own?.let {
            ui.text(words.left(it), Ui.Type.META, if (Allowances.level(it) == Level.EMPTY) R.color.danger else R.color.muted).apply {
                maxLines = 1
                fontFeatureSettings = "tnum"
                setPadding(ui.dp(12), 0, 0, 0)
            }
        }
        // One with nothing left stays a press: the figures lag, and the provider decides.
        sheet.row(Catalog.short(choice.label), spent?.replaceFirstChar { it.titlecase() } ?: named, value = fast, checked = checked, dim = spent != null, end = figure, said = left) { pick(offer, choice) }
    }

    private fun ticked(offer: ModelProvider, choice: ModelChoice): Boolean {
        if (onAuto) return false
        val (provider, model) = host.current()
        if (Catalog.page(provider)?.id != offer.id) return false
        if (provider == offer.id) return model == choice.id
        val named = Catalog.provider(provider)?.models?.firstOrNull { it.id == model } ?: return model == choice.id
        return Catalog.twin(offer, named)?.id == choice.id
    }

    // ---- What pays for it.

    private fun drawPayers(offer: ModelProvider) {
        val keys = Catalog.keys(offer)
        val usage = usageOf(offer)
        val accounts = offer.accounts.map { Payer(it.id, it.label, usage?.accounts?.firstOrNull { read -> read.id == it.id }, it.used, it.resetsAt, it.needsSignIn) }
            .ifEmpty { usage?.accounts.orEmpty().map { Payer(it.id, it.label ?: it.id, it) } }
        // With one way to pay there is nothing to choose.
        if (accounts.size + keys.size < 2) return
        val here = !onAuto && Catalog.page(host.current().first)?.id == offer.id
        val paying = host.current().first
        val on = serving(offer)
        sheet.section(words(R.string.chat_chat_capacity_rail_accounts))
        val width = AllowanceLane.widthOf(ui, words, accounts.flatMap { it.usage?.let(Allowances::lanes).orEmpty() })
        accounts.forEach { account ->
            val press = when {
                !Serving.balanced(offer) -> { -> pay(offer, account.id.takeIf { accounts.size > 1 }) }
                // From elsewhere, any of them is the way to the provider, on none of them by name.
                !here || paying != offer.id -> { -> pay(offer, null) }
                else -> null
            }
            payer(account, on?.takeIf { it.account == account.id }, width, press)
        }
        keys.forEach { key ->
            sheet.row(words(R.string.chat_picker_accounts_api_key), words(R.string.chat_picker_accounts_billed_per_token, key.label), checked = here && paying == key.id) { pay(key, null) }
        }
    }

    /** An account as its row draws it: with its limits where the sandbox has said them, else the one figure read with it. */
    private class Payer(val id: String, val label: String, val usage: AccountUsage?, val used: Double? = null, val resetsAt: Double? = null, val signedOut: Boolean = false)

    // The account the next message runs on, where it goes to [offer].
    private fun serving(offer: ModelProvider): Serving? {
        val on = host.current()
        if (onAuto || on.first != offer.id) return null
        return Serving.of(offer, host.paidBy(), placed?.takeIf { it.on == on }?.account, usageOf(offer))
    }

    private fun payer(account: Payer, on: Serving?, width: Int, onClick: (() -> Unit)?) {
        val usage = account.usage
        val standing = usage?.let(words::standing)
        val lanes = usage?.takeIf { standing == null || it.state == AccountStanding.Spent }?.let(Allowances::lanes).orEmpty()
        val state = when {
            standing != null -> standing.replaceFirstChar { it.titlecase() }
            account.signedOut -> words(R.string.agents_agent_status_signed_out)
            usage == null -> kept(account)
            else -> null
        }
        // A tick nobody made says who made it.
        val note = listOfNotNull(words(R.string.chat_picker_accounts_auto_picked).takeIf { on?.placed == true }, state).joinToString(" · ").ifEmpty { null }
        val checked = on != null
        // One signed out cannot run anything until it is back: its press goes where it is signed in again.
        if (account.signedOut || usage?.state == AccountStanding.SignIn || usage?.state == AccountStanding.Verify) {
            val again = words(R.string.ui_action_reconnect)
            sheet.row(account.label, note, checked = checked, end = ui.text(again, Ui.Type.LABEL, R.color.link), said = again) {
                sheet.dismiss()
                host.connect()
            }
            return
        }
        sheet.row(account.label, note, checked = checked, end = lanes.takeIf { it.isNotEmpty() }?.let { gauge(it, width) }, said = lanes.joinToString(", ") { "${words.long(it)} ${words.left(it)}" }.ifEmpty { null }, onClick = onClick)
    }

    // One full of figures is not read out for a second time in words: its bars are at the row's end.
    private fun kept(account: Payer): String? {
        val used = account.used ?: return null
        if (used < 1.0) return words(R.string.chat_usage_status_percent_left, NumberFormat.getPercentInstance().format(1.0 - used))
        return account.resetsAt?.let { words(R.string.chat_picker_accounts_allowance_used_up_reopens, words.moment(it.toLong())) } ?: words(R.string.chat_picker_accounts_allowance_used_up)
    }

    // An account's limits at its row's end, as the board's strip draws them.
    private fun gauge(lanes: List<PlanLimit>, width: Int): View =
        ui.column().apply {
            layoutParams = LinearLayout.LayoutParams(width, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(12) }
            lanes.forEachIndexed { at, limit ->
                addView(AllowanceLane(ui, words, ground = false).apply {
                    show(limit)
                    layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { if (at > 0) topMargin = ui.dp(6) }
                })
            }
        }

    // ---- Search.

    private fun drawFound(pages: List<ModelProvider>, query: String) {
        var found = false
        val auto = words(R.string.chat_words_auto_label)
        if (host.opening && auto.lowercase().contains(query)) {
            found = true
            sheet.row(auto, icon = R.drawable.ic_sparkles, checked = onAuto) {
                picks.auto = true
                picks.account = null
                picks.effort = null
                done()
            }
        }
        for (offer in pages) {
            val named = offer.label.lowercase().contains(query)
            val shown = offer.models.filter { named || it.label.lowercase().contains(query) || it.id.lowercase().contains(query) }
            if (shown.isEmpty() && !(named && offer.models.isEmpty())) continue
            found = true
            sheet.section(offer.label)
            if (offer.models.isEmpty()) sheet.row(offer.label, checked = !onAuto && host.current().first == offer.id) { pick(offer, null) }
            Allowances.readyFirst(accountsOf(offer), shown).forEach { model(offer, it) }
        }
        val on = Catalog.provider(host.current().first)
        val typed = on?.let { Catalog.typed(it, sheet.typed) }
        if (typed != null) sheet.row(typed.label, words(R.string.chat_model_picker_state_use_custom_model_id)) { pick(on, typed) }
        else if (!found) sheet.note(words(R.string.chat_model_picker_no_models_match))
    }

    // ---- Picking.

    // The account stays the payer where it has the model too: another model is not another way to pay.
    private fun pick(offer: ModelProvider, choice: ModelChoice?) {
        val payer = host.current().first.takeIf { !onAuto && it != offer.id && Catalog.page(it)?.id == offer.id }?.let(Catalog::provider)
        val same = payer?.let { key -> choice?.let { Catalog.twin(key, it) } }
        if (payer != null && same != null) picks.goOn(payer, same) else picks.goOn(offer, choice)
        done()
    }

    // An account of the page being read: the model stays where that page's is the one picked, else it is that provider's own.
    private fun pay(offer: ModelProvider, account: String?) {
        val (provider, model) = host.current()
        val now = Catalog.provider(provider)?.models?.firstOrNull { it.id == model }?.takeIf { !onAuto && Catalog.page(provider)?.id == Catalog.page(offer.id)?.id }
        picks.goOn(offer, now?.let { Catalog.twin(offer, it) } ?: StartingModel.model(offer, host.kept()))
        picks.account = account
        done()
    }


    private fun done() {
        host.picked()
        sheet.dismiss()
    }

    // ---- The rest.

    // Said over the choices while a turn runs: what is picked reaches the next message, not the one being worked on.
    private fun keeps() {
        if (!host.live) return
        val label = Catalog.model(null, host.running)?.label
        sheet.note(if (label == null) words(R.string.chat_chat_model_picker_turn_keeps_its_model) else words(R.string.chat_chat_model_picker_turn_keeps_model, label))
    }

    private fun connectMore() {
        sheet.divider()
        sheet.row(words(R.string.chat_model_picker_connect_more), icon = R.drawable.glyph_plus) {
            sheet.dismiss()
            host.connect()
        }
    }

    private fun usageOf(offer: ModelProvider): ProviderUsage? = usage.firstOrNull { it.id == offer.id }

    // The accounts the next message could run on: the one picked, else any.
    private fun accountsOf(offer: ModelProvider): List<AccountUsage> {
        val all = usageOf(offer)?.accounts.orEmpty()
        val picked = picks.account.takeIf { !onAuto && host.current().first == offer.id }
        return all.filter { it.id == picked }.ifEmpty { all }
    }

    // The one of them it would run on now: a message to [offer] would, where the next one goes elsewhere.
    private fun payingOf(offer: ModelProvider): AccountUsage? {
        val usage = usageOf(offer) ?: return null
        val on = serving(offer)?.account
        return usage.accounts.firstOrNull { it.id == on } ?: Allowances.serving(usage)
    }

    private fun words(id: Int, vararg args: Any): String = activity.getString(id, *args)

    private fun LinearLayout.children(): List<View> = (0 until childCount).map(::getChildAt)

    companion object {
        private const val AUTO = "auto"
        /** The most models read through without a search. */
        private const val SEARCHED = 8
        private const val TAB = 52
        /** A provider's name past this is cut: the next one's stays in reach. */
        private const val WIDEST = 160
        /** How much of the tab beside the open one is left showing. */
        private const val PEEK = 28

        @SuppressLint("ResourceType")
        fun markOf(provider: ModelProvider): Int = ProviderMarks.drawable(provider.mark ?: provider.id).takeIf { it != 0 } ?: R.drawable.glyph_sparkles
    }
}
