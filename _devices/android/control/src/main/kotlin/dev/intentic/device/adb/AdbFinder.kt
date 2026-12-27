package dev.intentic.device.adb

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import java.io.Closeable
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Where this phone's own debugging daemon listens. It takes a new port each time wireless debugging is switched on and says
 * which over mDNS, as it does for a computer beside it; another phone on the same Wi-Fi says so too, and is passed over.
 */
class AdbFinder(context: Context) {
    private val nsd = context.getSystemService(NsdManager::class.java)

    /** Tells [found] of each port of [type] this phone opens, until closed. [named] keeps to one daemon's own name. */
    @Suppress("DEPRECATION") // resolveService is what Android 11 has, and its replacement answers no sooner.
    fun watch(type: String, named: String?, found: (Int) -> Unit): Closeable {
        val listener = object : NsdManager.DiscoveryListener {
            override fun onServiceFound(service: NsdServiceInfo) {
                if (named != null && !service.serviceName.startsWith(named)) {
                    return
                }
                nsd.resolveService(
                    service,
                    object : NsdManager.ResolveListener {
                        override fun onServiceResolved(resolved: NsdServiceInfo) {
                            if (isHere(resolved)) {
                                found(resolved.port)
                            }
                        }

                        override fun onResolveFailed(failed: NsdServiceInfo, code: Int) = Unit
                    },
                )
            }

            override fun onServiceLost(service: NsdServiceInfo) = Unit

            override fun onDiscoveryStarted(type: String) = Unit

            override fun onDiscoveryStopped(type: String) = Unit

            override fun onStartDiscoveryFailed(type: String, code: Int) = Unit

            override fun onStopDiscoveryFailed(type: String, code: Int) = Unit
        }
        nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener)
        return Closeable {
            try {
                nsd.stopServiceDiscovery(listener)
            } catch (ignored: IllegalArgumentException) {
                // It never started: there is nothing to stop.
            }
        }
    }

    /**
     * The port the daemon called [named] takes connections on, or null when it has not said so within [timeoutMs]. [listening]
     * runs once this listens, for what makes the daemon say it.
     */
    fun port(named: String, timeoutMs: Long, listening: () -> Unit = {}): Int? {
        val port = CompletableFuture<Int>()
        // Discovery also answers with a port the daemon had before.
        return watch(CONNECT, named) { if (answers(it)) port.complete(it) }.use {
            listening()
            try {
                port.get(timeoutMs, TimeUnit.MILLISECONDS)
            } catch (ignored: TimeoutException) {
                null
            }
        }
    }

    private fun answers(port: Int): Boolean = runCatching { Socket().use { it.connect(InetSocketAddress(InetAddress.getLoopbackAddress(), port), ANSWER_MS) } }.isSuccess

    private fun isHere(service: NsdServiceInfo): Boolean {
        @Suppress("DEPRECATION")
        val host = service.host ?: return false
        return host.isLoopbackAddress || NetworkInterface.getByInetAddress(host) != null
    }

    companion object {
        const val CONNECT = "_adb-tls-connect._tcp"
        const val PAIRING = "_adb-tls-pairing._tcp"
        private const val ANSWER_MS = 1000
    }
}
