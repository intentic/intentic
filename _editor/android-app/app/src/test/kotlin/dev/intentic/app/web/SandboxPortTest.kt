package dev.intentic.app.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SandboxPortTest {
    @Test
    fun aLoopbackLinkIsTheSandboxsPort() {
        assertEquals("/sandbox/ports?port=5173", sandboxPort("http://localhost:5173"))
        assertEquals("/sandbox/ports?port=5173", sandboxPort("http://127.0.0.1:5173/"))
        assertEquals("/sandbox/ports?port=80", sandboxPort("http://0.0.0.0/"))
        assertEquals("/sandbox/ports?port=8080&path=%2Fcart%3Fid%3D1%26b%3D2%23end", sandboxPort("https://[::1]:8080/cart?id=1&b=2#end"))
    }

    @Test
    fun anyOtherAddressIsNot() {
        assertNull(sandboxPort("https://example.com:5173/"))
        assertNull(sandboxPort("mailto:someone@localhost"))
        assertNull(sandboxPort("http://local host:5173/"))
    }
}
