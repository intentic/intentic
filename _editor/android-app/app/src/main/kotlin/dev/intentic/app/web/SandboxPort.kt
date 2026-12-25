package dev.intentic.app.web

import java.net.URI
import java.net.URLEncoder

/**
 * A `localhost` link in a conversation names the sandbox's own loopback, where the agent's server listens; on this phone
 * the same address is the phone, and nothing answers. So it opens the sandbox's Ports at that port, on the page the link
 * named (`_extensions/preview`, PortsView.vue). Null for any other address.
 */
internal fun sandboxPort(address: String): String? {
    val uri = runCatching { URI(address) }.getOrNull() ?: return null
    if (uri.scheme != "http" && uri.scheme != "https" || uri.host?.lowercase() !in LOOPBACK) return null
    val port = if (uri.port != -1) uri.port else if (uri.scheme == "https") 443 else 80
    val page = uri.rawPath.orEmpty() + uri.rawQuery?.let { "?$it" }.orEmpty() + uri.rawFragment?.let { "#$it" }.orEmpty()
    return "/sandbox/ports?port=$port" + if (page.isEmpty() || page == "/") "" else "&path=" + URLEncoder.encode(page, "UTF-8")
}

private val LOOPBACK = setOf("localhost", "127.0.0.1", "0.0.0.0", "[::1]")
