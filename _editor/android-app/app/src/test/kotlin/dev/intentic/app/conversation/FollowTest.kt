package dev.intentic.app.conversation

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FollowTest {
    @Test
    fun theKeyboardOpeningAndClosingLeavesTheListFollowing() {
        val follow = Follow()
        // The keyboard shrinks the list and gives it back: layouts, not the reader, and for a moment off the bottom.
        assertFalse(follow.scrolled(0, bottom = false))
        assertTrue(follow.following)
        assertTrue(follow.strayed(bottom = false))
        // Laid out again, short of the bottom by a row that grew while it streamed, then put back.
        assertFalse(follow.scrolled(-120, bottom = false))
        assertTrue(follow.following)
        follow.scrolled(0, bottom = true)
        assertTrue(follow.following)
        assertFalse(follow.strayed(bottom = true))
    }

    @Test
    fun onlyTheReadersOwnScrollUpStopsIt() {
        val follow = Follow()
        follow.dragged()
        // Toward newer rows at the bottom changes nothing; up the list it stops.
        assertFalse(follow.scrolled(12, bottom = true))
        assertTrue(follow.scrolled(-40, bottom = false))
        assertFalse(follow.following)
        // The fling the drag let go into keeps it stopped, and nothing pulls the list back while the reader scrolls.
        assertFalse(follow.scrolled(-300, bottom = false))
        assertFalse(follow.strayed(bottom = false))
        follow.settled()
        // Rows coming below a list the reader left do not bring it back.
        assertFalse(follow.scrolled(0, bottom = false))
        assertFalse(follow.following)
    }

    @Test
    fun reachingTheBottomByAnyScrollFollowsAgain() {
        val follow = Follow()
        follow.dragged()
        follow.scrolled(-40, bottom = false)
        follow.settled()
        // The "↓ new" pill's smooth scroll is not the reader's, and it starts following once it lands.
        assertFalse(follow.scrolled(200, bottom = false))
        assertTrue(follow.scrolled(80, bottom = true))
        assertTrue(follow.following)
    }

    @Test
    fun goingToARowLeavesTheBottomUntilAScrollReturns() {
        val follow = Follow()
        assertTrue(follow.leave())
        assertFalse(follow.following)
        assertFalse(follow.strayed(bottom = false))
        assertFalse(follow.leave())
        follow.reset()
        assertTrue(follow.following)
    }
}
