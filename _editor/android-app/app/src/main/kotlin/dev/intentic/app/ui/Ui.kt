package dev.intentic.app.ui

import android.app.Activity
import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.text.InputType
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.style.MetricAffectingSpan
import android.text.style.RelativeSizeSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.ColorInt
import androidx.annotation.ColorRes
import androidx.annotation.FontRes
import androidx.core.content.res.ResourcesCompat
import androidx.core.graphics.ColorUtils
import androidx.core.graphics.TypefaceCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.TextViewCompat
import dev.intentic.app.R
import kotlin.math.roundToInt

/**
 * The screens are built in code from plain Views, with no layout files: this is the vocabulary they share. Colours are
 * the generated roles and faces (res/values/colors.xml, scripts/theme.mjs), type is the bundled Public Sans and
 * JetBrains Mono at the web's sizes ([Type]), and raised things are [Plate]s: a card, a button's tier, the land pill, the
 * composer's tray, a sheet, a picked row.
 */
class Ui(val context: Context) {
    private val density = context.resources.displayMetrics.density

    /** Whether this context wears a night look (Sanctum or Sunset): dark colours, and every weight one step lighter. */
    val night: Boolean = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

    /**
     * A text style: the web's size at phone width (its rem is 17.6px there, and 412 CSS px are 412 dp, so a px is a dp
     * and an sp), its weight as the light look writes it, and its line height as a multiple of the size. Night writes
     * every weight one step lighter (the kit's `html[data-mode="dark"]` weights: 300/400/500 for 400/500/600), which
     * [face] applies, so a style names the light weight only.
     */
    class Type(val sp: Float, val weight: Int, val line: Float, @FontRes val font: Int = R.font.public_sans) {
        /** The same size at another (light) weight: a meta line in medium, a clock. */
        fun weighted(weight: Int) = Type(sp, weight, line, font)

        companion object {
            /** The sign-in screen's headline. */
            val DISPLAY = Type(26.4f, 600, 1.24f)
            /** A screen's name in its bar (`.pg-title`, text-base). */
            val PAGE_TITLE = Type(17.6f, 600, 1.3f)
            /** The question a sheet asks (`.q`). */
            val QUESTION = Type(16f, 600, 1.35f)
            /** The composer's words (`.ctext`, 16.5 so the phone never zooms into it). */
            val COMPOSER = Type(16.5f, 400, 1.5f)
            /** A conversation's or a sheet's title, the sandbox's name (`.ctitle`, `.sh-title`, `.sbx-name`; text-sm). */
            val HEADER = Type(15.4f, 600, 1.3f)
            /** The line under a screen's headline, and words typed into a field. */
            val LEAD = Type(15.4f, 400, 1.5f)
            /** A wide button's label (the sign-in screen's ways in). */
            val WIDE_BUTTON = Type(15.4f, 500, 1.3f)
            /** A card's title (`.title`, text-xs semibold). */
            val CARD_TITLE = Type(13.2f, 600, 1.375f)
            /** A row's, a choice's or a strip's name (`.ct`, `.ml`, `.dk-q`). */
            val ITEM = Type(13.2f, 500, 1.45f)
            /** Words: a question's text, a notice (`.ask`; the transcript's body is the same size at 1.625). */
            val BODY = Type(13.2f, 400, 1.5f)
            /** A lane's or a group's label, a chip's word (`.lane`, `.chip`; text-2xs semibold). */
            val LABEL = Type(12.1f, 600, 1.45f)
            /** Age, failure, step, a hint under a row, a count (`.meta`, `.cd`; text-2xs). */
            val META = Type(12.1f, 400, 1.45f)
            /** A button's label (`.btn`, 12.1, regular; the accent tier writes it medium). */
            val BUTTON = Type(12.1f, 400, 1.2f)
            /** Code and commands (`.well`, `.mono`). */
            val CODE = Type(12f, 400, 1.5f, R.font.jetbrains_mono)
            /** An emoji to pick, sized for a thumb. */
            val EMOJI = Type(22f, 400, 1.2f)
        }
    }

