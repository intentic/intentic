package dev.intentic.app.web

import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.util.Log
import android.view.View
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.browser.customtabs.CustomTabsIntent
import dev.intentic.device.IntenticDevice

/**
 * Keeps the WebView on the web editor: a file the page asks to be saved is saved (Downloads.kt; it comes from the sandbox,
 * another origin), its own origin loads here, a phone card's pairing link opens this app's own
 * pairing screen (it carries the phone's side, device/IntenticPhone.kt), any other http(s) page opens in a Custom Tab, and
 * any other scheme goes to whichever app handles it. Frames inside the page (the sandbox's apps under Browsers) are
 * theirs to navigate.
 */
internal class WebClient(private val origin: String) : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (!request.isForMainFrame) return false
        val url = request.url
        savedName(url.toString())?.let { name ->
            Downloads.queue(view.context, url.buildUpon().fragment(null).build().toString(), name, view.settings.userAgentString)
            return true
        }
        if ("${url.scheme}://${url.authority}" == origin) return false
        val context = WebHost.screen?.activity ?: return true
        IntenticDevice.pairing(context, url.toString())?.let { pairing ->
            context.startActivity(pairing)
            return true
        }
        try {
            if (url.scheme == "http" || url.scheme == "https") {
                CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, url)
            } else {
                context.startActivity(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE))
            }
        } catch (error: ActivityNotFoundException) {
            Log.w("WebHost", "nothing opens ${url.scheme} links")
        }
        return true
    }

    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
        WebHost.reloading()
    }

    // The page's own load, failed: said on the cover (WebCover.kt) in the app's words. The engine's error page under it is
    // never seen. A load cut short by the next one is not a failure.
    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (!request.isForMainFrame || error.description?.contains("ERR_ABORTED") == true) return
        Log.w("WebHost", "the page did not load: ${error.description} (${error.errorCode})")
        WebHost.failed()
    }

    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
        if (!request.isForMainFrame || response.statusCode < SERVER_ERROR) return
        Log.w("WebHost", "the page did not load: ${response.statusCode}")
        WebHost.failed()
    }

    // Refused, as by default; the default leaves the page blank, saying nothing.
    override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
        handler.cancel()
        Log.w("WebHost", "a certificate was refused (${error.primaryError})")
        if ("${Uri.parse(error.url).scheme}://${Uri.parse(error.url).authority}" == origin && !WebHost.isUp) WebHost.failed()
    }

    // The page's renderer died (out of memory, or killed): a WebView whose renderer is gone cannot be used again, so it
    // is let go and made afresh by the next screen that asks for one.
    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        Log.w("WebHost", "the page's renderer is gone (crashed: ${detail.didCrash()})")
        (view.parent as? android.view.ViewGroup)?.removeView(view)
        view.destroy()
        val screen = WebHost.screen
        WebHost.gone()
        screen?.pageGone()
        return true
    }

    private companion object {
        const val SERVER_ERROR = 500
    }
}

/**
 * The page's file inputs, answered by the system's picker through the screen showing the page, its asks for the microphone
 * and the camera (MediaAccess.kt), and what it fills the screen with.
 */
internal class WebChrome(origin: String) : WebChromeClient() {
    private val media = MediaAccess(origin)

    override fun onPermissionRequest(request: PermissionRequest) = media.ask(request)

    override fun onPermissionRequestCanceled(request: PermissionRequest) = media.forget(request)

    override fun onShowFileChooser(view: WebView, chosen: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        val screen = WebHost.screen
        if (screen == null) {
            chosen.onReceiveValue(null)
            return true
        }
        screen.choose(chosen, params)
        return true
    }

    // Before its first frame a video here is a grey play mark, stretched to its box; the page draws its own controls over it.
    override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)

    override fun onShowCustomView(view: View, callback: CustomViewCallback) = WebHost.fill(view, callback)

    override fun onHideCustomView() = WebHost.unfill()
}
