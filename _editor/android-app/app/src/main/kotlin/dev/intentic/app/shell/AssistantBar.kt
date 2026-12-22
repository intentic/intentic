package dev.intentic.app.shell

import android.annotation.SuppressLint
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import dev.intentic.app.R
import dev.intentic.app.conversation.BarFace
import dev.intentic.app.conversation.ChatHeader
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Ui

/**
 * The assistant-only shell's bar, as tall as a conversation's ([ChatHeader.HEIGHT]): whose conversation it is, and the
 * menu. With more than one sandbox to be in, it also says which this is, by its logo and name, and opens the sandbox
 * sheet; with one there is nothing to pick and nothing to tell apart, so it names none.
 */
@SuppressLint("ViewConstructor")
class AssistantBar(private val ui: Ui, private val sandboxes: () -> Unit, menu: () -> Unit) : LinearLayout(ui.context) {
    private val logo = sandboxLogo(ui, "").apply { (layoutParams as LayoutParams).marginEnd = ui.dp(10) }
    private val title = ui.barTitle(context.getString(R.string.agents_session_kind_home), Ui.Type.HEADER)
    private val name = ui.text("", Ui.Type.META, R.color.muted).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
    }
    private val chevron = ImageView(context).apply {
        setImageDrawable(ui.icon(R.drawable.glyph_chevron_down, R.color.muted))
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LayoutParams(ui.dp(14), ui.dp(14)).apply { marginStart = ui.dp(8) }
    }
    private val place = ui.row(logo, ui.column(title, name), chevron).apply {
        minimumHeight = ui.dp(48)
    }
    private var several: Boolean? = null

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        background = BarFace(ui)
        setPadding(ui.dp(2), 0, ui.dp(2), 0)
        addView(place)
        addView(View(context).apply { layoutParams = LayoutParams(0, 0, 1f) })
        addView(ui.iconButton(R.drawable.ic_session_menu, context.getString(R.string.shared_menu)) { menu() })
    }

    fun render(snapshot: Snapshot) {
        val open = snapshot.openSandbox
        val many = snapshot.sandboxes.size > 1
        if (open != null) logo.show(open.name, open.logo)
        name.text = open?.name.orEmpty()
        if (many) place.contentDescription = "${title.text}, ${name.text}"
        if (many == several) return
        several = many
        for (view in listOf(logo, name, chevron)) view.visibility = if (many) View.VISIBLE else View.GONE
        // Words alone start where the conversation's own words do; a logo sits a little further out, like the board's.
        place.setPadding(ui.dp(if (many) 8 else 12), 0, ui.dp(8), 0)
        // A press only while there is somewhere to go (setOnClickListener makes a view clickable even when handed null).
        place.setOnClickListener(if (many) OnClickListener { sandboxes() } else null)
        place.isClickable = many
        place.isFocusable = many
        place.background = if (many) ui.press(null, 12f, insetY = 4) else null
        if (!many) place.contentDescription = null
    }
}
