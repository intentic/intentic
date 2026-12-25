package dev.intentic.app.board

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The web's own reading of a query (`agent-search.ts`), capitals aside. */
class SearchWordsTest {
    private fun marked(query: String, text: String) = SearchWords(query).marks(text).map(text::substring)

    @Test
    fun wordsTogetherAreFoundAcrossAnyGapAndInsideLongerWords() {
        assertTrue(SearchWords("sign in").found("The sign-in wall"))
        assertTrue(SearchWords("board").found("Move the dashboard"))
        assertTrue(SearchWords("front.sock").found("listens on front.sock"))
        assertFalse(SearchWords("front.sock").found("frontXsock"))
        assertEquals(listOf("Sign-in", "sign  in"), marked("sign in", "Sign-in, then sign  in again"))
    }

    @Test
    fun wordsApartAreFoundWhereEachOpensAWord() {
        assertTrue(SearchWords("sidebar width chat").found("Chat: keep the width of its sidebar"))
        assertFalse(SearchWords("sidebar width chat").found("Keep the width of the sidebar"))
        assertFalse(SearchWords("board fix").found("fix the dashboard"))
        // Two that start at one place are one mark, the longer.
        assertEquals(listOf("sidebar"), marked("sidebar side", "the sidebar"))
        // A quote may hold only some of them.
        assertEquals(listOf("width"), marked("sidebar width", "its width"))
    }

    @Test
    fun twoLettersAloneFindTheWordsTheyOpen() {
        assertTrue(SearchWords("ic").found("icons"))
        assertFalse(SearchWords("ic").found("pick"))
        assertTrue(SearchWords("検索").found("全文検索"))
    }

    @Test
    fun aMarkAloneIsNoWordAndNothingFindsNothing() {
        assertTrue(SearchWords("ci & cd").found("The CD half, then the CI half"))
        assertFalse(SearchWords("  ").found("anything"))
        assertEquals(emptyList<IntRange>(), SearchWords("").marks("anything"))
    }
}