    /** A button's tier, by what it does (the web's `button.ts`; the ux-redesign skill's §3a). */
    enum class Tier {
        /** The step this surface asks for: one per surface. Peach tint by day, limestone by night. */
        ACCENT,

        /** Tools and alternatives beside the accent: the content's wash by day, basalt by night. */
        BORING,

        /** Show, hide, leave, cancel: words with no plate. */
        QUIET,
    }

    fun dp(value: Int): Int = (value * density).roundToInt()

    fun px(value: Float): Float = value * density

    fun color(@ColorRes id: Int): Int = context.getColor(id)

    /** A weight as this look writes it: one step lighter by night. */
    fun weight(light: Int): Int = if (night) light - 100 else light

    fun column(vararg children: View): LinearLayout =
        LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            children.forEach(::addView)
        }

    fun row(vararg children: View): LinearLayout =
        LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            children.forEach(::addView)
        }

    // --- Type -------------------------------------------------------------------------------------------------------

    fun text(text: CharSequence, type: Type, @ColorRes ink: Int = R.color.content): TextView =
        TextView(context).apply {
            this.text = text
            setTextColor(color(ink))
            style(this, type)
        }

    /** How wide [text] is on one line of [type], its figures all one width, for a column that is as wide as its words. */
    fun widthOf(text: CharSequence, type: Type): Int =
        text(text, type).run {
            fontFeatureSettings = "tnum"
            measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED)
            measuredWidth
        }

    /** Sets [view]'s size, face and line height to [type]: a field's, or a view made elsewhere. */
    fun style(view: TextView, type: Type) {
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, type.sp)
        view.typeface = face(type.font, weight(type.weight))
        // No font padding: the web's line box is the line height alone, so a label sits where the mock puts it.
        view.includeFontPadding = false
        TextViewCompat.setLineHeight(view, (sp(type.sp) * type.line).roundToInt())
    }

    /** A paint in [type], for text drawn straight onto a canvas (a transcript row, a swipe's word). */
    fun paint(type: Type, @ColorInt ink: Int): TextPaint =
        TextPaint(TextPaint.ANTI_ALIAS_FLAG).apply {
            typeface = face(type.font, weight(type.weight))
            textSize = sp(type.sp)
            color = ink
        }

    fun sp(value: Float): Float = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, value, context.resources.displayMetrics)

    /** The sign-in screen's headline, a heading to TalkBack. */
    fun title(text: CharSequence): TextView = text(text, Type.DISPLAY).apply {
        setPadding(0, 0, 0, dp(8))
        ViewCompat.setAccessibilityHeading(this, true)
    }

    /** A screen's name in its bar: one line, a heading to TalkBack. */
    fun barTitle(text: CharSequence, type: Type = Type.PAGE_TITLE): TextView = text(text, type).apply {
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
        gravity = Gravity.CENTER_VERTICAL
        ViewCompat.setAccessibilityHeading(this, true)
    }

    /** A 48dp square icon button, named for TalkBack: the smallest target a finger is promised. */
    fun iconButton(drawable: Int, label: CharSequence, onClick: (View) -> Unit): android.widget.ImageView =
        android.widget.ImageView(context).apply {
            setImageDrawable(icon(drawable, R.color.content))
            contentDescription = label
            scaleType = android.widget.ImageView.ScaleType.CENTER
            background = ripple()
            layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
            setOnClickListener(onClick)
        }

    fun lead(text: CharSequence): TextView = text(text, Type.LEAD, R.color.muted).apply { setPadding(0, 0, 0, dp(24)) }

    fun body(text: CharSequence, muted: Boolean = false): TextView = text(text, Type.BODY, if (muted) R.color.muted else R.color.content)

    fun mono(text: CharSequence): TextView = text(text, Type.CODE, R.color.muted)

    // TypefaceCompat picks a weight out of a font family on API 26-27 too, where Typeface.create(family, weight) is
    // missing. Public Sans is one variable file, and public_sans.xml names a point on its weight axis for each weight.
    fun face(@FontRes font: Int, weight: Int): Typeface = TypefaceCompat.create(context, ResourcesCompat.getFont(context, font), weight, false)

    private val codeFace: Typeface by lazy(LazyThreadSafetyMode.NONE) { face(R.font.jetbrains_mono, weight(400)) }

    /**
     * [text]'s `code` runs, as the web sets them in a label or a list item (the mock's `li code`): the code face at 0.92 of
     * the words around it, the backticks gone, and none of the web's wash: a span fills the whole line, its spacing too,
     * so the box hung below its word. Text with none comes back as it is.
     */
    fun coded(text: String): CharSequence {
        if ('`' !in text) return text
        val built = SpannableStringBuilder()
        text.split('`').forEachIndexed { index, part ->
            val start = built.length
            built.append(part)
            if (index % 2 == 1 && part.isNotEmpty()) {
                built.setSpan(FaceSpan(codeFace), start, built.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                built.setSpan(RelativeSizeSpan(CODE_SIZE), start, built.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
        }
        return built
    }

    /** Another face on a run of words: TypefaceSpan takes a Typeface only from API 28. */
    class FaceSpan(private val face: Typeface) : MetricAffectingSpan() {
        override fun updateMeasureState(paint: TextPaint) {
            paint.typeface = face
        }

        override fun updateDrawState(paint: TextPaint) {
            paint.typeface = face
        }
    }

    // --- Buttons ----------------------------------------------------------------------------------------------------

    /**
     * A button of [tier]: its plate 32dp tall inside the 48dp target a finger is promised (44dp for a [wide] one, which
     * fills its row: the sign-in screen's ways in), its label at the web's 12.1, after its [glyph] where it has one. A
     * quiet one is its words alone. [warns] is the accent tier in the warning tone, a waiting card's one press.
     */
    fun button(text: CharSequence, tier: Tier, wide: Boolean = false, warns: Boolean = false, glyph: Int? = null, onClick: () -> Unit): TextView {
        val ink = when (tier) {
            Tier.ACCENT -> if (warns) R.color.button_warning_content else R.color.button_accent_content
            Tier.BORING -> R.color.button_boring_content
            Tier.QUIET -> R.color.muted
        }
        val type = if (wide) Type.WIDE_BUTTON else if (tier == Tier.ACCENT) Type.BUTTON.weighted(500) else Type.BUTTON
        return text(text, type, ink).apply {
            gravity = Gravity.CENTER
            maxLines = 1
            height = dp(48)
            background = press(if (tier == Tier.QUIET) null else buttonFace(tier, wide, warns = warns), radius = if (wide) WIDE_RADIUS else BUTTON_RADIUS, insetY = (48 - if (wide) 44 else 32) / 2)
            val side = if (tier == Tier.QUIET && !wide) 8 else if (wide) 16 else 14
            setPadding(dp(side), 0, dp(side), 0)
            if (wide) {
                // Its row is all the width there is: larger text, or a name in the label, takes a second line.
                minHeight = dp(48)
                maxHeight = Int.MAX_VALUE
                maxLines = 2
                ellipsize = android.text.TextUtils.TruncateAt.END
                setPadding(dp(side), dp(8), dp(side), dp(8))
            }
            glyph?.let {
                setCompoundDrawablesRelative(icon(it, ink).apply { setBounds(0, 0, dp(14), dp(14)) }, null, null, null)
                compoundDrawablePadding = dp(6)
            }
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
        }
    }

    /** A tier's plate alone, for a press shaped otherwise (the composer's send, a split button's halves). */
    fun buttonFace(tier: Tier, wide: Boolean = false, corners: FloatArray? = null, warns: Boolean = false): Plate {
        val radius = if (wide) WIDE_RADIUS else BUTTON_RADIUS
        val shape = corners ?: FloatArray(4) { px(radius) }
        return when {
            warns -> plate(shape, R.color.button_warning, R.color.button_warning_sheen, null, 0.6f, R.color.button_warning_line, R.color.button_warning_lip, Lift.BUTTON, radius)
            tier == Tier.ACCENT -> plate(shape, R.color.button_accent, R.color.button_accent_sheen, R.color.button_accent_shade, 0.55f, R.color.button_accent_line, R.color.button_accent_lip, Lift.COMMIT, radius)
            // A quiet button has no plate of its own; asked for one, it is the boring tier's.
            else -> plate(shape, R.color.button_boring, R.color.button_boring_sheen, null, 0.6f, R.color.button_boring_line, R.color.button_boring_lip, Lift.BUTTON, radius)
        }
    }

    /** Land now: the accent tier in the success tone, 28dp tall inside a 48dp target, its tick before its words. */
    fun land(label: CharSequence, onClick: () -> Unit): TextView =
        text(label, Type.BUTTON, R.color.land_content).apply {
            gravity = Gravity.CENTER_VERTICAL
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            height = dp(48)
            setCompoundDrawablesRelative(icon(R.drawable.ic_check, R.color.land_content).apply { setBounds(0, 0, dp(14), dp(14)) }, null, null, null)
            compoundDrawablePadding = dp(6)
            val face = plate(FloatArray(4) { px(BUTTON_RADIUS) }, R.color.land, R.color.land_sheen, R.color.land_shade, 0.55f, R.color.land_line, R.color.land_lip, Lift.COMMIT, BUTTON_RADIUS)
            background = press(face, radius = BUTTON_RADIUS, insetY = 10)
            setPadding(dp(11), 0, dp(11), 0)
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
        }

    /**
     * A press's ground: [face] set in by [insetX] and [insetY] dp to its visible size inside the target, under the
     * accent's ripple in the face's shape. The two are layered rather than the face held in the ripple, because a
     * ripple clips whatever it holds to its bounds and a plate's drop falls past them; and set in by layer insets rather
     * than an InsetDrawable, whose insets a view takes as its padding when it is given the drawable.
     */
    fun press(face: Drawable?, radius: Float, insetX: Int = 0, insetY: Int = 0): Drawable =
        press(face, radius, dp(insetX).let { x -> dp(insetY).let { y -> Rect(x, y, x, y) } })

    /** The same, its target reaching past what it shows by [reach] px at each side. */
    fun press(face: Drawable?, radius: Float, reach: Rect): Drawable {
        val mask = GradientDrawable().apply {
            setColor(Color.WHITE)
            cornerRadius = px(radius)
        }
        val ripple = RippleDrawable(ColorStateList.valueOf(color(R.color.primary_tint)), null, mask).apply { setLayerInset(0, reach.left, reach.top, reach.right, reach.bottom) }
        if (face == null) return ripple
        return LayerDrawable(arrayOf(face, ripple)).apply { setLayerInset(0, reach.left, reach.top, reach.right, reach.bottom) }
    }

    // A plate whose fill falls from a sheen at its top through the plain fill at [middle] to a shade at its foot (a
    // tier's `linear-gradient(180deg, sheen, transparent middle, shade)` over its colour), ringed and lit.
    private fun plate(
        corners: FloatArray,
        @ColorRes fill: Int,
        @ColorRes sheen: Int,
        @ColorRes shade: Int?,
        middle: Float,
        @ColorRes edge: Int,
        @ColorRes lip: Int,
        lift: Lift,
        radius: Float,
    ): Plate {
        val base = color(fill)
        val top = ColorUtils.compositeColors(color(sheen), base)
        val foot = shade?.let { ColorUtils.compositeColors(color(it), base) } ?: base
        val flat = top == base && foot == base
        return Plate(
            corners = corners,
            colors = if (flat) intArrayOf(base) else intArrayOf(top, base, foot),
            stops = if (flat) null else floatArrayOf(0f, middle, 1f),
            lip = color(lip),
            edge = color(edge),
            hair = px(1f),
            shadow = Shadow.of(context, lift, radius, night),
        )
    }

    // --- Faces ------------------------------------------------------------------------------------------------------

    /**
     * A board card's face: radius 20, its paint at 145° from the lit top left, a lip along its top and the card's drop
     * (baked once, [Shadow]). The drop falls outside the card, so its list must not clip children. Pad the card by
     * [CARD_PADDING].
     */
    fun cardFace(): Plate =
        Plate(
            corners = FloatArray(4) { px(CARD_RADIUS) },
            colors = intArrayOf(color(R.color.card_face_top), color(R.color.card_face_bottom)),
            angle = 145f,
            lip = color(R.color.card_lip),
            hair = px(1f),
            shadow = Shadow.of(context, Lift.CARD, CARD_RADIUS, night),
        )

    /** A ripple clipped to a card's corners, [top] and [bottom] rounded or square: a press on part of a card. */
    fun cardPress(top: Boolean = true, bottom: Boolean = true): RippleDrawable {
        val radius = px(CARD_RADIUS)
        val t = if (top) radius else 0f
        val b = if (bottom) radius else 0f
        return RippleDrawable(
            ColorStateList.valueOf(color(R.color.primary_tint)),
            null,
            GradientDrawable().apply {
                setColor(Color.WHITE)
                cornerRadii = floatArrayOf(t, t, t, t, b, b, b, b)
            },
        )
    }

    /** A tag to say a state in ([say]): one line at 12.1, medium where it asks, with no box round it (`StatusBadge.vue`). */
    fun tag(): TextView = text("", Type.META).apply {
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
        compoundDrawablePadding = dp(5)
    }

    /** Says [words] in [view] (a [tag]) as [tag] does, or in plain [ink] with none; [glyph] in the tag's own one's place. */
    fun say(view: TextView, words: String, tag: Tag?, glyph: Int? = tag?.glyph, @ColorRes ink: Int = R.color.muted) {
        view.text = words.replaceFirstChar { it.titlecase(view.textLocale) }
        style(view, if (tag?.loud == true) Type.META.weighted(500) else Type.META)
        view.setTextColor(color(tag?.words ?: ink))
        val mark = when {
            tag == null -> null
            glyph != null -> icon(glyph, tag.tone.ink).apply { setBounds(0, 0, dp(12), dp(12)) }
            else -> Lamp(color(tag.tone.ink), px(6f), lit = tag.loud && night).apply { setBounds(0, 0, dp(6), dp(6)) }
        }
        view.setCompoundDrawablesRelative(mark, null, null, null)
    }

    /** The composer's tray: radius 22, the overlay (by night with the face's light falling down it), the strong rule, a lip and a drop. */
    fun composerFace(): Plate =
        Plate(
            corners = FloatArray(4) { px(COMPOSER_RADIUS) },
            // The face's light falls down it by night only: the approved mock leaves the light look's tray flat.
            colors = if (night) intArrayOf(ColorUtils.compositeColors(color(R.color.face_sheen), color(R.color.overlay)), color(R.color.overlay), color(R.color.overlay)) else intArrayOf(color(R.color.overlay)),
            stops = if (night) floatArrayOf(0f, 0.4f, 1f) else null,
            lip = color(R.color.lip),
            edge = color(R.color.line_strong),
            hair = px(1f),
            shadow = Shadow.of(context, Lift.TRAY, COMPOSER_RADIUS, night),
        )

    /** A picked choice or sandbox sits on a translucent plate with a lit lip and a soft shadow. */
    fun raisedFace(radius: Float = 14f): Plate =
        Plate(
            corners = FloatArray(4) { px(radius) },
            colors = intArrayOf(color(R.color.raised_top), color(R.color.raised_bottom)),
            lip = color(R.color.raised_lip),
            edge = color(R.color.raised_edge),
            hair = px(1f),
            shadow = Shadow.of(context, Lift.RAISED, radius, night),
        )

    /** A worded choice's ground in a sheet: a plate [PILL] tall, fully round in the strong rule, in the middle of a 48dp target. */
    fun pillFace(): Drawable {
        val plate = GradientDrawable().apply {
            cornerRadius = px(PILL / 2f)
            setStroke(dp(1), color(R.color.line_strong))
        }
        return press(plate, PILL / 2f, insetY = PILL_SLACK)
    }

    /** A bottom sheet's face: the overlay, its top corners 24 round. */
    fun sheetFace(): Drawable =
        GradientDrawable().apply {
            setColor(color(R.color.overlay))
            val radius = px(SHEET_RADIUS)
            cornerRadii = floatArrayOf(radius, radius, radius, radius, 0f, 0f, 0f, 0f)
        }

    /** The grabber at a sheet's top: 36 by 4, in the strong rule, with 8dp above it. */
    fun handle(): View =
        View(context).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            background = surface(R.color.line_strong, radius = 2)
            layoutParams = LinearLayout.LayoutParams(dp(36), dp(4)).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                topMargin = dp(8)
                bottomMargin = dp(6)
            }
        }

    /**
     * Makes [window] a bottom sheet's: across the bottom, sliding up, over a plain scrim (the system's dim at the
     * `scrim` colour's strength; no blur), so opening it costs no layer over what it covers. [face], the view the sheet's
     * ground is painted on, runs on under the navigation bar and keeps its rows clear of it; a keyboard lifts the whole.
     */
    fun sheetWindow(window: Window, face: View) {
        window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        window.setGravity(Gravity.BOTTOM)
        window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        window.setWindowAnimations(android.R.style.Animation_InputMethod)
        window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        window.setDimAmount(Color.alpha(color(R.color.scrim)) / 255f)
        // Android 10 and older place a dialog above the bar themselves, and give no say in it.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.attributes = window.attributes.apply { fitInsetsTypes = WindowInsets.Type.statusBars() or WindowInsets.Type.ime() }
        window.isNavigationBarContrastEnforced = false
        WindowCompat.getInsetsController(window, face).isAppearanceLightNavigationBars = !night
        // The bar is along the foot, or down one side with its three buttons on a phone held sideways. (2026-12-25) There a
        // sheet's last column, its rename and its switches, lay under Back and Recents.
        val (left, right, foot) = Triple(face.paddingLeft, face.paddingRight, face.paddingBottom)
        fun clear(root: View) {
            val bar = ViewCompat.getRootWindowInsets(root)?.getInsets(WindowInsetsCompat.Type.navigationBars()) ?: return
            if (face.paddingLeft == left + bar.left && face.paddingRight == right + bar.right && face.paddingBottom == foot + bar.bottom) return
            face.setPadding(left + bar.left, face.paddingTop, right + bar.right, foot + bar.bottom)
        }
        // Samsung's Android tells the window there is no bar before it has its place, and nothing once it does: the last row
        // then lay under the buttons. So the screen it opens over is asked first, and the window itself once it is laid out.
        (context as? Activity)?.let { clear(it.window.decorView) }
        val settle = Runnable { clear(face) }
        ViewCompat.setOnApplyWindowInsetsListener(face) { view, insets -> insets.also { view.post(settle) } }
        face.addOnLayoutChangeListener { view, _, _, _, _, _, _, _, _ -> view.post(settle) }
    }

    /**
     * Lays [activity]'s ground, [colour] (the canvas; a conversation's is `chat_ground`), drawn once as the window's
     * background; by day it is the plain canvas the theme already gives it. Called before its content is set; nothing over
     * it paints the ground again.
     */
    fun ground(activity: Activity, @ColorRes colour: Int = R.color.canvas) {
        if (night) activity.window.setBackgroundDrawable(room(colour))
    }

    /** The ground itself: Sanctum's has the room's light on it (gold from the top left); by day, and in Sunset, it is plain. */
    fun room(@ColorRes colour: Int): Drawable =
        if (Color.alpha(color(R.color.room_light)) == 0) ColorDrawable(color(colour))
        else RoomLight(context, color(colour), color(R.color.room_light), color(R.color.room_light_far))

    /** Sunset's picture for [host], a screen as large as the window; null in every other look. */
    fun dusk(host: View): Dusk? = if (Looks.dusk(context)) Dusk(this, host) else null

    /** Words standing on the board's ground itself, not on a card: under Sunset a step up in ink, with a halo of the night. */
    fun onGround(words: TextView, @ColorRes ink: Int = R.color.lane) {
        words.setTextColor(color(ink))
        val halo = color(R.color.lane_halo)
        if (Color.alpha(halo) > 0) words.setShadowLayer(px(HALO), 0f, px(1f), halo)
    }

    /** A card waiting on the reader (the dock's ask, the mock's `.deck`): its warm fill, 18 round, inside a faint accent ring. */
    fun askFace(): GradientDrawable = surface(R.color.ask, radius = ASK_RADIUS.toInt(), stroke = R.color.ask_line)

    /** A text field on the design system's well: the card's fill inside the strong rule. */
    fun field(hint: CharSequence, type: Int = InputType.TYPE_CLASS_TEXT): EditText =
        EditText(context).apply {
            this.hint = hint
            inputType = type
            imeOptions = IN_PLACE
            style(this, Type.LEAD)
            setTextColor(color(R.color.content))
            setHintTextColor(color(R.color.subtle))
            isSingleLine = true
            // The view's own minimum, not TextView's: setting single line (or lines at all) replaces TextView's, and the
            // field came out a pixel short of the 48dp a target is promised.
            minimumHeight = dp(48)
            setPadding(dp(14), dp(12), dp(14), dp(12))
            background = surface(R.color.card, stroke = R.color.line_strong)
        }

    /** A rounded fill, optionally ringed: a flat surface (a well, a tint, a strip). */
    fun surface(@ColorRes fill: Int, radius: Int = 10, @ColorRes stroke: Int? = null): GradientDrawable =
        GradientDrawable().apply {
            setColor(color(fill))
            cornerRadius = dp(radius).toFloat()
            stroke?.let { setStroke(dp(1), color(it)) }
        }

    fun dot(@ColorRes fill: Int, size: Int = 8): View =
        View(context).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(color(fill))
            }
            layoutParams = LinearLayout.LayoutParams(dp(size), dp(size))
        }

    /** The press feedback of a row that is not a button: the accent's tint, spreading from the touch. */
    fun ripple(): Drawable = RippleDrawable(ColorStateList.valueOf(color(R.color.primary_tint)), null, ColorDrawable(Color.WHITE))

    fun icon(drawable: Int, @ColorRes tint: Int): Drawable =
        requireNotNull(context.getDrawable(drawable)).mutate().apply { setTint(color(tint)) }

    /** Margins for a child of a vertical column. */
    fun spaced(view: View, top: Int = 0, bottom: Int = 0): View =
        view.apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                topMargin = dp(top)
                bottomMargin = dp(bottom)
            }
        }

    companion object {
        /**
         * What every field asks of a keyboard: to stay under it. (2026-12-26) With the phone on its side a keyboard would
         * else take the whole screen for a box of its own, over the words being answered and the ones just typed.
         */
        const val IN_PLACE = EditorInfo.IME_FLAG_NO_FULLSCREEN or EditorInfo.IME_FLAG_NO_EXTRACT_UI

        /** A code run's size in the words around it (the mock's `code`, 0.92em). */
        const val CODE_SIZE = 0.92f

        /** A board card's corner and its padding (the web's 20px and 0.75rem). */
        const val CARD_RADIUS = 20f
        const val CARD_PADDING = 13
        /** The gap between a card's rows (0.5rem). */
        const val CARD_GAP = 8
        const val BUTTON_RADIUS = 9f
        const val WIDE_RADIUS = 10f
        const val COMPOSER_RADIUS = 22f
        const val ASK_RADIUS = 18f
        const val SHEET_RADIUS = 24f
        /** How far the halo of words on a picture spreads. */
        const val HALO = 3f
        /** A pill's plate, and the room over and under it that makes its target a finger's. */
        const val PILL = 28
        const val PILL_SLACK = 10
    }
}
