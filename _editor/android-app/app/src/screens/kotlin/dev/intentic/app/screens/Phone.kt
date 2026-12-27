package dev.intentic.app.screens

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Point
import android.graphics.Rect
import android.graphics.RectF
import android.os.Looper
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inspector.WindowInspector
import android.webkit.WebView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.core.graphics.createBitmap
import androidx.test.platform.app.InstrumentationRegistry
import dev.intentic.app.core.Calls
import dev.intentic.app.ui.Looks
import org.json.JSONObject
import org.robolectric.Robolectric
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import java.lang.reflect.Proxy
import java.time.Duration

/** A size, a scheme and a text size to draw a scene in, all in dp, with the bars a phone of its kind has. */
class Look(told: JSONObject) {
    val name: String = told.getString("name")
    val title: String = told.getString("title")
    val width: Int = told.getInt("width")
    val height: Int = told.getInt("height")
    val dark: Boolean = told.getBoolean("dark")
    val font: Float = told.getDouble("font").toFloat()
    val status: Int = told.getInt("status")
    val navigation: Int = told.getInt("navigation")

    /** Three buttons rather than the gestures' one line; held sideways they stay at the phone's own foot, now its side. */
    val buttons: Boolean = told.getBoolean("buttons")
    val aside: Boolean get() = buttons && width > height
}

/** The phone the screens are drawn on: its display, the activities open on it, and a hand to touch them with. */
class Phone {
    private val app = RuntimeEnvironment.getApplication()
    private val main = shadowOf(Looper.getMainLooper())
    private val open = ArrayDeque<ActivityController<out Activity>>()

    private var look: Look? = null
    private var warm = false

    fun become(look: Look) {
        this.look = look
        val shape = if (look.width > look.height) "land" else "port"
        RuntimeEnvironment.setQualifiers(
            "en-w${look.width}dp-h${look.height}dp-$shape-${if (look.dark) "night" else "notnight"}-xhdpi",
        )
        RuntimeEnvironment.setFontScale(look.font)
        // Chosen as in Settings, since the app's own default is a dark skin whatever the phone's setting.
        Looks.choose(if (look.dark) "dark" else "light", null)
        bars(look)
    }

    // The room the status and navigation bars take from a window, through Robolectric's own system UI, which it keeps to
    // itself for now. Its ready-made bars take every phone for a large screen, with the buttons below when held sideways.
    private fun bars(look: Look) {
        val type = Class.forName("org.robolectric.shadows.SystemUi")
        fun bar(kind: String, side: String, size: Int): Any {
            val behavior = Class.forName("org.robolectric.shadows.SystemUi\$$kind")
            val sides = Class.forName("org.robolectric.shadows.SystemUi\$SystemBar\$Side").enumConstants
            return Proxy.newProxyInstance(behavior.classLoader, arrayOf(behavior)) { _, method, _ ->
                if (method.name == "calculateSide") sides.first { "$it" == side } else size * density
            }
        }
        val ui = type.getMethod("systemUiForDefaultDisplay").apply { isAccessible = true }.invoke(null)
        type.methods.first { it.name == "setBehavior" }.apply { isAccessible = true }
            .invoke(ui, bar("StatusBarBehavior", "TOP", look.status), bar("NavigationBarBehavior", if (look.aside) "RIGHT" else "BOTTOM", look.navigation))
    }

    // Whole at the runner's one density, xhdpi.
    private val density get() = app.resources.displayMetrics.density.toInt()

    /** Opens [intent]'s activity over what is open, as starting one does. A preview that only opens another ends at once. */
    fun open(intent: Intent) {
        val info = checkNotNull(intent.resolveActivityInfo(app.packageManager, 0)) { "there is no ${intent.component?.shortClassName ?: intent}" }
        @Suppress("UNCHECKED_CAST")
        val type = Class.forName(info.targetActivity ?: info.name) as Class<out Activity>
        val controller = Robolectric.buildActivity(type, intent).create()
        if (controller.get().isFinishing) {
            controller.destroy()
            return
        }
        open.lastOrNull()?.windowFocusChanged(false)?.pause()
        controller.start().postCreate(null).resume().visible().topActivityResumed(true).windowFocusChanged(true)
        open.lastOrNull()?.stop()
        open.addLast(controller)
    }

