package dev.intentic.app

import android.view.View
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.accessibility.AccessibilityChecks
import androidx.test.espresso.action.ViewActions.closeSoftKeyboard
import androidx.test.espresso.matcher.ViewMatchers.isRoot
import androidx.test.espresso.matcher.ViewMatchers.withText
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.google.android.apps.common.testing.accessibility.framework.AccessibilityCheckResultUtils.matchesCheck
import com.google.android.apps.common.testing.accessibility.framework.AccessibilityCheckResultUtils.matchesViews
import com.google.android.apps.common.testing.accessibility.framework.checks.TouchTargetSizeCheck
import dev.intentic.app.ui.MainActivity
import kotlin.math.roundToInt
import org.hamcrest.Description
import org.hamcrest.Matchers.allOf
import org.hamcrest.TypeSafeMatcher
import org.junit.BeforeClass
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Accessibility Scanner's checks (a label on everything that can be focused, 48dp targets, text contrast) over the whole
 * screen, each time a test acts on it: the sign-in screen, the board and a conversation, the last two filled from the
 * preview fixtures (src/preview), so no account is needed.
 */
@RunWith(AndroidJUnit4::class)
class AccessibilityTest {
    companion object {
        @BeforeClass
        @JvmStatic
        fun checks() {
            AccessibilityChecks.enable().setRunChecksFromRootView(true).setSuppressingResultMatcher(
                allOf(matchesCheck(TouchTargetSizeCheck::class.java), matchesViews(betweenTwoOthers())),
            )
        }

        /**
         * Attach and More stand 2dp from a press at either side in the approved composer, 44 from one to the next: each has the
         * full 48 in height and the 44 in width, and could have more only from a neighbour's own. No other view is let off.
         */
        private fun betweenTwoOthers() = object : TypeSafeMatcher<View>() {
            private val names = listOf(R.string.chat_chat_pane_attach_files, R.string.chat_chat_pane_more_composer_settings).map(context::getString)

            override fun matchesSafely(view: View): Boolean {
                val dp = view.resources.displayMetrics.density
                return view.contentDescription in names && (view.height / dp).roundToInt() >= 48 && (view.width / dp).roundToInt() >= 44
            }

            override fun describeTo(description: Description) {
                description.appendText("Attach or More at 44 by 48dp")
            }
        }
    }

    @Test
    fun signIn() {
        ActivityScenario.launch(MainActivity::class.java).use {
            settle()
            onView(isRoot()).perform(closeSoftKeyboard())
        }
    }

    @Test
    fun board() {
        ActivityScenario.launch(MainActivity::class.java).use {
            settle()
            ActivityScenario.launch<android.app.Activity>(preview("PreviewBoard"))
            settle()
            onView(isRoot()).perform(closeSoftKeyboard())
            onView(withText("Soft deletes for users")).check { view, _ -> requireNotNull(view) }
        }
    }

    @Test
    fun conversation() {
        ActivityScenario.launch<android.app.Activity>(preview("PreviewConversation").putExtra("rows", 40)).use {
            settle(3_000)
            onView(isRoot()).perform(closeSoftKeyboard())
        }
    }

    /** The New agent sheet over the board: its box, its choices and its row of presses. */
    @Test
    fun newAgent() {
        ActivityScenario.launch<android.app.Activity>(preview("PreviewBoard").putExtra("newagent", true)).use {
            settle(2_500)
            onView(isRoot()).perform(closeSoftKeyboard())
        }
    }
}
