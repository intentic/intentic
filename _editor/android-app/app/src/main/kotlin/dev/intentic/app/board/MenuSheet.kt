package dev.intentic.app.board

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.app.NotificationManagerCompat
import dev.intentic.app.R
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.push.PushSupport
import dev.intentic.app.web.WebActivity

/**
 * The ⋮ menu: the web's phone Menu page and its account panel in one sheet. The signed-in address heads it, as words,
 * not a press; This phone says when notifications are off; Sandboxes switches, adds and lists every sandbox; then the
 * open sandbox's screens the app does not draw itself, in the shared WebView; then the account's own pages, the
 * community, and signing out.
 */
class MenuSheet(private val activity: Activity, private val pick: (SandboxRow) -> Unit, private val signOut: () -> Unit) {
    fun show(email: String?, sandboxes: List<SandboxRow>, open: SandboxRow?) {
        val sheet = Sheet(activity)
        email?.let(sheet::note)
        // While this phone shows the app no notifications, the web's phone menu says so first: an agent that needs the
        // person and cannot reach them is the one thing the app is for. Android's own page turns them on.
        if (PushSupport.configured && !NotificationManagerCompat.from(activity).areNotificationsEnabled()) {
            sheet.heading(activity.getString(R.string.shell_mobile_menu_phone))
            sheet.row(
                activity.getString(R.string.shell_push_menu_row_get_notified_agent_needs),
                R.drawable.ic_board_bolt,
                activity.getString(R.string.shell_push_menu_row_notifications_blocked_app),
                iconInk = R.color.accent,
                end = sheet.icon(R.drawable.ic_board_chevron),
            ) {
                activity.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName))
            }
        }
        sheet.heading(
            activity.getString(R.string.shared_sandboxes),
            sheet.ui.iconButton(R.drawable.ic_board_grid, activity.getString(R.string.home_open)) {
                sheet.dismiss()
                web("/home", activity.getString(R.string.home_open), sandbox = null)
            }.apply { setImageDrawable(sheet.ui.icon(R.drawable.ic_board_grid, R.color.muted)) },
        )
        SandboxSheet.rows(sheet, sandboxes, open?.id, activity, pick)
        if (open != null) {
            sheet.divider()
            sheet.heading(open.name)
            sheet.note(SandboxSheet.placement(activity, open))
            for (screen in SCREENS.filter { SandboxSheet.atLeast(open.role, it.floor) }) {
                val title = activity.getString(screen.label)
                sheet.row(title, end = sheet.icon(R.drawable.ic_board_chevron)) { web(screen.path, title, open.id) }
            }
        }
        sheet.divider()
        for ((label, path) in ACCOUNT) {
            val title = activity.getString(label)
            sheet.row(title, end = sheet.icon(R.drawable.ic_board_chevron)) { web(path, title, open?.id) }
        }
        sheet.row(activity.getString(R.string.community_row), end = sheet.icon(R.drawable.ic_board_external)) {
            CustomTabsIntent.Builder().build().launchUrl(activity, Uri.parse(COMMUNITY_DISCORD_URL))
        }
        sheet.row(activity.getString(R.string.shell_words_sign_out)) { signOut() }
        sheet.show()
    }

    private fun web(path: String, title: String, sandbox: String?) = WebActivity.open(activity, WebActivity.onSandbox(path, sandbox), title)

    /** A web screen of the open sandbox, from the tier its page asks for (the web's section tiles and hub). */
    private data class Screen(val label: Int, val path: String, val floor: String = "guest")

    private companion object {
        // _tools/constants COMMUNITY_DISCORD_URL.
        const val COMMUNITY_DISCORD_URL = "https://discord.gg/3veuzYp32T"

        // The paths the web's router answers from before frames (sandbox-contract app-routes/legacy.ts), with
        // `?sandbox=` naming the one open here.
        val SCREENS = listOf(
            Screen(R.string.shared_workspace, "/workspace"),
            Screen(R.string.sandbox_messages_view_title, "/messages"),
            Screen(R.string.run_view_title, "/ext/run", floor = "maintainer"),
            Screen(R.string.shared_terminal, "/terminal"),
            Screen(R.string.shared_sandbox_hub, "/sandbox"),
            Screen(R.string.shared_capabilities, "/capabilities"),
            Screen(R.string.sandbox_words_devices_section, "/devices"),
            Screen(R.string.shared_browsers, "/browsers"),
        )
        val ACCOUNT = listOf(
            R.string.shared_settings to "/settings",
            R.string.sandbox_words_recently_deleted to "/deleted-sandboxes",
        )
    }
}
