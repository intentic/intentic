package dev.intentic.device.rules

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Switch
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import dev.intentic.device.Graph
import dev.intentic.device.ui.Ui

/**
 * Everything the rules are, to the person who carries the phone. While somebody asks to manage it, this is where they read
 * the whole of it and answer; afterwards it is the full list of what holds, what is reported, what was given, and how the
 * phone is let go. It shows nothing the sandbox's own page does not, and leaves out nothing it does.
 */
class RulesActivity : AppCompatActivity() {
    private lateinit var ui: Ui
    private lateinit var content: LinearLayout
    private val observer: () -> Unit = { render() }

    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (!granted) {
            RulesScreens.openNotificationSettings(this)
        }
        render()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = "Rules on this phone"
        ui = Ui(this)
        content = ui.column().apply { setPadding(ui.dp(16), ui.dp(8), ui.dp(16), ui.dp(32)) }
        RulesScreens.show(this, content)
    }

    override fun onStart() {
        super.onStart()
        Graph.changes.add(observer)
    }

    override fun onResume() {
        super.onResume()
        render()
    }

    override fun onStop() {
        Graph.changes.remove(observer)
        super.onStop()
    }

    private fun render() {
        content.removeAllViews()
        val view = RulesRuntime.keeper.view()
        val offered = view.offered
        when {
            view.management == Management.PENDING && offered != null -> asked(view, offered)
            view.management == Management.ACCEPTED || view.policy?.empty == false -> held(view, view.policy)
            else -> {
                content.addView(ui.title("No rules"))
                content.addView(ui.body("Nothing on this phone is held to a rule, and nothing about it is reported."))
                if (view.management == Management.DECLINED) {
                    content.addView(ui.body("Nobody manages this phone. If your sandbox asks again, you are asked again here.", muted = true))
                }
                giveUpOwnership(view)
                reported()
            }
        }
    }

    // --- being asked -------------------------------------------------------------------------------------------------------

    private fun asked(view: RulesView, policy: Policy) {
        val manager = view.manager.orEmpty()
        content.addView(ui.title("${Words.upper(manager)} asks to manage this phone"))
        content.addView(
            ui.body(
                "If you accept, $manager sets this phone's rules and can change them later. You are told each time they do, and you can always read all of it here. " +
                    "You cannot switch the rules off, unpair this phone or pair it with another sandbox. ${Words.upper(manager)} can release this phone from their sandbox, and anyone who has the recovery code can release it here.",
            ),
        )
        rules(view, policy, "What this phone would be held to", asking = true)
        reports(policy, "What $manager would be told", asking = true)
        content.addView(ui.heading("How the rules would hold"))
        if (view.owner) {
            content.addView(ui.body("This app is the owner of this phone, so Android itself keeps an app closed while a rule says so. For as long as you are managed, this phone also:"))
            LOCKED.forEach { content.addView(ui.body("• $it")) }
        } else {
            content.addView(ui.body("When you open an app that is closed, you are sent to the home screen and shown which rule closed it. Android lets you switch that off in its settings; if you do, $manager is told."))
        }
        content.addView(ui.heading("What stays yours"))
        content.addView(ui.body("Calls, emergency calls, the home screen, the keyboard and Android's settings are never closed. The rules do not show anybody your screen or what you type. Pausing your agent still works, and does not pause the rules."))
        content.addView(ui.heading("Your answer"))
        if (RulesRuntime.notifier.visible()) {
            content.addView(ui.button("Accept: $manager manages this phone") { confirm(manager, policy.revision) })
        } else {
            content.addView(ui.action("This phone shows a notice for as long as it is managed, so notifications have to be allowed before you can accept.", "Allow") {
                if (Build.VERSION.SDK_INT >= 33) askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS) else RulesScreens.openNotificationSettings(this)
            })
        }
        content.addView(ui.button("Decline: nothing changes") { RulesRuntime.onWorker { RulesRuntime.keeper.decline() } })
    }

    private fun confirm(manager: String, shown: Long) {
        AlertDialog.Builder(this)
            .setTitle("Let $manager manage this phone?")
            .setMessage("Only $manager, or somebody with the recovery code, can undo this.")
            .setPositiveButton("Accept") { _, _ ->
                RulesRuntime.onWorker {
                    if (RulesRuntime.keeper.accept(shown)) {
                        RulesRuntime.look()
                    } else {
                        runOnUiThread { Toast.makeText(this, "${Words.upper(manager)} changed what they ask for. Read it again before you accept.", Toast.LENGTH_LONG).show() }
                    }
                }
            }
            .setNegativeButton("Not yet", null)
            .show()
    }

    // --- what holds ----------------------------------------------------------------------------------------------------------

    private fun held(view: RulesView, policy: Policy?) {
        val managed = view.management == Management.ACCEPTED
        content.addView(ui.title(if (managed) "Managed by ${view.manager}" else "Rules on this phone"))
        if (managed) {
            content.addView(ui.body("${Words.upper(view.manager.orEmpty())} sets these rules. Pausing your agent does not pause them."))
        } else {
            content.addView(ui.body("These came from your sandbox. Nobody manages this phone, so they are yours to switch off."))
            content.addView(
                Switch(this).apply {
                    text = "Hold this phone to these rules, and report what they say"
                    isChecked = !view.switchedOff
                    setOnCheckedChangeListener { _, on -> RulesRuntime.onWorker { RulesRuntime.keeper.switchOff(!on) } }
                },
            )
        }
        if (!view.switchedOff) {
            RulesScreens.listening(this, ui, content, view)
        }
        if (policy == null) {
            content.addView(ui.body("This version of the app cannot read the rules it was sent, so none of them holds and nothing is reported by them. Updating the app may help. What follows still holds."))
        } else {
            rules(view, policy, "What this phone is held to", asking = false)
            reports(policy, if (managed) "What ${view.manager} is told" else "What your sandbox is told", asking = false)
        }
        reported()
        if (managed) {
            content.addView(ui.heading("How the rules hold"))
            if (view.owner) {
                content.addView(ui.body("Android keeps an app closed while a rule says so. This phone also:"))
                LOCKED.forEach { content.addView(ui.body("• $it")) }
            } else {
                content.addView(ui.body("When you open an app that is closed, you are sent to the home screen. ${Words.upper(view.manager.orEmpty())} is told if that stops working."))
            }
            content.addView(ui.heading("Release this phone"))
            content.addView(ui.body("With the recovery code this phone lets go of everything at once: every app opens, nothing is refused any more, and ${view.manager} no longer sets its rules. It works without a network. ${Words.upper(view.manager.orEmpty())} can read the code in their sandbox."))
            content.addView(ui.button("Release this phone") { askCode() })
        } else {
            giveUpOwnership(view)
        }
    }

    private fun rules(view: RulesView, policy: Policy, heading: String, asking: Boolean) {
        val words = RulesScreens.words()
        val told = if (policy.managed) policy.manager else null
        val now = System.currentTimeMillis()
        val zone = java.time.ZoneId.systemDefault()
        content.addView(ui.heading(heading))
        val rules = policy.rules.filter { it.enabled }
        if (rules.isEmpty()) {
            content.addView(ui.body("No rules."))
        }
        for (rule in rules) {
            val sentence = words.sentence(rule, told)
            content.addView(ui.body(rule.name?.let { "$it. $sentence" } ?: sentence))
            if (asking || view.switchedOff) {
                continue
            }
            val lifted = view.lifted[rule.id]
            val closure = view.closures.firstOrNull { it.rule.id == rule.id }
            val state = listOfNotNull(
                (rule.term as? Term.Limit)?.let { "Used today: ${Words.minutes((view.used[rule.id] ?: 0).toInt() / 60_000)} of ${Words.minutes(it.minutes)}." },
                lifted?.let { "More time was given: this rule does not hold ${Words.until(it.until, now, zone)}.${it.why?.let { why -> " $why" }.orEmpty()}" },
                closure?.let { if (it.unheard) "Closed until the listening service is on again." else "Closed now, ${Words.until(it.until, now, zone)}." },
                view.asked[rule.id]?.let { "You asked for more time at ${Words.time(java.time.Instant.ofEpochMilli(it).atZone(zone).toLocalTime())}." },
            ).joinToString(" ")
            if (state.isNotEmpty()) {
                content.addView(ui.body(state, muted = true))
            }
            if (rule.act == Act.STOP) {
                content.addView(ui.button("Ask for more time") { RulesScreens.askTime(this, rule) })
            }
        }
        for (name in policy.unknown) {
            content.addView(ui.body("\"$name\" is a rule this version of the app does not know, so it does not hold. Updating the app may help.", muted = true))
        }
        content.addView(ui.body("Calls, emergency calls, the home screen, the keyboard and Android's settings are never closed by any rule.", muted = true))
    }

    private fun reports(policy: Policy, heading: String, asking: Boolean) {
        content.addView(ui.heading(heading))
        val lines = RulesScreens.words().reports(policy)
        if (lines.isEmpty()) {
            content.addView(ui.body("Nothing."))
        }
        lines.forEach { content.addView(ui.body("• $it")) }
        if (!asking && policy.report.notices != null && !RulesScreens.noticesConnected()) {
            content.addView(ui.action("Watching for phrases needs notification access, which is off, so no notification is compared.", "Open settings") { RulesScreens.openNoticeAccess(this) })
        }
    }

    private fun reported() {
        content.addView(ui.heading("What was reported"))
        val recent = RulesRuntime.keeper.log.shown(3)
        if (recent.isEmpty()) {
            content.addView(ui.body("Nothing yet."))
            return
        }
        recent.forEach { content.addView(ui.body(ReportedActivity.line(it), muted = true)) }
        content.addView(ui.button("See everything reported") { startActivity(Intent(this, ReportedActivity::class.java)) })
    }

    // Set up as the owner and then never used, or declined: the phone's user should not need a computer to undo that.
    private fun giveUpOwnership(view: RulesView) {
        if (!view.owner || view.management == Management.PENDING) {
            return
        }
        content.addView(ui.heading("Owner of this phone"))
        content.addView(ui.action("Android was told this app owns this phone. It uses that for nothing while nobody manages the phone.", "Give it up") { RulesRuntime.giveUpOwnership() })
    }

    // --- letting go ------------------------------------------------------------------------------------------------------------

    private fun askCode() {
        val typed = EditText(this).apply {
            hint = "Recovery code"
            inputType = InputType.TYPE_CLASS_NUMBER
        }
        val box = ui.column().apply {
            setPadding(ui.dp(24), ui.dp(8), ui.dp(24), 0)
            addView(typed)
        }
        AlertDialog.Builder(this)
            .setTitle("Release this phone")
            .setView(box)
            .setPositiveButton("Release") { _, _ -> release(typed.text.toString()) }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun release(code: String) {
        val checking = AlertDialog.Builder(this).setMessage("Checking the code...").setCancelable(false).show()
        Thread({
            val outcome = RulesRuntime.keeper.release(code)
            runOnUiThread {
                checking.dismiss()
                val text = when (outcome) {
                    RulesKeeper.Release.Done -> "This phone is released. Nothing is closed or refused any more, and nobody manages it."
                    RulesKeeper.Release.Wrong -> "That is not this phone's recovery code."
                    RulesKeeper.Release.NotManaged -> "Nobody manages this phone, so there is nothing to release."
                    is RulesKeeper.Release.Wait -> "Too many wrong codes. Try again in ${Words.minutes(((outcome.ms + 59_999) / 60_000).toInt())}."
                }
                if (!isFinishing) {
                    AlertDialog.Builder(this).setMessage(text).setPositiveButton("OK", null).show()
                }
                render()
            }
        }, "intentic-release").start()
    }

    private companion object {
        /** In plain words, what [DeviceOwner.lock] does. */
        val LOCKED = listOf(
            "keeps this app installed and running,",
            "keeps the clock and time zone automatic,",
            "refuses starting in safe mode, adding another user, and resetting the phone from Settings.",
        )
    }
}
