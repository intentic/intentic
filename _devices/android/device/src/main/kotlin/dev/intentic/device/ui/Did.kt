package dev.intentic.device.ui

import android.content.Context
import dev.intentic.device.R
import dev.intentic.device.store.ActivityLog
import org.json.JSONArray
import org.json.JSONObject

/** The activity log in the person's words: what each call of the agent's was, what it was about, and how it went. */
object Did {
    /** What was called for, or what the owner did; a tool this app has no words for goes by its name. */
    fun what(context: Context, entry: ActivityLog.Entry): String {
        val tool = entry.tool ?: return entry.text
        return context.getString(WORDS[tool] ?: return tool)
    }

    /** How it went, where that is worth a word: null when it simply did. */
    fun outcome(entry: ActivityLog.Entry): String? = entry.text.takeIf { entry.tool != null && it != "ok" && it.isNotBlank() }

    /** What it was called with, for reading: "folder: Invoices · path: 2026/12.pdf". Null for a call with nothing to say. */
    fun about(args: String?): String? {
        val said = runCatching { JSONObject(args.orEmpty()) }.getOrNull() ?: return null
        return said.keys().asSequence()
            .map { key -> key to said.get(key) }
            .filter { (_, value) -> value != JSONObject.NULL && value.toString().isNotBlank() }
            .joinToString(" · ") { (key, value) -> "$key: ${if (value is JSONArray) value.join(", ") else value}" }
            .ifEmpty { null }
    }

    private val WORDS = mapOf(
        "list_dir" to R.string.device_tool_list_dir,
        "read_file" to R.string.device_tool_read_file,
        "write_file" to R.string.device_tool_write_file,
        "trash_file" to R.string.device_tool_trash_file,
        "notifications" to R.string.device_may_notifications,
        "describe" to R.string.device_tool_describe,
        "screenshot" to R.string.device_tool_screenshot,
        "open" to R.string.device_tool_open,
        "apps" to R.string.device_tool_apps,
        "ask_access" to R.string.device_tool_ask_access,
        "clipboard" to R.string.device_may_copy,
        "ui_elements" to R.string.device_tool_ui_elements,
        "ui_act" to R.string.device_tool_ui_act,
        "device" to R.string.device_tool_device,
        "install_app" to R.string.device_tool_install_app,
        "run_app" to R.string.device_tool_run_app,
        "app_logs" to R.string.device_tool_app_logs,
    )
}
