package dev.intentic.device.remote

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.accessibilityservice.InputMethod
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.text.InputType
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import android.view.inputmethod.EditorInfo
import androidx.annotation.RequiresApi

/**
 * Typing into the field that has the cursor. From Android 13 the touch service may write there as a keyboard does, beside the
 * phone's own; before it, or where a field takes no such writing, the field's text is replaced whole.
 */
internal class Keyboard(private val service: () -> AccessibilityService?) {
    /** Asked for only while somebody who may type is here: an accessibility service need not hold a keyboard's place otherwise. */
    fun attach(on: Boolean) {
        val held = service()?.takeIf { Build.VERSION.SDK_INT >= 33 } ?: return
        val info = held.serviceInfo ?: return
        val flag = AccessibilityServiceInfo.FLAG_INPUT_METHOD_EDITOR
        val flags = if (on) info.flags or flag else info.flags and flag.inv()
        if (flags != info.flags) {
            held.serviceInfo = info.apply { this.flags = flags }
        }
    }

    fun type(text: String) {
        if (Build.VERSION.SDK_INT >= 33) {
            connection()?.let { return it.commitText(text, 1, null) }
        }
        replace { value, from, to -> value.replaceRange(from, to, text) to from + text.length }
    }

    /** A key that is no character of its own. False where nothing took it. */
    fun press(press: KeyPress, copied: (String) -> Unit): Boolean {
        if (press.ctrl && !press.alt) {
            MENU[press.key.lowercase()]?.let { return menu(it, copied) }
        }
        if (Build.VERSION.SDK_INT >= 33) {
            connection()?.let { return into(it, press) }
        }
        when (press.key) {
            "Backspace" -> replace { value, from, to -> (if (from < to) value.removeRange(from, to) else value.removeRange(before(value, from), from)) to if (from < to) from else before(value, from) }
            "Delete" -> replace { value, from, to -> (if (from < to) value.removeRange(from, to) else value.removeRange(from, after(value, from))) to from }
            "Enter" -> if (Build.VERSION.SDK_INT >= 30) focused()?.performAction(AccessibilityAction.ACTION_IME_ENTER.id)
            else -> return false
        }
        return true
    }

    @RequiresApi(33)
    private fun into(connection: InputMethod.AccessibilityInputConnection, press: KeyPress): Boolean {
        if (press.key == "Enter" && !press.shift) {
            val action = action()
            if (action != null) {
                connection.performEditorAction(action)
                return true
            }
        }
        val code = CODES[press.key] ?: letter(press) ?: return false
        val meta = (if (press.ctrl) KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON else 0) or
            (if (press.shift) KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON else 0) or
            (if (press.alt) KeyEvent.META_ALT_ON or KeyEvent.META_ALT_LEFT_ON else 0)
        val at = SystemClock.uptimeMillis()
        for (way in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
            connection.sendKeyEvent(KeyEvent(at, at, way, code, 0, meta, KeyCharacterMap.VIRTUAL_KEYBOARD, 0, KeyEvent.FLAG_SOFT_KEYBOARD))
        }
        return true
    }

    /** What the field's own Enter does (search, send, next), or null where it is a new line. */
    @RequiresApi(33)
    private fun action(): Int? {
        val field = method()?.currentInputEditorInfo ?: return null
        val action = field.imeOptions and EditorInfo.IME_MASK_ACTION
        val isLines = field.inputType and InputType.TYPE_MASK_CLASS == InputType.TYPE_CLASS_TEXT && field.inputType and InputType.TYPE_TEXT_FLAG_MULTI_LINE != 0
        val none = action == EditorInfo.IME_ACTION_NONE || action == EditorInfo.IME_ACTION_UNSPECIFIED || field.imeOptions and EditorInfo.IME_FLAG_NO_ENTER_ACTION != 0
        return if (none || (isLines && field.imeOptions and EditorInfo.IME_FLAG_NO_ENTER_ACTION != 0)) null else action
    }

