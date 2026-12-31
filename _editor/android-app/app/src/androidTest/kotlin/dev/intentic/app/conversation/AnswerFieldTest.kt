package dev.intentic.app.conversation

import android.text.method.PasswordTransformationMethod
import android.view.View
import android.widget.EditText
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.intentic.app.R
import dev.intentic.app.context
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardOption
import dev.intentic.app.core.CardQuestion
import dev.intentic.app.core.CardRow
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.GivenSecrets
import dev.intentic.app.core.LeftAnswer
import dev.intentic.app.core.LeftItem
import dev.intentic.app.core.LeftKind
import dev.intentic.app.core.LeftOver
import dev.intentic.app.core.LeftPick
import dev.intentic.app.inSight
import dev.intentic.app.onMain
import dev.intentic.app.ui.Ui
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** An answer given as a secret, from the field it is typed in to what is handed to the core: never among the words. */
@RunWith(AndroidJUnit4::class)
class AnswerFieldTest {
    private val ui = onMain { Ui(context) }

    @After
    fun forget() = LeftDrafts.forget("run")

    @Test
    fun theKeyMasksWhatIsTypedAndDropsItOnTheWayBack() = onMain {
        var last = OwnAnswer()
        val field = AnswerField(ui, "Words", keyed = true, own = OwnAnswer()) { last = it }
        field.box.setText("open sesame")
        assertEquals(OwnAnswer(words = "open sesame"), last)
        field.press(R.string.chat_answer_as_secret)
        assertEquals(OwnAnswer(secret = "open sesame"), last)
        assertTrue(field.box.transformationMethod is PasswordTransformationMethod)
        assertFalse(field.box.isSaveEnabled)
        field.press(R.string.capabilities_secret_field_show_value)
        assertNull(field.box.transformationMethod)
        assertEquals("open sesame", field.box.text.toString())
        field.press(R.string.chat_answer_as_secret)
        assertEquals(OwnAnswer(), last)
        assertEquals("", field.box.text.toString())
    }

    @Test
    fun aKeyFilesLinesAreKeptMaskedToo() = onMain {
        val field = AnswerField(ui, "Words", keyed = true, own = OwnAnswer(secret = "")) {}
        field.box.text.insert(0, "first\nsecond\n")
        assertEquals("first\nsecond\n", field.own.secret)
        assertTrue(field.box.transformationMethod is PasswordTransformationMethod)
    }

    @Test
    fun withoutAStoreThereIsNoKey() = onMain {
        assertTrue(inSight(AnswerField(ui, "Words", keyed = false, own = OwnAnswer()) {}).none { it.contentDescription == context.getString(R.string.chat_answer_as_secret) })
    }

    @Test
    fun aSecretAskedForIsSentApartAndKeptInTheFieldWhenRefused() = onMain {
        val sent = ArrayList<List<LeftAnswer>>()
        val item = LeftItem("i1", "The password of the build machine", LeftKind.Secret, secret = true, ends = false)
        val view = LeftOverView(ui, LeftOver("run", listOf(item)), secrets = true, callbacks = object : LeftCallbacks {
            override fun answer(answers: List<LeftAnswer>, done: (failed: String?) -> Unit) {
                sent += answers
                done(if (sent.size == 1) "it was not stored" else null)
            }

            override fun writeAnswer() = Unit
            override fun waitsUntil(): String? = null
        })
        val presses = { inSight(view.foot).filterIsInstance<TextView>().filter { it.isClickable }.map { it.text.toString() } }
        assertEquals(listOf("Skip", "Send answer"), presses())
        view.box.setText("open sesame")
        view.foot.words("Send answer").performClick()
        assertEquals(listOf(LeftAnswer("i1", null, "", "open sesame")), sent.single())
        view.words("it was not stored")
        assertEquals("open sesame", view.box.text.toString())
        view.foot.words("Send answer").performClick()
        assertEquals(sent[0], sent[1])
        assertEquals(LeftDrafts.Draft(), LeftDrafts["run", item])
    }

