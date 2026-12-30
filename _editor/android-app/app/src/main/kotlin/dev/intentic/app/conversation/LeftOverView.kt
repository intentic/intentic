package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.graphics.Paint
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import dev.intentic.app.R
import dev.intentic.app.core.LeftAnswer
import dev.intentic.app.core.LeftItem
import dev.intentic.app.core.LeftKind
import dev.intentic.app.core.LeftOver
import dev.intentic.app.core.LeftPick
import dev.intentic.app.ui.Ui

/**
 * The answers begun to what replies left, by run and item: a card built again, or a chat come back to, has them still. In
 * memory only, as a secret among them has to be.
 */
object LeftDrafts {
    data class Draft(val pick: LeftPick? = null, val own: OwnAnswer = OwnAnswer()) {
        val answered: Boolean get() = pick != null || own.given

        fun answer(item: LeftItem): LeftAnswer =
            LeftAnswer(item.id, pick, own.words.trim(), own.secret?.takeIf { own.given && pick != LeftPick.Skip })
    }

    private val held = HashMap<String, Draft>()

    operator fun get(run: String, item: LeftItem): Draft = held["$run/${item.id}"] ?: Draft()

    operator fun set(run: String, item: LeftItem, draft: Draft) {
        if (draft == Draft()) held.remove("$run/${item.id}") else held["$run/${item.id}"] = draft
    }

    fun forget(run: String) {
        held.keys.removeAll { it.startsWith("$run/") }
    }
}

/** What answering reaches. */
interface LeftCallbacks {
    /** Sends [answers]; [done] gets the core's message when it refused them, null once it took them. */
    fun answer(answers: List<LeftAnswer>, done: (failed: String?) -> Unit)

    /** Puts the caret in the composer, for an answer in the reader's own words where none can be a secret. */
    fun writeAnswer()
}

/**
 * What the last reply left for the reader, answered where it is read (the web's `ChatLeftOpen`): the questions it only wrote into
 * its closing and the steps only they can take, then the work it offers to do besides. One thing is its words over its presses, each
 * of which answers at once. Several are a list in which a press only chooses, and go as one message; the offers of a reply that also
 * asks wait folded under what it asks, since nobody has to answer them. [secrets]: an answer may be the value of a secret.
 */
@SuppressLint("ViewConstructor")
class LeftOverView(private val ui: Ui, private val over: LeftOver, private val secrets: Boolean, private val callbacks: LeftCallbacks) : LinearLayout(ui.context) {
    private val asked = over.items.filter { it.kind != LeftKind.Offer }
    private val offered = over.items.filter { it.kind == LeftKind.Offer }
    private val presses = ArrayList<View>()
    private val fields = HashMap<String, AnswerField>()
    private val status = ui.text("", Ui.Type.META, R.color.danger).apply {
        maxWidth = ui.dp(280)
        visibility = View.GONE
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }

    /** What sends the answers, for a holder that keeps it in reach under what scrolls. */
    val foot: LinearLayout = ui.column().apply {
        clipChildren = false
        clipToPadding = false
    }
    private var answers: AnswerFoot? = null
    private var refresh: () -> Unit = {}

    init {
        orientation = VERTICAL
        clipChildren = false
        clipToPadding = false
        foot.addView(ui.spaced(status, top = 4))
        val only = over.items.singleOrNull()
        if (only != null) one(only) else several()
    }

    // --- One thing ------------------------------------------------------------------------------------------------------

