package dev.intentic.app.auth

import dev.intentic.app.R
import dev.intentic.app.core.SessionState
import dev.intentic.app.core.SessionStateSignedInInner
import dev.intentic.app.shell.SignOut
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SignInWordsTest {
    @Test
    fun aCallThatReachedNobodyNamesWhoseFaultItIs() {
        assertEquals(R.string.sandbox_diagnosis_offline_title, signInFailure("NO_CONNECTION", SignInStep.SEND_CODE, offline = true))
        assertEquals(R.string.sandbox_diagnosis_platform_down_title, signInFailure("NO_CONNECTION", SignInStep.SEND_CODE, offline = false))
    }

    @Test
    fun aRefusalWithNoCaseOfItsOwnSaysWhatDidNotHappen() {
        assertEquals(R.string.auth_email_code_send_failed, signInFailure("CODE_NOT_MAILED", SignInStep.SEND_CODE, offline = false))
        assertEquals(R.string.auth_use_auth_google_refused, signInFailure(null, SignInStep.GOOGLE, offline = false))
        assertEquals(R.string.auth_desktop_auth_complete_expired, signInFailure(null, SignInStep.BROWSER, offline = false))
        // One refusal, of asking or of entering too fast.
        assertEquals(R.string.auth_email_code_rate_limited, signInFailure("TOO_MANY_REQUESTS", SignInStep.SEND_CODE, offline = false))
        assertEquals(R.string.auth_email_code_too_many_tries, signInFailure("TOO_MANY_REQUESTS", SignInStep.ENTER_CODE, offline = false))
    }

    @Test
    fun anAddressIsSomethingBothSidesOfAnAt() {
        for (typed in listOf("ada@example.com", "a@b")) assertTrue(typed, looksLikeAddress(typed))
        for (typed in listOf("", "ada", "ada@", "@example.com", "ada @example.com", "a@b@c")) assertFalse(typed, looksLikeAddress(typed))
    }

    @Test
    fun aSessionThatEndsByItselfIsRememberedUntilSomebodySignsIn() {
        val ada = SessionState.SignedIn(SessionStateSignedInInner("ada@example.com"))
        SignOut.heard(ada, SessionState.SignedOut)
        assertEquals("ada@example.com", SignOut.lapsed)
        SignOut.heard(SessionState.SignedOut, ada)
        assertNull(SignOut.lapsed)
    }
}