    /** Runs what is due on the main thread and lets a frame go by, and opens what the app asked to have opened. */
    private fun frame() {
        main.idleFor(FRAME)
        while (true) {
            val next = shadowOf(app).nextStartedActivity ?: break
            // Another app's screen, a browser or the settings, is not this app's to draw.
            if (next.resolveActivityInfo(app.packageManager, 0)?.packageName == app.packageName) open(next)
        }
        val top = open.lastOrNull() ?: return
        if (top.get().isFinishing && open.size > 1) {
            open.removeLast()
            top.pause().stop().destroy()
            open.last().start().resume().windowFocusChanged(true)
        }
        // The core and the app's own threads run beside this one, in real time.
        Thread.sleep(PAUSE_MS)
    }

    /** Whether [done] came true within [ms]. */
    fun until(ms: Long, done: () -> Boolean): Boolean {
        val end = System.nanoTime() + ms * NANOS_PER_MS
        while (!done()) {
            if (System.nanoTime() > end) return false
            frame()
        }
        return true
    }

    /**
     * Waits until nothing on the screen has moved, come or gone for [QUIET_FRAMES] frames and [QUIET_MS]: words, places and
     * how see-through each view is. One just [opening] is given [LATER] of the phone's own time besides, which go by at
     * once. A turning mark and a counting clock go on for ever and are not waited for; what the screen asked the core and is
     * not answered yet is, for [ANSWER_MS]: a busy computer can be longer at it than a screen at rest is. Answers with what
     * to say of a screen that never came to rest, or null.
     */
    fun settle(opening: Boolean = false): String? {
        var last = 0
        var frames = 0
        val began = System.nanoTime()
        var since = began
        var waited = !opening
        val most = if (warm) SETTLE_MS else COLD_MS
        val rested = until(most) {
            val now = arranged()
            if (now != last || now == 0 || asking() > 0 && System.nanoTime() - began < ANSWER_MS * NANOS_PER_MS) {
                last = now
                frames = 0
                since = System.nanoTime()
            }
            val quiet = frames++ >= QUIET_FRAMES && System.nanoTime() - since > QUIET_MS * NANOS_PER_MS
            if (quiet && !waited) {
                waited = true
                main.idleFor(LATER)
                false
            } else quiet
        }
        return when {
            open.isEmpty() -> "it opened no screen"
            !rested -> "still moving after ${most / 1_000} s, drawn as it was then"
            asking() > 0 -> "the core had not answered ${asking()} of its requests after ${ANSWER_MS / 1_000} s, drawn as it was then"
            else -> null
        }
    }

    // How many of the screen's requests the core has still to answer (core/Calls.kt).
    private fun asking() = Calls::class.java.getDeclaredField("waiting").apply { isAccessible = true }.get(Calls)
        .let { waiting -> synchronized(waiting) { (waiting as Map<*, *>).size } }

    /** What is on the screen and where, as one number that changes with any of it. */
    fun arranged() = if (open.isEmpty()) 0 else windows().fold(1) { sum, window -> sum * PRIME + arrangement(window) }

    private fun arrangement(view: View): Int {
        if (view.visibility != View.VISIBLE) return 0
        var sum = view.javaClass.hashCode()
        fun and(value: Int) { sum = sum * PRIME + value }
        and(view.left); and(view.top); and(view.right); and(view.bottom)
        and(view.translationX.toInt()); and(view.translationY.toInt()); and(view.scrollX); and(view.scrollY)
        and((view.alpha * 100).toInt()); and(view.isFocused.hashCode()); and(view.isSelected.hashCode())
        and(words(view)?.filterNot(Char::isDigit).hashCode())
        if (view is ViewGroup) for (at in 0 until view.childCount) and(arrangement(view.getChildAt(at)))
        return sum
    }

    // The windows on the screen, the one on top last.
    private fun windows(): List<View> {
        val stopped = open.dropLast(1).map { it.get().window.decorView }
        return WindowInspector.getGlobalWindowViews().filter { it !in stopped && it.isShown }
    }

    private fun words(view: View): String? = view.contentDescription?.toString() ?: (view as? TextView)?.run { text?.toString()?.ifEmpty { null } ?: hint?.toString() }

    private fun shown(view: View, each: (View) -> Unit) {
        if (view.visibility != View.VISIBLE) return
        each(view)
        if (view is ViewGroup) for (at in 0 until view.childCount) shown(view.getChildAt(at), each)
    }

    // What a window says, top to bottom as its views are.
    private fun texts(window: View): List<String> {
        val said = LinkedHashSet<String>()
        shown(window) { view -> if (view.getGlobalVisibleRect(Rect())) words(view)?.let(said::add) }
        return said.toList()
    }

