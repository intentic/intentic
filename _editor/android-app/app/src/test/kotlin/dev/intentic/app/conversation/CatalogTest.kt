package dev.intentic.app.conversation

import dev.intentic.app.modelChoice
import dev.intentic.app.modelProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CatalogTest {
    private val opus = modelChoice("opus", "5.6")
    // The same release, as another list spells it.
    private val dated = opus.copy(id = "opus-5-6-20261201")
    private val claude = modelProvider("claude", opus)
    private val key = modelProvider("endpoint/anthropic", dated, beside = "claude")

    @After
    fun forget() {
        Catalog.providers = emptyList()
    }

    // The key listed Claude's models a second time over.
    @Test
    fun anApiKeyIsAWayToPayAndNotAPageOfTheSameModels() {
        Catalog.providers = listOf(claude, modelProvider("codex", runnable = false), key)
        assertEquals(listOf("claude"), Catalog.pages().map { it.id })
        assertEquals(listOf(key.id), Catalog.keys(claude).map { it.id })
        assertEquals("claude", Catalog.page(key.id)?.id)
        assertEquals(dated, Catalog.twin(key, opus))
        assertNull(Catalog.twin(key, modelChoice("sonnet", "5.6")))
    }

    @Test
    fun withoutItsSignInAnApiKeyHasAPageOfItsOwn() {
        Catalog.providers = listOf(modelProvider("claude", opus, runnable = false), key)
        assertEquals(listOf(key.id), Catalog.pages().map { it.id })
        assertEquals(key.id, Catalog.page(key.id)?.id)
    }
}
