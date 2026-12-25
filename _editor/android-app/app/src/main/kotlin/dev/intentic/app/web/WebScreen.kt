package dev.intentic.app.web

import android.net.Uri
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import androidx.activity.ComponentActivity

/**
 * A screen that shows the shared WebView ([WebHost]): the shell's web tabs and places (redesign area 3, in the one
 * activity) or a [WebActivity] over a conversation. It hears where the page went, answers its file inputs, and lets the
 * page go when its renderer died.
 */
interface WebScreen {
    /** The activity the page is shown in: its context, and where a press on the page opens another screen from. */
    val activity: ComponentActivity

    /** The page moved: its title, the route to come back to, and whether it has a step back of its own. */
    fun routed(path: String, title: String, canGoBack: Boolean)

    /** Whether this screen draws a bar of its own over the page, with the way back and the page's name on it. */
    val barred: Boolean

    /** The page's head: the name for that bar, empty for none, and whether the page draws a whole bar itself ([own]). */
    fun headed(title: String, own: Boolean)

    /** A way back pressed on the page, which has no step of its own left. */
    fun back()

    /** The page's file input: the system's picker, answered back to the page. */
    fun choose(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams)

    /** The page's renderer is gone and the WebView with it: the screen asks for another, where it was. */
    fun pageGone()

    /** The page handed over the app's home (the board): true when this screen shows it itself. */
    fun home(): Boolean = false
}