    /** A person's next move: `tap`, `hold`, `type`, `scroll` or `back`. */
    fun act(what: String, with: String) {
        when (what) {
            "tap" -> middle(with).let { touch(it, it, TAP_FRAMES) }
            "hold" -> middle(with).let { touch(it, it, HOLD_FRAMES) }
            "scroll" -> {
                val size = size()
                val (from, to) = when (with) {
                    "", "down" -> SCROLL_FROM to SCROLL_TO
                    "up" -> SCROLL_TO to SCROLL_FROM
                    else -> error("scroll goes down or up, not \"$with\"")
                }
                // Left of the middle and above the foot, where a list is rather than what floats over it.
                touch(Point(size.x / 3, (size.y * from).toInt()), Point(size.x / 3, (size.y * to).toInt()), SCROLL_FRAMES)
            }
            "type" -> {
                val field = checkNotNull(windows().asReversed().firstNotNullOfOrNull { it.findFocus() as? TextView }) { "no field has the focus to type \"$with\" into" }
                checkNotNull(field.onCreateInputConnection(EditorInfo())) { "the field in focus takes no text" }.commitText(with, 1)
            }
            "back" -> {
                val activity = open.last().get()
                // Android tells a window's own callback of a Back, and a dialog's or a menu's window has it before the activity's.
                if (windows().last() === activity.window.decorView && activity is ComponentActivity) activity.onBackPressedDispatcher.onBackPressed()
                else listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP).forEach { automation.injectInputEvent(KeyEvent(it, KeyEvent.KEYCODE_BACK), true) }
            }
            else -> error("a step is tap, hold, type, scroll or back, not \"$what\"")
        }
    }

    // Where to touch the view that says [words]: exactly, or else beginning with or holding them, in the window on top first.
    private fun middle(words: String): Point {
        val places = ArrayList<Pair<Int, View>>()
        windows().asReversed().forEachIndexed { depth, window ->
            shown(window) { view ->
                val said = words(view) ?: return@shown
                val rank = when {
                    said.equals(words, ignoreCase = true) -> 0
                    said.startsWith(words, ignoreCase = true) -> 1
                    said.contains(words, ignoreCase = true) -> 2
                    else -> return@shown
                }
                places += depth * RANKS + rank to view
            }
        }
        val view = checkNotNull(places.minByOrNull { it.first }?.second) { "nothing on the screen says \"$words\". It says: ${windows().lastOrNull()?.let(::texts).orEmpty().joinToString(" | ") { it.replace('\n', ' ').take(WORDS) }}" }
        // One further down a list is brought into view first, as a person scrolls to it.
        if (!wholly(view)) {
            view.requestRectangleOnScreen(Rect(0, 0, view.width, view.height), true)
            repeat(TAP_FRAMES) { frame() }
        }
        val at = IntArray(2).also(view::getLocationOnScreen)
        return Point(at[0] + view.width / 2, at[1] + view.height / 2)
    }

    private fun wholly(view: View) = Rect().let { view.getGlobalVisibleRect(it) && it.width() == view.width && it.height() == view.height }

    private fun touch(from: Point, to: Point, frames: Int) {
        val down = SystemClock.uptimeMillis()
        fun say(action: Int, x: Float, y: Float) {
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, y, 0).apply { source = InputDevice.SOURCE_TOUCHSCREEN }
            automation.injectInputEvent(event, true)
            event.recycle()
        }
        val receiver = windows().lastOrNull()
        say(MotionEvent.ACTION_DOWN, from.x.toFloat(), from.y.toFloat())
        for (at in 1..frames) {
            frame()
            if (from != to) say(MotionEvent.ACTION_MOVE, from.x + (to.x - from.x) * at / frames.toFloat(), from.y + (to.y - from.y) * at / frames.toFloat())
        }
        // A long press can replace a sheet with a dialog. Android drops the rest of the gesture when its window
        // goes away. Robolectric would deliver the lift to the new dialog and dismiss it as an outside touch.
        if (receiver?.isAttachedToWindow == true) say(MotionEvent.ACTION_UP, to.x.toFloat(), to.y.toFloat())
    }

    private val automation get() = InstrumentationRegistry.getInstrumentation().uiAutomation

    private fun size() = app.resources.displayMetrics.let { Point(it.widthPixels, it.heightPixels) }

    /** The whole screen, with the phone's own bars marked over it: what the app draws under them runs into these. */
    fun picture(): Bitmap {
        warm = true
        val size = size()
        val picture = createBitmap(size.x, size.y)
        val canvas = Canvas(picture)
        // Window by window, as a phone's compositor does, with the shade each asks for over the ones under it. Robolectric's
        // own screenshot leaves that shade out.
        val window = Class.forName("org.robolectric.shadows.HardwareRenderingScreenshot").getDeclaredMethod("takeScreenshot", View::class.java, Bitmap::class.java)
            .apply { isAccessible = true }
        for (root in windows()) {
            // Where a finger was: the ripple, which a phone's own render thread fades, would stay.
            root.jumpDrawablesToCurrentState()
            val asked = root.layoutParams as? WindowManager.LayoutParams
            if (asked != null && asked.flags and WindowManager.LayoutParams.FLAG_DIM_BEHIND != 0) canvas.drawColor(Color.argb((asked.dimAmount * 255).toInt(), 0, 0, 0))
            val drawn = createBitmap(root.width, root.height)
            window.invoke(null, root, drawn)
            val at = IntArray(2).also(root::getLocationOnScreen)
            canvas.drawBitmap(drawn, at[0].toFloat(), at[1].toFloat(), null)
        }
        val look = look ?: return picture
        val dp = density.toFloat()
        val ink = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = if (look.dark) Color.argb(170, 255, 255, 255) else Color.argb(150, 0, 0, 0)
            strokeWidth = 2 * dp
            textSize = 13 * dp
        }
        val middle = look.status * dp / 2
        canvas.drawText("12:00", 20 * dp, middle + 5 * dp, ink)
        canvas.drawRoundRect(RectF(picture.width - 42 * dp, middle - 5 * dp, picture.width - 20 * dp, middle + 5 * dp), 3 * dp, 3 * dp, ink)
        val depth = look.navigation * dp / 2
        ink.style = Paint.Style.STROKE
        if (!look.buttons) {
            canvas.drawLine(picture.width / 2 - 54 * dp, picture.height - depth, picture.width / 2 + 54 * dp, picture.height - depth, ink)
            return picture
        }
        // Recents, Home and Back, from the left; held sideways, Back is the lowest.
        for (at in 0..2) {
            val x = if (look.aside) picture.width - depth else picture.width * (at + 1) / 4f
            val y = if (look.aside) picture.height * (3 - at) / 4f else picture.height - depth
            val r = 7 * dp
            when (at) {
                0 -> for (line in -1..1) canvas.drawLine(x + line * r * 0.7f, y - r, x + line * r * 0.7f, y + r, ink)
                1 -> canvas.drawRoundRect(RectF(x - r, y - r, x + r, y + r), r * 0.7f, r * 0.7f, ink)
                else -> {
                    canvas.drawLine(x + r / 2, y - r, x - r / 2, y, ink)
                    canvas.drawLine(x - r / 2, y, x + r / 2, y + r, ink)
                }
            }
        }
        return picture
    }

    /** Whether no window says a word: a preview still waiting for something, or gone. A web page is blank and not empty. */
    fun empty(): Boolean = missing() == null && windows().none { window -> texts(window).isNotEmpty() }

    /** What is on the screen that this computer cannot draw, or null. */
    fun missing(): String? {
        var web = false
        windows().forEach { shown(it) { view -> web = web || view is WebView } }
        return if (web) "a web page is on this screen, and is left blank" else null
    }

    /** Leaves every screen, so the next scene starts as from the home screen. */
    fun close() {
        while (open.isNotEmpty()) {
            val top = open.removeLast()
            if (open.isEmpty() || !top.get().isFinishing) runCatching { top.pause() }
            top.stop().destroy()
        }
        // Android closes an activity's sheets and menus with it. Left open here, one takes the next scene's first touch.
        val manager = app.getSystemService(WindowManager::class.java)
        WindowInspector.getGlobalWindowViews().forEach { runCatching { manager.removeViewImmediate(it) } }
        main.idleFor(FRAME)
        while (shadowOf(app).nextStartedActivity != null) Unit
    }

    private companion object {
        val FRAME: Duration = Duration.ofMillis(16)
        const val PAUSE_MS = 4L
        const val NANOS_PER_MS = 1_000_000
        const val QUIET_FRAMES = 40
        const val QUIET_MS = 300L
        // What a screen says a while after it opens, as PreviewBoard's own line of who waits elsewhere, 2 s in.
        val LATER: Duration = Duration.ofMillis(2_500)
        const val SETTLE_MS = 30_000L
        // The first screen, for which every class is still to be loaded: half a minute on a computer busy with other work.
        const val COLD_MS = 90_000L
        const val ANSWER_MS = 10_000L
        const val PRIME = 31
        const val TAP_FRAMES = 3
        // Past the half second Android waits before a touch is a long one.
        const val HOLD_FRAMES = 40
        const val SCROLL_FRAMES = 12
        const val SCROLL_FROM = 0.65f
        const val SCROLL_TO = 0.2f
        const val RANKS = 3
        const val WORDS = 40
    }
}