    // Its words over what one press answers, the likeliest last; the composer right under it takes anything longer. Its own
    // field comes up in the card where an answer may be a secret, which nothing sent from the composer is.
    private fun one(item: LeftItem) {
        addView(words(item))
        val field = field(item)
        addView(ui.spaced(field, top = 8, bottom = 4))
        val skip = press(word(LeftPick.Skip), Ui.Tier.QUIET) { send(listOf(LeftAnswer(item.id, LeftPick.Skip, ""))) }
        val picks = PICKS.getValue(item.kind).reversed().filter { it != LeftPick.Skip }.map { pick ->
            val bright = item.kind != LeftKind.Offer && item.kind != LeftKind.Open && pick == PICKS.getValue(item.kind).first()
            press(if (pick == LeftPick.Done && !item.ends) context.getString(R.string.chat_chat_left_open_done_go_on) else word(pick), if (bright) Ui.Tier.ACCENT else Ui.Tier.BORING) { send(listOf(LeftDrafts[over.run, item].copy(pick = pick).answer(item))) }
        }
        val go = press(context.resources.getQuantityString(R.plurals.chat_chat_left_open_send, 1, "1"), Ui.Tier.ACCENT) {
            send(listOf(LeftDrafts[over.run, item].answer(item)))
        }
        lateinit var show: (Boolean) -> Unit
        val open = when {
            item.kind == LeftKind.Open -> press(context.getString(R.string.chat_chat_left_open_own_words), Ui.Tier.ACCENT) {
                if (secrets) show(true).also { field.type() } else callbacks.writeAnswer()
            }
            item.kind == LeftKind.Offer && item.secret -> press("", Ui.Tier.BORING) {
                val writing = field.visibility != View.VISIBLE
                field.put(if (writing) opening(item) else OwnAnswer())
                show(writing)
                if (writing) field.type()
            }.apply { contentDescription = context.getString(R.string.chat_answer_as_secret) }
            else -> null
        }
        show = { writing ->
            field.visibility = if (writing) View.VISIBLE else View.GONE
            if (item.kind == LeftKind.Offer) open?.setCompoundDrawablesRelative(ui.icon(R.drawable.glyph_key, if (writing) R.color.link else R.color.button_boring_content).apply { setBounds(0, 0, ui.dp(14), ui.dp(14)) }, null, null, null)
            // The offer's own yes takes the secret along; what is asked is answered by sending it.
            foot(skip, picks + listOfNotNull(if (writing && item.kind != LeftKind.Offer) go else open))
            refresh()
        }
        refresh = {
            go.isEnabled = LeftDrafts[over.run, item].own.given
            go.alpha = if (go.isEnabled) 1f else 0.5f
        }
        show(item.kind == LeftKind.Secret || LeftDrafts[over.run, item].own.given)
    }

    // --- Several --------------------------------------------------------------------------------------------------------

    private fun several() {
        asked.forEachIndexed { at, item -> question(item, first = at == 0) }
        if (offered.isNotEmpty()) {
            val rows = ui.column(*offered.map(::offer).toTypedArray()).apply { clipChildren = false }
            if (asked.isNotEmpty()) addView(offersHead(rows))
            addView(rows)
        }
        val skipAll = press(context.getString(R.string.chat_chat_left_open_skip_all), Ui.Tier.QUIET) {
            send(over.items.map { LeftAnswer(it.id, LeftPick.Skip, "") })
        }
        val go = ui.button(context.getString(R.string.chat_chat_left_open_do_all), if (asked.isEmpty()) Ui.Tier.BORING else Ui.Tier.ACCENT) {
            val given = given()
            // Offers nobody picked from are taken up together.
            send(given.ifEmpty { if (asked.isEmpty()) offered.map { LeftAnswer(it.id, LeftPick.Do, "") } else return@button })
        }
        foot(skipAll, listOf(go))
        refresh = {
            val given = given()
            val label = when {
                given.isEmpty() && asked.isEmpty() -> context.getString(R.string.chat_chat_left_open_do_all)
                given.isNotEmpty() && given.all { it.pick == LeftPick.Skip } -> context.getString(R.string.chat_chat_left_open_skip_count, given.size.toString())
                given.isNotEmpty() && given.all(::settles) -> word(LeftPick.Done)
                else -> given.size.coerceAtLeast(1).let { context.resources.getQuantityString(R.plurals.chat_chat_left_open_send, it, it.toString()) }
            }
            if (go.text.toString() != label) go.text = label
            go.isEnabled = given.isNotEmpty() || asked.isEmpty()
            go.alpha = if (go.isEnabled) 1f else 0.5f
            skipAll.visibility = if (given.isEmpty()) View.VISIBLE else View.INVISIBLE
        }
        refresh()
    }

    // As the core reads it (left.blood `is_settled`): nothing goes to the agent.
    private fun settles(answer: LeftAnswer): Boolean =
        answer.pick == LeftPick.Skip ||
            (answer.pick == LeftPick.Done || answer.pick == LeftPick.No) && answer.words.isNullOrEmpty() && answer.secret == null && over.items.any { it.id == answer.id && it.ends }

    private fun given(): List<LeftAnswer> =
        over.items.mapNotNull { item -> LeftDrafts[over.run, item].takeIf { it.answered }?.answer(item) }

