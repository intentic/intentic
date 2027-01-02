package dev.intentic.device.rules

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.text.InputType
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import dev.intentic.device.Graph
import dev.intentic.device.control.R
import dev.intentic.device.ui.AccessRows
import dev.intentic.device.ui.Ui

/** The parts of the rules' screens that more than one of them shows. */
object RulesScreens {
    fun words(): Words = Words(RulesRuntime::label)

    /** What opens [instead], or null when this phone has nothing that does. */
    fun opening(context: Context, instead: Instead): Intent? {
        val open = when {
            instead.url != null -> Intent(Intent.ACTION_VIEW, Uri.parse(instead.url)).addCategory(Intent.CATEGORY_BROWSABLE)
            else -> context.packageManager.getLaunchIntentForPackage(instead.app.orEmpty())
        }
        return open?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    /** The button that offers something else to do. Nothing is shown when it could not be opened. */
    fun offer(activity: Activity, ui: Ui, content: LinearLayout, instead: Instead?, done: () -> Unit = {}) {
        val open = instead?.let { opening(activity, it) } ?: return
        content.addView(
            ui.button(instead.label) {
                try {
                    activity.startActivity(open)
                    done()
                } catch (none: ActivityNotFoundException) {
                    Toast.makeText(activity, "Nothing on this phone opens that.", Toast.LENGTH_LONG).show()
                }
            },
        )
    }

    /** The rules on the app's main screen: one line that says where the phone stands, and the way to all of it. */
    fun section(activity: Activity, ui: Ui, content: LinearLayout) {
        val summary = RulesRuntime.keeper.sectionSummary()
        val count = summary.enabledRules
        val rules = if (count == 1) "1 rule" else "$count rules"
        val open = { activity.startActivity(Intent(activity, RulesActivity::class.java)) }
        val text = when {
            summary.management == Management.PENDING -> null
            summary.management == Management.ACCEPTED && !summary.hasPolicy -> "Managed by ${summary.manager}, with rules this version of the app cannot read"
            summary.management == Management.ACCEPTED -> "Managed by ${summary.manager}: $rules"
            !summary.hasPolicy || summary.policyEmpty -> return
            summary.switchedOff -> "$rules from your sandbox, switched off"
            else -> "$rules from your sandbox"
        }
        content.addView(ui.heading("Rules on this phone"))
        content.addView(
            if (text == null) {
                ui.ask("${Words.upper(summary.manager.orEmpty())} asks to manage this phone", "Nothing changes until you answer.", ui.button("Read and answer", onClick = open))
            } else {
                ui.group(listOf(ui.row(text, press = open)))
            },
        )
        if (summary.management != Management.PENDING && !summary.switchedOff) {
            listening(activity, ui, content, summary.listening, summary.owner, summary.management, onlyWhenOff = true)
        }
    }

    /** Whether anything hears which app is in front, and the way to switch it on. */
    fun listening(activity: Activity, ui: Ui, content: LinearLayout, view: RulesView, onlyWhenOff: Boolean = false) =
        listening(activity, ui, content, view.listening, view.owner, view.management, onlyWhenOff)

    private fun listening(
        activity: Activity,
        ui: Ui,
        content: LinearLayout,
        listening: Boolean,
        owner: Boolean,
        management: Management,
        onlyWhenOff: Boolean = false,
    ) {
        if (listening) {
            if (!onlyWhenOff) {
                content.addView(ui.body("Listening service: on. It hears which app is in front and when you scroll, tap and type, to count minutes. It cannot see your screen and never takes in what you read or type."))
            }
            return
        }
        val closed = if (owner && management == Management.ACCEPTED) "apps with a daily limit or a scrolling rule stay closed" else "this phone's rules do not hold"
        val text = if (RulesRuntime.listeningSwitchedOn()) {
            "Listening service: switched on, waiting for Android to start it."
        } else {
            "Listening service: off. Switch on \"${activity.getString(R.string.listen_service_label)}\" in Settings, Accessibility. Until it is on, $closed."
        }
        content.addView(ui.action(text, "Open settings") { activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) })
        AccessRows.restrictedSettings(activity, ui, content)
    }

    /** How much longer, and why: what the sandbox is asked, in the person's own words. */
    fun askTime(activity: Activity, rule: Rule, done: () -> Unit = {}) {
        val ui = Ui(activity)
        val content = ui.column().apply { setPadding(ui.dp(24), ui.dp(8), ui.dp(24), 0) }
        val choices = RadioGroup(activity)
        for (minutes in CHOICES) {
            choices.addView(RadioButton(activity).apply { text = Words.minutes(minutes); id = minutes })
        }
        choices.check(CHOICES.first())
        val why = EditText(activity).apply {
            hint = "Why (you may leave this empty)"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        }
        content.addView(choices)
        content.addView(why)
        AlertDialog.Builder(activity)
            .setTitle("More time for \"${words().name(rule)}\"")
            .setView(content)
            .setPositiveButton("Ask") { _, _ ->
                val minutes = choices.checkedRadioButtonId
                val reason = why.text.toString()
                RulesRuntime.onWorker { RulesRuntime.keeper.askTime(rule.id, minutes, reason) }
                Toast.makeText(activity, "Asked. You are told here when there is an answer.", Toast.LENGTH_LONG).show()
                done()
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    /** [content] in a scroll view that keeps clear of the system bars. */
    fun show(activity: Activity, content: LinearLayout) {
        val scroll = ScrollView(activity).apply { addView(content) }
        activity.setContentView(scroll)
        ViewCompat.setOnApplyWindowInsetsListener(scroll) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
    }

    fun openNotificationSettings(activity: Activity) {
        activity.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName))
    }

    fun openNoticeAccess(activity: Activity) = activity.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))

    fun noticesConnected(): Boolean = Graph.notices.connected

    private val CHOICES = listOf(15, 30, 60)
}
