package dev.intentic.app.board

import android.content.Context
import androidx.core.content.edit
import dev.intentic.app.core.CardGroup

/**
 * Which of a lane's groups are folded, on this phone (`laneGroups.ts`): what goes by itself is open until it is folded, and
 * the routines, which ask nothing, are folded until they are opened. The drafts fold too, and are open until they are.
 */
class Folds(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("folds", Context.MODE_PRIVATE)

    var shut: Set<CardGroup> = CardGroup.entries.filterTo(HashSet()) { prefs.getBoolean(it.name, it == CardGroup.Routines) }
        private set

    var drafts: Boolean = prefs.getBoolean(DRAFTS, false)
        private set

    fun toggleDrafts() {
        drafts = !drafts
        prefs.edit { putBoolean(DRAFTS, drafts) }
    }

    fun toggle(group: CardGroup) {
        val fold = group !in shut
        shut = if (fold) shut + group else shut - group
        prefs.edit { putBoolean(group.name, fold) }
    }

    private companion object {
        const val DRAFTS = "Drafts"
    }
}