    // A question or an errand: its words, and under them the answers one press gives, a pencil for the reader's own. What
    // asks for a secret has its field up.
    private fun question(item: LeftItem, first: Boolean) {
        addView(ui.spaced(words(item), top = if (first) 0 else 10))
        val field = field(item)
        val chips = PICKS.getValue(item.kind).map { pick -> pick to Chip(word(pick)) }
        val pencil = if (item.kind == LeftKind.Secret) null else Chip(context.getString(R.string.chat_chat_left_open_own_words), icon = R.drawable.glyph_pencil.takeIf { item.kind != LeftKind.Open })
        fun show(writing: Boolean) {
            val draft = LeftDrafts[over.run, item]
            chips.forEach { (pick, chip) -> chip.on = draft.pick == pick }
            val up = pencil == null || writing || draft.own.given
            pencil?.on = up
            field.visibility = if (up) View.VISIBLE else View.GONE
            refresh()
        }
        for ((pick, chip) in chips) chip.press {
            val draft = LeftDrafts[over.run, item]
            LeftDrafts[over.run, item] = draft.copy(pick = pick.takeIf { it != draft.pick })
            show(field.visibility == View.VISIBLE)
        }
        pencil?.press {
            val writing = field.visibility != View.VISIBLE
            field.put(if (writing) opening(item) else OwnAnswer())
            show(writing)
            if (writing) field.type()
        }
        val flow = Flow(ui, chips.map { it.second.view } + listOfNotNull(pencil?.view))
        val below = ui.spaced(field, top = if (pencil == null) 6 else 0, bottom = if (pencil == null) 0 else 6)
        // A field that stands is the answer, so it comes before what turns it down.
        (if (pencil == null) listOf(below, flow) else listOf(flow, below)).forEach(::addView)
        show(false)
    }

