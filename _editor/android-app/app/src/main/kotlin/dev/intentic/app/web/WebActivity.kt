package dev.intentic.app.web

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.Lifecycle
import dev.intentic.app.R
import dev.intentic.app.shell.Spot
import dev.intentic.app.shell.pastFirst
import dev.intentic.app.shell.placeName
import dev.intentic.app.shell.Overhead
import dev.intentic.app.ui.Looks
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.fitKeyboard
import dev.intentic.app.ui.padForBars

/**
 * A screen the app does not draw: the shared WebView ([WebHost]) under a bar with its name, which goes for a page that
 * draws a whole bar itself (an open file). Back steps back inside the page while it has somewhere to go, and closes this
 * screen when it has not. Several of these can be open at once (a conversation opened from one, Changes opened from
 * that): the WebView is in the one in front, and moves back when an earlier one is shown again, to the route it last
 * showed.
 */
class WebActivity : ComponentActivity(), WebScreen {
    private lateinit var ui: Ui
    private lateinit var title: TextView
    private lateinit var holder: FrameLayout
    private var madeIn = 0
    private lateinit var barRow: LinearLayout
    // Where the page is, and whether that is past the page this screen was opened on (shell/Shell.kt `Spot`).
    private lateinit var spot: Spot
    private lateinit var first: String
    private var keptDeep = false
    private var canGoBack = false
    // The word this screen was opened under, and what the page has called itself since: its head's name, and its route's.
    private var pressed = ""
    private var head = ""
    private var routeTitle = ""
    private var chosen: ValueCallback<Array<Uri>>? = null

    private val picker = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        chosen?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
        chosen = null
    }

    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        Looks.apply(this, base.resources.configuration)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        madeIn = Looks.generation
        ui = Ui(this)
        first = intent.getStringExtra(PATH).orEmpty()
        spot = Spot(savedInstanceState?.getString(SHOWN) ?: first, savedInstanceState?.getBoolean(DEEP) ?: false)
        keptDeep = spot.deep
        pressed = intent.getStringExtra(TITLE).orEmpty()
        head = savedInstanceState?.getString(NAMED).orEmpty()
        holder = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f)
            padForBars(top = false)
        }
        ui.ground(this)
        setContentView(FrameLayout(this).apply {
            fitKeyboard()
            addView(Overhead(this@WebActivity, ui).apply { show(ui.column(bar(), holder)) })
        })
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = stepBack()
        })
        // A screen made again (a rotation, a new look) finds the page where it was; a new one sends it to its route.
        val page = attach()
        if (savedInstanceState == null) show() else page.requestFocus()
    }

    override fun onResume() {
        super.onResume()
        Looks.refresh(this, madeIn)
        if (WebHost.screen !== this) {
            attach()
            show()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(SHOWN, spot.at)
        outState.putBoolean(DEEP, spot.deep)
        outState.putString(NAMED, name())
    }

    override fun onDestroy() {
        chosen?.onReceiveValue(null)
        WebHost.detach(this)
        super.onDestroy()
    }

    override val activity: ComponentActivity get() = this

    /** Another is made where this one was; out of sight, as this screen is next looked at ([onResume]). */
    override fun pageGone() {
        holder.removeAllViews()
        canGoBack = false
        if (!lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return
        attach()
        show()
    }

    /** The page moved: its name on the bar, and the route to come back to. */
    override fun routed(path: String, title: String, canGoBack: Boolean) {
        this.canGoBack = canGoBack
        spot.routed(path, canGoBack, keptDeep)
        routeTitle = title
        say()
    }

    override val barred: Boolean get() = true

    override fun headed(title: String, own: Boolean) {
        head = title
        barRow.visibility = if (own) View.GONE else View.VISIBLE
        say()
    }

    override fun back() = leave()

    /** The page's file input: the system's picker, answered back to the page. */
    override fun choose(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams) {
        chosen?.onReceiveValue(null)
        chosen = callback
        try {
            picker.launch(params.createIntent())
        } catch (error: ActivityNotFoundException) {
            chosen = null
            callback.onReceiveValue(null)
        }
    }

    private fun attach() = WebHost.attach(this).also { page ->
        holder.addView(page, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        WebHost.shown(true)
    }

    private fun show() {
        keptDeep = spot.deep
        WebHost.show(spot.at)
    }

    private fun stepBack() = if (canGoBack) WebHost.back { stepped -> if (!stepped) leave() } else leave()

    // The page has no step back of its own: to the page this screen was opened on, where it was put back past it; then out.
    private fun leave() {
        if (!pastFirst(spot, first)) return finish()
        canGoBack = false
        spot = Spot(first)
        show()
    }

    private fun name() = placeName(pressed, spot.deep, head, routeTitle)

    private fun say() {
        if (title.text.toString() != name()) title.text = name()
    }

    // The bar in a frame that keeps the page clear of the status bar once the bar itself goes.
    private fun bar(): FrameLayout {
        val back = ui.iconButton(R.drawable.ic_back, getString(R.string.ui_action_back)) { stepBack() }
        title = ui.barTitle(name()).apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(4) }
        }
        barRow = ui.row(back, title).apply { setPadding(ui.dp(4), ui.dp(4), ui.dp(16), ui.dp(4)) }
        return FrameLayout(this).apply {
            addView(barRow)
            padForBars(bottom = false)
        }
    }

    companion object {
        private const val PATH = "path"
        private const val TITLE = "title"
        private const val SHOWN = "shown"
        private const val DEEP = "deep"
        private const val NAMED = "named"

        /** Shows the web's [path] (a route of the editor, `?sandbox=` choosing the sandbox) under [title], the word pressed for it; without one, under the page's own name. */
        fun open(context: Context, path: String, title: String = "") = context.startActivity(intent(context, path, title))

        /** The page of a [sandbox] that does not answer, where the platform's message about one leads too: the web says there what is wrong and offers what mends it. */
        fun openSilent(context: Context, sandbox: String) = open(context, onSandbox("/sandbox", sandbox), context.getString(R.string.sandbox_access_profiles_sandbox))

        fun intent(context: Context, path: String, title: String = ""): Intent =
            Intent(context, WebActivity::class.java).putExtra(PATH, path).putExtra(TITLE, title)

        /**
         * [path] on [sandbox], the one the board has open, so the page shows the same sandbox the app does. The query
         * goes before a `#card` the path ends with, which a query after it would be part of.
         */
        fun onSandbox(path: String, sandbox: String?): String {
            if (sandbox == null) return path
            val route = path.substringBefore('#')
            val card = path.substring(route.length)
            return "$route${if ('?' in route) '&' else '?'}sandbox=${Uri.encode(sandbox)}$card"
        }
    }
}