    private fun menu(action: Int, copied: (String) -> Unit): Boolean {
        if (Build.VERSION.SDK_INT >= 33) {
            val connection = connection()
            if (connection != null) {
                val chosen = if (action == android.R.id.copy || action == android.R.id.cut) selection(connection) else null
                connection.performContextMenuAction(action)
                chosen?.let(copied)
                return true
            }
        }
        val node = focused() ?: return false
        when (action) {
            android.R.id.copy, android.R.id.cut -> {
                chosen(node)?.let(copied)
                node.performAction(if (action == android.R.id.copy) AccessibilityNodeInfo.ACTION_COPY else AccessibilityNodeInfo.ACTION_CUT)
            }
            android.R.id.paste -> node.performAction(AccessibilityNodeInfo.ACTION_PASTE)
            android.R.id.selectAll -> select(node, 0, node.text?.length ?: 0)
            else -> return false
        }
        return true
    }

    @RequiresApi(33)
    private fun selection(connection: InputMethod.AccessibilityInputConnection): String? {
        val around = connection.getSurroundingText(MOST_COPIED, MOST_COPIED, 0) ?: return null
        val from = minOf(around.selectionStart, around.selectionEnd)
        val to = maxOf(around.selectionStart, around.selectionEnd)
        return if (from in 0 until to && to <= around.text.length) around.text.subSequence(from, to).toString() else null
    }

    @RequiresApi(33)
    private fun method(): InputMethod? = service()?.inputMethod?.takeIf { it.currentInputStarted }

    @RequiresApi(33)
    private fun connection(): InputMethod.AccessibilityInputConnection? = method()?.currentInputConnection

    private fun letter(press: KeyPress): Int? =
        press.key.singleOrNull()?.takeIf { press.ctrl }?.uppercaseChar()?.let { if (it in 'A'..'Z') KeyEvent.KEYCODE_A + (it - 'A') else null }

    // --- a field written whole ----------------------------------------------------------------------------------------

    private fun focused(): AccessibilityNodeInfo? = service()?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable }

    private fun chosen(node: AccessibilityNodeInfo): String? {
        val from = minOf(node.textSelectionStart, node.textSelectionEnd)
        val to = maxOf(node.textSelectionStart, node.textSelectionEnd)
        val text = node.text ?: return null
        return if (node.isPassword || from !in 0 until to || to > text.length) null else text.subSequence(from, to).toString()
    }

    private fun replace(change: (value: String, from: Int, to: Int) -> Pair<String, Int>) {
        // A password reads as dots, so written back whole it would become them.
        val node = focused()?.takeIf { !it.isPassword } ?: return
        val value = if (node.isShowingHintText) "" else node.text?.toString().orEmpty()
        val ends = listOf(node.textSelectionStart, node.textSelectionEnd).map { if (it in 0..value.length) it else value.length }
        val (next, cursor) = change(value, ends.min(), ends.max())
        node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, next) })
        select(node, cursor, cursor)
    }

    private fun select(node: AccessibilityNodeInfo, from: Int, to: Int) {
        node.performAction(
            AccessibilityNodeInfo.ACTION_SET_SELECTION,
            Bundle().apply {
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, from)
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, to)
            },
        )
    }

    // A character outside the basic plane is two of Java's.
    private fun before(value: String, at: Int): Int = if (at <= 0) 0 else value.offsetByCodePoints(at, -1)

    private fun after(value: String, at: Int): Int = if (at >= value.length) at else value.offsetByCodePoints(at, 1)

    private companion object {
        const val MOST_COPIED = 50_000

        val MENU = mapOf("a" to android.R.id.selectAll, "c" to android.R.id.copy, "x" to android.R.id.cut, "v" to android.R.id.paste, "z" to android.R.id.undo)

        val CODES = mapOf(
            "Backspace" to KeyEvent.KEYCODE_DEL,
            "Delete" to KeyEvent.KEYCODE_FORWARD_DEL,
            "Enter" to KeyEvent.KEYCODE_ENTER,
            "Tab" to KeyEvent.KEYCODE_TAB,
            "ArrowUp" to KeyEvent.KEYCODE_DPAD_UP,
            "ArrowDown" to KeyEvent.KEYCODE_DPAD_DOWN,
            "ArrowLeft" to KeyEvent.KEYCODE_DPAD_LEFT,
            "ArrowRight" to KeyEvent.KEYCODE_DPAD_RIGHT,
            "Home" to KeyEvent.KEYCODE_MOVE_HOME,
            "End" to KeyEvent.KEYCODE_MOVE_END,
            "PageUp" to KeyEvent.KEYCODE_PAGE_UP,
            "PageDown" to KeyEvent.KEYCODE_PAGE_DOWN,
        )
    }
}
