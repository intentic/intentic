package dev.intentic.device.rules

import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.view.Gravity
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import dev.intentic.device.Graph
import dev.intentic.device.ui.Ui
import java.time.ZoneId

/**
 * The whole screen, after an app was closed: which one, which rule, until when, and how to ask for more. It stands on the
 * home screen, never over the app, and every way out of it leads there. A reminder uses the same screen when notifications
 * are off, and then only gets out of the way.
 */
class ClosedActivity : AppCompatActivity() {
    private lateinit var ui: Ui
    private val observer: () -> Unit = { render() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ui = Ui(this)
        supportActionBar?.hide()
        // Without the bar the clock and battery stand on this screen's own background, light or dark as the phone is.
        val night = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars = !night
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() = leave()
            },
        )
        render()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        render()
    }

    override fun onStart() {
        super.onStart()
        Graph.changes.add(observer)
        render()
    }

    override fun onStop() {
        Graph.changes.remove(observer)
        super.onStop()
    }

    private fun render() {
        val content = ui.column().apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(ui.dp(24), ui.dp(96), ui.dp(24), ui.dp(24))
        }
        val reminder = intent.getStringExtra(EXTRA_TEXT)
        if (reminder != null) {
            content.addView(ui.title(intent.getStringExtra(EXTRA_TITLE).orEmpty()))
            content.addView(ui.body(reminder))
            content.addView(ui.button("Carry on") { finish() })
            RulesScreens.show(this, content)
            return
        }
        val pkg = intent.getStringExtra(EXTRA_PACKAGE).orEmpty()
        val closed = RulesRuntime.keeper.closed(pkg)
        if (closed == null) {
            content.addView(ui.title("${RulesRuntime.label(pkg)} is open again"))
            content.addView(ui.button("OK") { leave() })
            RulesScreens.show(this, content)
            return
        }
        val view = RulesRuntime.keeper.view()
        val words = RulesScreens.words()
        content.addView(ui.title("${closed.label} is closed"))
        if (closed.unheard) {
            content.addView(ui.body("The rule: ${words.sentence(closed.rule, null)}"))
            content.addView(ui.body("The service that counts this is off, so the app stays closed until it is on again."))
            RulesScreens.listening(this, ui, content, view)
        } else {
            content.addView(ui.body(Words.upper(Words.until(closed.until, System.currentTimeMillis(), ZoneId.systemDefault())) + "."))
        }
        val manager = view.manager?.takeIf { view.management == Management.ACCEPTED }
        val once = closed.rule.term as? Term.Once
        if (once != null) {
            once.why?.let { content.addView(ui.body(it)) }
            content.addView(ui.body("${words.closer(once, manager)} closed it."))
            RulesScreens.offer(this, ui, content, once.instead) { finish() }
        } else {
            if (!closed.unheard) {
                content.addView(ui.body("The rule: ${words.sentence(closed.rule, null)}"))
            }
            manager?.let { content.addView(ui.body("${Words.upper(it)} set it.")) }
        }
        content.addView(ui.button("Ask for more time") { RulesScreens.askTime(this, closed.rule) { leave() } })
        content.addView(ui.button("See all rules") { startActivity(Intent(this, RulesActivity::class.java)) })
        content.addView(ui.button("OK") { leave() })
        RulesScreens.show(this, content)
    }

    private fun leave() {
        startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        finish()
    }

    companion object {
        private const val EXTRA_PACKAGE = "package"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_TEXT = "text"

        fun intent(context: Context, pkg: String): Intent = base(context).putExtra(EXTRA_PACKAGE, pkg)

        fun reminder(context: Context, title: String, text: String): Intent = base(context).putExtra(EXTRA_TITLE, title).putExtra(EXTRA_TEXT, text)

        private fun base(context: Context): Intent = Intent(context, ClosedActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
    }
}