    @Test
    fun anOfferTakesASecretBesideItsYes() = onMain {
        val sent = ArrayList<LeftAnswer>()
        val item = LeftItem("i1", "Publish the package", LeftKind.Offer, secret = true, ends = false)
        val view = LeftOverView(ui, LeftOver("run", listOf(item)), secrets = true, callbacks = object : LeftCallbacks {
            override fun answer(answers: List<LeftAnswer>, done: (failed: String?) -> Unit) = Unit.also { sent += answers }

            override fun writeAnswer() = Unit
            override fun waitsUntil(): String? = null
        })
        assertTrue(inSight(view).none { it is EditText })
        view.foot.press(R.string.chat_answer_as_secret)
        view.box.setText("open sesame")
        view.foot.words("Do it").performClick()
        assertEquals(LeftAnswer("i1", LeftPick.Do, "", "open sesame"), sent.single())
    }

    @Test
    fun aQuestionWithNoOptionsIsItsField() = onMain {
        val sent = ArrayList<CardAnswer>()
        val card = question(secret = true)
        assertTrue(inSight(card(card, "a1", sent)).none { (it as? TextView)?.text == context.getString(R.string.chat_chat_question_card_other) })
        val view = card(card, "a1", sent)
        assertTrue(view.box.transformationMethod is PasswordTransformationMethod)
        assertFalse(view.words("Submit").isEnabled)
        view.box.setText("open sesame")
        view.words("Submit").performClick()
        val answer = (sent.single() as CardAnswer.Question).content
        assertEquals(mapOf("The password?" to emptyList<String>()), answer.answers)
        assertEquals(GivenSecrets("a1", hashMapOf("The password?" to "open sesame")), answer.secrets)
    }

    @Test
    fun whereNoneMayBeGivenItIsAnsweredInWords() = onMain {
        val sent = ArrayList<CardAnswer>()
        val view = card(question(secret = true), secretsOf = null, sent)
        assertNull(view.box.transformationMethod)
        view.box.setText("ask Anna")
        view.words("Submit").performClick()
        assertEquals(listOf("ask Anna"), (sent.single() as CardAnswer.Question).content.answers["The password?"])
        assertNull((sent.single() as CardAnswer.Question).content.secrets)
    }

    @Test
    fun aQuestionWithOptionsThatAsksForASecretOpensOnItsField() = onMain {
        val view = card(question(secret = true, "Read it from the vault"), "a1", ArrayList())
        view.words("Read it from the vault")
        assertTrue(view.box.transformationMethod is PasswordTransformationMethod)
    }

    private fun question(secret: Boolean, vararg options: String) =
        CardQuestion("The password?", multiSelect = false, options = options.map { CardOption(it) }, secret = secret)

    private fun card(question: CardQuestion, secretsOf: String?, sent: MutableList<CardAnswer>) = AskCardView(
        ui,
        AskCard(index = 0u, card = CardRow(kind = CardRowKind.Question, requestId = "r1", pending = true, questions = listOf(question)), label = question.question, alwaysAsks = false),
        object : AskCallbacks {
            override fun answer(answer: CardAnswer, done: (failed: String?) -> Unit) = Unit.also { sent += answer }
            override fun openPage(pageId: String) = Unit
            override fun openOnWeb() = Unit
            override fun openTerminal(requestId: String) = Unit
            override val ownWords: (() -> Unit) = {}
            override val secretsOf: String? = secretsOf
        },
    )

    private val View.box: EditText get() = inSight(this).filterIsInstance<EditText>().single()

    private fun View.words(said: String): TextView = inSight(this).filterIsInstance<TextView>().first { it.text.toString() == said }

    private fun View.press(label: Int) = assertTrue(inSight(this).first { it.contentDescription == context.getString(label) }.performClick())
}
