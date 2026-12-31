package dev.intentic.app.recovery

/**
 * An Intentic OS disk's recovery key, as the PC shows it beside its QR code and asks for it when it cannot unlock its disk:
 * five groups of five capitals from sixteen letters, the fifth letter of each group a check on its four and its place. The
 * PC's own rules are `_hosts/os/base/disk/recovery_key.blood` (`key_in_groups`, `group_is_right`); this is the same
 * arithmetic, so a group the phone holds is one the PC takes. [letters] are the 25 capitals, no dashes; [pc] what the PC
 * calls itself, which it may have cut short, or null.
 */
data class RecoveryKey(val letters: String, val pc: String?) {
    /** The five groups, in the order the PC asks for them. */
    val groups: List<String> get() = letters.chunked(SIZE)

    override fun toString(): String = "RecoveryKey(${pc ?: "unnamed"})"

    companion object {
        /** The sixteen letters, by what each stands for: none is somewhere else on a QWERTZ or AZERTY keyboard, and none is a digit. */
        const val LETTERS = "CBDEFGHIJKLNRTUV"
        const val GROUPS = 5
        const val SIZE = 5

        /** The first group of [letters] (25 capitals) that does not agree with its check, from 1; null when all do. */
        fun wrongGroup(letters: String): Int? = (0 until GROUPS).firstOrNull { !groupIsRight(letters.substring(it * SIZE, it * SIZE + SIZE), it) }?.plus(1)

        /** Whether five capitals are group [g] (from 0) of some key. */
        fun groupIsRight(five: String, g: Int): Boolean {
            if (five.length != SIZE) return false
            val values = five.map { LETTERS.indexOf(it) }
            if (values.any { it < 0 }) return false
            return check(g, values.take(4)) == values[4]
        }

        // Group g's place and its four letters, each times another number, in the field of 16.
        private fun check(g: Int, four: List<Int>): Int {
            var check = g + 1
            WEIGHTS.forEachIndexed { index, weight -> check = check xor times16(weight, four[index]) }
            return check
        }

        // Multiplies in GF(16), with x⁴ + x + 1.
        private fun times16(a: Int, b: Int): Int {
            var result = 0
            var x = a
            var y = b
            repeat(4) {
                if (y and 1 == 1) result = result xor x
                y = y shr 1
                x = x shl 1
                if (x and 16 != 0) x = x xor 0x13
            }
            return result
        }

        private val WEIGHTS = intArrayOf(2, 4, 8, 3)
    }
}
