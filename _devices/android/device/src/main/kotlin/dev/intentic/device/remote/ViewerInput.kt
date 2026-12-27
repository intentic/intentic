package dev.intentic.device.remote

import org.json.JSONObject
import kotlin.math.roundToInt

/**
 * One viewer's pointer and keyboard messages, turned into what they mean on a phone: the left button is the finger, the
 * right one Back and the middle one Home, and a wheel scrolls. Modifiers arrive as keys of their own, going down and up
 * as the hand does, so which ones are held is kept here.
 */
internal class ViewerInput(private val hands: RemoteHands, private val copied: (String) -> Unit) {
    private val held = mutableSetOf<String>()

    /** [across] and [down]: phone pixels to one picture pixel. */
    fun take(message: JSONObject, across: Double, down: Double) {
        fun x(): Int = (message.getDouble("x") * across).roundToInt()

        fun y(): Int = (message.getDouble("y") * down).roundToInt()
        when (message.getString("type")) {
            "mouse" -> mouse(message, x(), y())
            "scroll" -> hands.scroll(x(), y(), message.getDouble("dx") * across, message.getDouble("dy") * down)
            "key" -> key(message)
            "text" -> hands.text(message.getString("text"))
            "clipboard" -> message.getJSONObject("content").optString("text").takeIf { it.isNotEmpty() }?.let(hands::clipboard)
            "releaseAll" -> release()
        }
    }

    fun release() {
        held.clear()
        hands.release()
    }

    private fun mouse(message: JSONObject, x: Int, y: Int) {
        val button = message.optInt("button", LEFT)
        when (message.getString("action")) {
            "down" -> when (button) {
                LEFT -> hands.finger(Press.DOWN, x, y)
                MIDDLE -> press(KeyPress(PhoneKeys.HOME))
                RIGHT, SIDE_BACK -> press(KeyPress(PhoneKeys.BACK))
            }
            "move" -> if (message.optInt("buttons", 0) and LEFT_HELD != 0) hands.finger(Press.MOVE, x, y)
            "up" -> if (button == LEFT) hands.finger(Press.UP, x, y)
        }
    }

    private fun key(message: JSONObject) {
        val name = message.getString("key")
        val goesUp = message.optString("action", "press") == "up"
        if (name in MODIFIERS) {
            if (goesUp) held -= name else held += name
        } else if (!goesUp) {
            fun with(modifier: String, field: String): Boolean = modifier in held || message.optBoolean(field, false)
            press(KeyPress(name, with("Control", "ctrl"), with("Shift", "shift"), with("Alt", "alt")))
        }
    }

    private fun press(key: KeyPress) = hands.key(key, copied)

    private companion object {
        const val LEFT = 0
        const val MIDDLE = 1
        const val RIGHT = 2
        const val SIDE_BACK = 3
        const val LEFT_HELD = 1
        val MODIFIERS = setOf("Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock", "NumLock", "Fn")
    }
}
