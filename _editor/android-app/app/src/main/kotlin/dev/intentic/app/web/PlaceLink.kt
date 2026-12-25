package dev.intentic.app.web

import android.content.Intent

/**
 * Where one of this app's own notifications leads when it is about no conversation: a page of its sandbox (a computer
 * gone, a full disk, an automation to approve), or, with no page, that sandbox's board. It rides as the intent's extras
 * to MainActivity, which opens it once someone is signed in, as it does an [AgentLink].
 */
data class PlaceLink(val sandbox: String?, val path: String?) {
    fun into(intent: Intent) {
        intent.putExtra(SANDBOX, sandbox?.ifEmpty { null })
        intent.putExtra(PATH, path)
    }

    companion object {
        private const val SANDBOX = "dev.intentic.app.place.sandbox"
        private const val PATH = "dev.intentic.app.place.path"

        /** The place [intent] carries, or null when it carries none. The path is read again: anyone may start MainActivity. */
        fun of(intent: Intent): PlaceLink? {
            if (!intent.hasExtra(SANDBOX)) return null
            return PlaceLink(intent.getStringExtra(SANDBOX), pathOf(intent.getStringExtra(PATH)))
        }

        /**
         * The page an in-app path of the daemon's names (`/s/<sandbox>/settings`, or `/sandbox` from before frames), in the
         * form this app keeps its places in, its sandbox left out ([WebActivity.onSandbox] says it). Null for what the app
         * draws itself (the root, the board, the menu) and for anything that is no path.
         */
        fun pathOf(url: String?): String? {
            if (url == null || !url.startsWith('/') || url.startsWith("//") || '\\' in url) return null
            val end = url.indexOfFirst { it == '?' || it == '#' }.let { if (it < 0) url.length else it }
            val segments = url.substring(0, end).split('/').filter(String::isNotEmpty)
            val (sandbox, parts) = framedPath(segments)
            val first = parts.firstOrNull() ?: return null
            if (parts.size == 1 && first in OWN) return null
            val page = if (sandbox == null) first else FORMER[first] ?: first
            return "/" + (listOf(page) + parts.drop(1)).joinToString("/") + url.substring(end)
        }

        // Drawn by the app: opening the sandbox shows them.
        private val OWN = setOf("agents", "menu")

        // The two pages whose name inside a frame is not the one from before frames (sandbox-contract app-routes/legacy.ts).
        private val FORMER = mapOf("settings" to "sandbox", "account" to "settings")
    }
}
