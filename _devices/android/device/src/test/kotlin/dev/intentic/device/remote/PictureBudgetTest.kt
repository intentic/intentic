package dev.intentic.device.remote

import com.sun.management.ThreadMXBean
import java.lang.management.ManagementFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PictureBudgetTest {
    @Test
    fun widestCandidateWinsAnEqualError() {
        val size = PictureSize.of(Extent(1440, 3120), Box(280, 1000, 1.0), 1920)
        assertEquals(280, size.width)
        assertEquals(608, size.height)
    }

    @Test
    fun choosingTenThousandPicturesAllocatesOnlyResults() {
        val phone = Extent(3840, 2160)
        val boxes = listOf(Box(3840, 2160, 1.0), Box(1912, 1080, 1.0))
        val sizes = arrayOfNulls<Extent>(10_000)
        fun fill() {
            for (i in sizes.indices) sizes[i] = PictureSize.of(phone, boxes[i % 2], 1920)
        }
        val bean = ManagementFactory.getThreadMXBean() as ThreadMXBean
        assertTrue(bean.isThreadAllocatedMemoryEnabled)
        repeat(5) { fill() }
        val start = bean.currentThreadAllocatedBytes
        fill()
        val bytes = bean.currentThreadAllocatedBytes - start
        for ((i, size) in sizes.withIndex()) {
            assertEquals(if (i % 2 == 0) 1920 else 1792, size!!.width)
            assertEquals(if (i % 2 == 0) 1080 else 1008, size.height)
        }
        assertTrue(bytes > 0)
        if (System.getenv("INTENTIC_PERF_PROBE") != null) {
            println("PERF android-picture $bytes ${sizes.size} alternating 1920x1080 and 1792x1008")
        } else {
            assertTrue("allocated $bytes bytes", bytes <= 480_000)
        }
    }
}