    // An offer: a press anywhere on it takes it up, the cross at its end says it is not needed. One that takes a secret to do
    // has a key before the cross, which takes it up with the field for it.
    private fun offer(item: LeftItem): View {
        val mark = ImageView(context).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LayoutParams(ui.dp(18), ui.dp(18)).apply {
                marginEnd = ui.dp(10)
                topMargin = ui.dp(15)
            }
        }
        val words = words(item).apply {
            setPadding(0, ui.dp(14), 0, ui.dp(14))
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
        }
        val drop = ImageView(context).apply {
            contentDescription = "${context.getString(R.string.chat_chat_left_open_skip)}, ${plain(item)}"
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            setPadding(ui.dp(15), ui.dp(15), ui.dp(15), ui.dp(15))
            background = ui.ripple()
            layoutParams = LayoutParams(ui.dp(44), ui.dp(48)).apply { marginEnd = -ui.dp(8) }
        }
        val field = if (item.secret) field(item) else null
        val key = field?.let {
            ImageView(context).apply {
                contentDescription = "${context.getString(R.string.chat_answer_as_secret)}, ${plain(item)}"
                scaleType = ImageView.ScaleType.CENTER_INSIDE
                setPadding(ui.dp(15), ui.dp(15), ui.dp(15), ui.dp(15))
                background = ui.ripple()
                layoutParams = LayoutParams(ui.dp(44), ui.dp(48))
            }
        }
        val row = ui.row(*listOfNotNull(mark, words, key, drop).toTypedArray()).apply {
            gravity = Gravity.TOP
            background = ui.ripple()
            isClickable = true
            isFocusable = true
        }
        fun show() {
            val (pick, own) = LeftDrafts[over.run, item]
            field?.visibility = if (own.secret == null) View.GONE else View.VISIBLE
            key?.setImageDrawable(ui.icon(R.drawable.glyph_key, if (own.secret == null) R.color.subtle else R.color.link))
            val (wanted, dropped) = (pick == LeftPick.Do) to (pick == LeftPick.Skip)
            mark.setImageDrawable(if (wanted) ui.icon(R.drawable.ic_check, R.color.link) else null)
            mark.background = if (wanted) null else ui.surface(R.color.card, radius = 3, stroke = R.color.line_strong)
            mark.alpha = if (dropped) 0.4f else 1f
            words.setTextColor(ui.color(if (dropped) R.color.subtle else R.color.content))
            words.paintFlags = if (dropped) words.paintFlags or Paint.STRIKE_THRU_TEXT_FLAG else words.paintFlags and Paint.STRIKE_THRU_TEXT_FLAG.inv()
            drop.setImageDrawable(ui.icon(R.drawable.glyph_times, if (dropped) R.color.content else R.color.subtle))
            checked(row, wanted, android.widget.CheckBox::class.java.name)
            checked(drop, dropped, android.widget.ToggleButton::class.java.name)
            refresh()
        }
        fun turn(pick: LeftPick) {
            val was = LeftDrafts[over.run, item].pick
            field?.put(OwnAnswer())
            LeftDrafts[over.run, item] = LeftDrafts.Draft(pick.takeIf { it != was })
            show()
        }
        row.setOnClickListener { turn(LeftPick.Do) }
        drop.setOnClickListener { turn(LeftPick.Skip) }
        key?.setOnClickListener {
            val up = field.visibility == View.VISIBLE
            field.put(if (up) OwnAnswer() else opening(item))
            LeftDrafts[over.run, item] = LeftDrafts[over.run, item].copy(pick = LeftPick.Do)
            show()
            if (!up) field.type()
        }
        presses += listOfNotNull(row, key, drop)
        show()
        return if (field == null) row else ui.column(row, ui.spaced(field, bottom = 6))
    }

    // The offers under what waits on the reader: the first of them and how many more, opened by a press.
    private fun offersHead(rows: View): View {
        val title = ui.text(context.getString(R.string.chat_chat_left_open_could_also), Ui.Type.META.weighted(500), R.color.muted)
        val first = ui.text(plain(offered.first()), Ui.Type.META, R.color.subtle).apply {
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(8) }
        }
        val more = ui.text("+${offered.size - 1}", Ui.Type.META, R.color.subtle).apply { layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(6) } }
        val chevron = ImageView(context).apply { layoutParams = LayoutParams(ui.dp(12), ui.dp(12)).apply { marginStart = ui.dp(8) } }
        val head = ui.row(title, first, more, chevron).apply {
            minimumHeight = ui.dp(44)
            background = ui.ripple()
            isClickable = true
            isFocusable = true
            layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(6) }
        }
        fun show(open: Boolean) {
            rows.visibility = if (open) View.VISIBLE else View.GONE
            first.visibility = if (open) View.INVISIBLE else View.VISIBLE
            more.visibility = if (open || offered.size == 1) View.GONE else View.VISIBLE
            chevron.setImageDrawable(ui.icon(if (open) R.drawable.glyph_chevron_up else R.drawable.glyph_chevron_down, R.color.subtle))
        }
        // Out from the start where one of them is answered already.
        show(offered.any { LeftDrafts[over.run, it].answered })
        head.setOnClickListener { show(rows.visibility != View.VISIBLE) }
        return head
    }

    // --- What they share ------------------------------------------------------------------------------------------------

    private fun words(item: LeftItem): TextView = ui.text(ui.coded(item.text), Ui.Type.ITEM)

    private fun word(pick: LeftPick): String = context.getString(WORDS.getValue(pick))

    private fun press(label: String, tier: Ui.Tier, onClick: () -> Unit): TextView = ui.button(label, tier, onClick = onClick).also(presses::add)

    // The answers along the foot, in place of those it had.
    private fun foot(near: TextView, views: List<View>) {
        near.setPadding(0, 0, ui.dp(8), 0)
        answers?.let {
            it.removeAllViews()
            foot.removeView(it)
        }
        foot.addView(ui.spaced(AnswerFoot(ui, near, views).also { answers = it }, top = 4))
        presses += views.filter { it !in presses }
    }

    private fun send(answers: List<LeftAnswer>) {
        val secret = answers.filter { it.secret != null }
        presses.forEach { it.isEnabled = false }
        // A secret is stored before its answer goes, which takes longer than a press.
        if (secret.isNotEmpty()) this.answers?.alpha = BUSY
        callbacks.answer(answers) { failed ->
            presses.forEach { it.isEnabled = true }
            this.answers?.alpha = 1f
            refresh()
            // Said by the one field that held a secret, where one did: it is what may not have been stored, and it has it still.
            val field = secret.singleOrNull()?.let { fields[it.id] }
            field?.refused(failed)
            status.visibility = if (failed == null || field != null) View.GONE else View.VISIBLE
            status.text = failed
            if (failed == null) LeftDrafts.forget(over.run)
        }
    }

    private fun field(item: LeftItem): AnswerField {
        val begun = LeftDrafts[over.run, item].own.takeIf { it != OwnAnswer() } ?: opening(item)
        // An offer's key stands beside it, and takes the field away again.
        return AnswerField(ui, context.getString(R.string.chat_chat_left_open_own_words), keyed = secrets && item.kind != LeftKind.Offer, own = begun) { own ->
            LeftDrafts[over.run, item] = LeftDrafts[over.run, item].copy(own = own)
            refresh()
        }.also { fields[item.id] = it }
    }

    // What a field starts from: a secret's value to type, where the item asks for one.
    private fun opening(item: LeftItem): OwnAnswer = if (item.secret) OwnAnswer(secret = "") else OwnAnswer()

    /** An answer to choose: its plate ringed until it is picked, then tinted. [label] is its words, or what [icon] alone says. */
    private inner class Chip(private val label: String, private val icon: Int? = null) {
        val view: TextView = ui.text(if (icon == null) label else "", Ui.Type.BUTTON).apply {
            gravity = Gravity.CENTER
            maxLines = 1
            height = ui.dp(44)
            setPadding(ui.dp(12), 0, ui.dp(12), 0)
            contentDescription = label
            isClickable = true
            isFocusable = true
        }.also(presses::add)

        var on: Boolean = false
            set(value) {
                field = value
                val ink = if (value) R.color.link else R.color.muted
                view.setTextColor(ui.color(ink))
                icon?.let { view.setCompoundDrawablesRelative(ui.icon(it, ink).apply { setBounds(0, 0, ui.dp(14), ui.dp(14)) }, null, null, null) }
                val face = if (value) ui.surface(R.color.primary_tint, radius = CHIP, stroke = R.color.link) else ui.surface(R.color.card, radius = CHIP, stroke = R.color.line_strong)
                view.background = ui.press(face, CHIP.toFloat(), insetY = 6)
                checked(view, value, android.widget.ToggleButton::class.java.name)
            }

        fun press(onClick: () -> Unit) = view.setOnClickListener { onClick() }
    }

    /** Its children one after another, on as many lines as their words need. */
    @SuppressLint("ViewConstructor")
    private class Flow(ui: Ui, views: List<View>) : ViewGroup(ui.context) {
        private val gap = ui.dp(6)

        init {
            views.forEach(::addView)
        }

        // Where each child stands in [room], and how tall they all are.
        private fun stand(room: Int, put: (View, Int, Int) -> Unit): Int {
            var x = 0
            var y = 0
            var tall = 0
            for (index in 0 until childCount) {
                val child = getChildAt(index)
                if (x > 0 && x + child.measuredWidth > room) {
                    x = 0
                    y += tall
                    tall = 0
                }
                put(child, x, y)
                x += child.measuredWidth + gap
                tall = maxOf(tall, child.measuredHeight)
            }
            return y + tall
        }

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val room = MeasureSpec.getSize(widthMeasureSpec)
            val most = MeasureSpec.makeMeasureSpec(room, MeasureSpec.AT_MOST)
            for (index in 0 until childCount) getChildAt(index).measure(most, MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
            setMeasuredDimension(room, stand(room) { _, _, _ -> })
        }

        override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
            val rtl = layoutDirection == View.LAYOUT_DIRECTION_RTL
            stand(width) { child, x, y ->
                val from = if (rtl) width - x - child.measuredWidth else x
                child.layout(from, y, from + child.measuredWidth, y + child.measuredHeight)
            }
        }
    }

    companion object {
        /** An item said on one line, where its code runs are words like the rest. */
        fun plain(item: LeftItem): String = item.text.replace("`", "")

        private const val CHIP = 9
        private const val BUSY = 0.6f

        /** The answers one press gives, the likeliest first (the web's `leftAnswers.ts`). */
        private val PICKS = mapOf(
            LeftKind.YesNo to listOf(LeftPick.Yes, LeftPick.No, LeftPick.Decide, LeftPick.Skip),
            LeftKind.Open to listOf(LeftPick.Decide, LeftPick.Skip),
            LeftKind.Errand to listOf(LeftPick.Done, LeftPick.DoIt, LeftPick.Skip),
            LeftKind.Secret to listOf(LeftPick.Skip),
            LeftKind.Offer to listOf(LeftPick.Do, LeftPick.Skip),
        )

        private val WORDS = mapOf(
            LeftPick.Yes to R.string.chat_chat_left_open_yes,
            LeftPick.No to R.string.chat_chat_left_open_no,
            LeftPick.Decide to R.string.chat_chat_left_open_you_decide,
            LeftPick.Done to R.string.chat_chat_left_open_done,
            LeftPick.DoIt to R.string.chat_chat_left_open_you_do_it,
            LeftPick.Do to R.string.chat_chat_left_open_do_it,
            LeftPick.Skip to R.string.chat_chat_left_open_skip,
        )
    }
}

/** [view] said as [on] or not, as the [control] it stands for. */
internal fun checked(view: View, on: Boolean, control: String) {
    ViewCompat.setAccessibilityDelegate(view, object : AccessibilityDelegateCompat() {
        // isChecked's replacement, setChecked(int), is API 36.
        @Suppress("DEPRECATION")
        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
            super.onInitializeAccessibilityNodeInfo(host, info)
            info.className = control
            info.isCheckable = true
            info.isChecked = on
        }
    })
}
