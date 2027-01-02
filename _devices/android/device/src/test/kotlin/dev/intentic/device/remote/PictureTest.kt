package dev.intentic.device.remote

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PictureTest {
    private val phone = Extent(1080, 2400)
    private fun size(width: Int, height: Int, longest: Int = 1920) = PictureSize.of(phone, Box(width, height, 1.0), longest).let { it.width to it.height }

    @Test
    fun `the picture fits the view, is never larger than the screen, and has sides every encoder takes`() {
        assertEquals("as tall as the view", 360 to 800, size(1600, 800))
        assertEquals("a little smaller, for the screen's own shape", 432 to 960, size(450, 4000))
        assertEquals("the longest an encoder takes", 864 to 1920, size(5000, 5000))
        assertEquals(1080 to 2400, size(5000, 5000, longest = 4000))
        assertEquals("never nothing", 64 to 64, size(1, 1))
    }

    @Test
    fun `a screen of any usual shape gets a picture without edges, turned or not`() {
        for (phone in listOf(Extent(1080, 2280), Extent(1080, 2340), Extent(1440, 3120), Extent(1080, 2424), Extent(1812, 2176), Extent(1600, 2560))) {
            for (screen in listOf(phone, Extent(phone.height, phone.width))) {
                for (view in listOf(Box(460, 971, 1.0), Box(1200, 900, 1.0), Box(2400, 1500, 2.0))) {
                    val size = PictureSize.of(screen, view, 1920)
                    val edge = size.height - size.width.toDouble() * screen.height / screen.width
                    assertTrue("${screen.width}x${screen.height} in ${view.width}x${view.height}: ${size.width}x${size.height}", kotlin.math.abs(edge) < 1)
                }
            }
        }
    }

    @Test
    fun `the codec string is read off the stream's own parameters`() {
        val sps = byteArrayOf(0, 0, 0, 1, 0x67, 0x42, 0xc0.toByte(), 0x29, 1, 2)
        val picture = byteArrayOf(0, 0, 0, 1, 0x65, 9, 9, 9)
        assertEquals("avc1.42c029", AnnexB.codecOf(sps + picture))
        assertNull(AnnexB.codecOf(picture))
        assertTrue(AnnexB.startsWithParameters(sps + picture))
        assertFalse(AnnexB.startsWithParameters(picture + sps))
        val combined = java.nio.ByteBuffer.wrap(sps + picture)
        combined.position(0)
        assertTrue(AnnexB.startsWithParameters(combined))
        assertEquals("does not move buffer position", 0, combined.position())
        assertFalse(AnnexB.startsWithParameters(java.nio.ByteBuffer.wrap(picture + sps)))
    }

    @Test
    fun `the rate falls when a link falls behind, climbs back while it keeps up, and carries over to another size`() {
        var clock = 1_000L
        val pace = Pace { clock }
        pace.sized(Extent(540, 1200))
        val best = pace.rate
        assertTrue(pace.fellBehind())
        val slow = pace.rate
        assertTrue(slow < best)
        clock += 1_000
        assertFalse("not at once", pace.keptUp())
        clock += 5_000
        assertTrue(pace.keptUp())
        assertTrue(pace.rate in (slow + 1)..best)
        repeat(20) { pace.fellBehind() }
        assertEquals(PictureSize.LEAST_RATE, pace.rate)
        pace.sized(Extent(270, 600))
        assertEquals(PictureSize.LEAST_RATE, pace.rate)
    }
}
