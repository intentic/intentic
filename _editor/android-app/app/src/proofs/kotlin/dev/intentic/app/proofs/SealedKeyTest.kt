package dev.intentic.app.proofs

import android.app.Application
import android.app.NotificationManager
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TextView
import androidx.activity.ComponentActivity
import dev.intentic.app.recovery.KeptKeys
import dev.intentic.app.recovery.KeyLink
import dev.intentic.app.recovery.KeyLinkActivity
import dev.intentic.app.recovery.PhoneLock
import dev.intentic.app.recovery.RecoveryKey
import dev.intentic.app.recovery.RecoveryKeyActivity
import dev.intentic.app.secret.KeyWrap
import dev.intentic.device.platform.Sealed
import dev.intentic.device.touch.Bounds
import dev.intentic.device.touch.Elements
import dev.intentic.device.touch.NodeAdapter
import dev.intentic.device.touch.ScrollDirection
import dev.intentic.device.touch.UiNode
import java.io.File
import java.util.Properties
import javax.xml.parsers.DocumentBuilderFactory
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import org.robolectric.shadows.ShadowLog
import org.w3c.dom.Element

/**
 * A recovery key on this phone's screen reaches the person and their screen reader, and nothing else: not a screenshot, not
 * Recents, not an agent driving the phone through :control, not another accessibility service, not an intent, a log, a
 * notification or the clipboard. Android's own views on Robolectric's Android 16, run with
 * `bash _editor/android-app/scripts/gradle.sh :app:testDirectDebugUnitTest -Pintentic.proofs`.
 *
 * Android 14's accessibilityDataSensitive is what keeps a key from other services there; below 14 it is the node extra
 * [Sealed.EXTRA], and both are asserted on every view that holds a letter. What an agent reads is what :control's listing
 * makes of these very views' nodes.
 */
@RunWith(RobolectricTestRunner::class)
// A plain application: the screen needs no core, no sign-in and no sandbox, which is part of what is proved.
@Config(sdk = [36], application = Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class SealedKeyTest {
    private val app: Application = RuntimeEnvironment.getApplication()
    private val wrapping: SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val file = File(app.noBackupFilesDir, KeptKeys.FILE)
    private var given = true
    private var asked = 0
    private val open = ArrayList<ActivityController<out ComponentActivity>>()

    @Before
    fun stand() {
        file.delete()
        KeptKeys.use(KeptKeys(file, KeyWrap { wrapping }))
        PhoneLock.used = object : PhoneLock {
            override fun has(activity: ComponentActivity) = true

            override fun ask(activity: ComponentActivity, title: String, done: (given: Boolean, why: CharSequence?) -> Unit) {
                asked += 1
                done(given, null)
            }
        }
        ShadowLog.clear()
    }

    @After
    fun back() {
        open.forEach { runCatching { it.pause().stop().destroy() } }
        KeptKeys.use(null)
        PhoneLock.used = PhoneLock.Android
        file.delete()
    }

    @Test
    fun theWindowIsSecureBeforeAnythingIsDrawn() {
        val made = Robolectric.buildActivity(RecoveryKeyActivity::class.java, scanned()).create()
        open += made
        assertTrue("no screenshot, screen recording, screen sharing or Recents picture", made.get().window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
        made.start().resume().visible()
        assertTrue(made.get().window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
    }

    @Test
    fun everyViewThatHoldsALetterIsSealedBothWays() {
        val screen = show(scanned())
        val holding = views(screen).filter(::holdsKey)
        // Five rows, said by TalkBack, and the five letter lines in them.
        assertTrue("the key is on the screen: ${holding.size} views hold it", holding.size >= 2 * GROUPS.size)
        for (view in holding) {
            val info = view.createAccessibilityNodeInfo()
            assertTrue("$view: Android 14 hands it only to a person's own accessibility tools", view.isAccessibilityDataSensitive)
            assertTrue("$view: below 14, its node says it is sealed", info.extras.getBoolean(Sealed.EXTRA))
            assertTrue("$view: :control reads it as sealed", NodeAdapter(info).isSealed)
            assertEquals("$view: no autofill service gets it", View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS, view.importantForAutofill)
            assertEquals("$view: no content capture gets it", View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS, view.importantForContentCapture)
        }
    }

    @Test
    fun anAgentListingTheScreenGetsNoLetter() {
        val screen = show(scanned())
        val listing = Elements.list(ViewNode(screen), screen.width, screen.height)
        val said = listing.elements.joinToString("\n") { "${it.role} ${it.label} ${it.value.orEmpty()}" }
        assertTrue("the listing reads the screen at all: $said", said.contains("Recovery key of ROG Strix G731GV"))
        assertTrue("and its press: $said", said.contains("Keep on this phone"))
        assertNoKey(said)
    }

    @Test
    fun whileTheKeyIsUpTheTouchServiceKnowsIt() {
        val made = Robolectric.buildActivity(RecoveryKeyActivity::class.java, scanned()).create()
        open += made
        assertFalse(Sealed.onScreen)
        made.start()
        assertTrue("from the moment it can be seen, no agent screenshot and no read of this app", Sealed.onScreen)
        made.resume().visible().pause().stop()
        assertFalse("out of sight, the rest of the app is the agent's to read again", Sealed.onScreen)
    }

    @Test
    fun talkBackSaysEachGroupLetterByLetter() {
        val screen = show(scanned())
        GROUPS.forEachIndexed { index, group ->
            val words = "Group ${index + 1}: ${group.toList().joinToString(" ")}"
            val row = views(screen).singleOrNull { it.contentDescription?.toString() == words }
            assertNotNull("one row says \"$words\"", row)
            row!!
            assertTrue(row.isScreenReaderFocusable)
            assertEquals(View.IMPORTANT_FOR_ACCESSIBILITY_YES, row.importantForAccessibility)
            // Sensitive data is still handed to a person's own tools; hidden from them, the row would say nothing.
            assertTrue(row.isAccessibilityDataSensitive)
            assertTrue(row.isShown)
        }
    }

    @Test
    fun theLettersCannotBeSelectedOrCopied() {
        val screen = show(scanned())
        val lines = views(screen).filterIsInstance<TextView>().filter { line -> GROUPS.any { it in line.text.toString() } }
        assertEquals(GROUPS.size, lines.size)
        for (line in lines) {
            assertFalse("no selection handles", line.isTextSelectable)
            assertFalse("no long press menu", line.isLongClickable)
            assertFalse("nothing for a service to copy", line.createAccessibilityNodeInfo().actionList.contains(AccessibilityNodeInfo.AccessibilityAction.ACTION_COPY))
        }
    }

    @Test
    fun keepingWritesItOnlyWrappedWhereNoBackupGoes() {
        val screen = show(scanned())
        press(screen, "Keep on this phone")
        assertTrue(file.isFile)
        val written = file.readText()
        assertNoKey(written)
        assertTrue(String(KeyWrap { wrapping }.unwrap(written)!!).contains(LETTERS))
        // This phone's own keeper keeps its file in the same place.
        KeptKeys.use(null)
        val own = KeptKeys::class.java.getDeclaredField("file").apply { isAccessible = true }.get(KeptKeys.on(app))
        assertEquals(File(app.noBackupFilesDir, KeptKeys.FILE), own)
        assertTrue("after keeping, the PC's group is there to read without another step", views(screen).any { it.contentDescription?.toString() == "Group 3: D I C B N" })
    }

    @Test
    fun aKeptKeyIsShownOnlyAfterThePhonesLock() {
        KeptKeys.on(app).keep(RecoveryKey(LETTERS, "ROG Strix G731GV"))
        given = false
        val refused = show(RecoveryKeyActivity.intent(app))
        assertEquals("asked once as it came into sight", 1, asked)
        assertNoKey(everythingSaid(refused))
        given = true
        press(refused, "Show the key")
        assertEquals(2, asked)
        assertTrue(views(refused).any { it.contentDescription?.toString() == "Group 1: H B J U F" })
        // Out of sight and back: asked again.
        open.last().pause().stop()
        assertNoKey(everythingSaid(refused.rootView))
        open.last().restart().resume()
        idle()
        assertEquals(3, asked)
    }

    @Test
    fun whatAndroidKeepsOfTheScreenHoldsNoLetter() {
        KeptKeys.on(app).keep(RecoveryKey(LETTERS, "ROG Strix G731GV"))
        val screen = show(RecoveryKeyActivity.intent(app))
        assertTrue(views(screen).any { it.contentDescription?.toString() == "Group 1: H B J U F" })
        val saved = Bundle()
        open.last().saveInstanceState(saved)
        assertNoKey(deep(saved))
        assertNoKey(deep(open.last().get().intent.extras ?: Bundle()))
    }

    @Test
    fun theLinkTravelsInNoIntentAndNoLogAndNothingElseGetsIt() {
        val link = Robolectric.buildActivity(KeyLinkActivity::class.java, Intent(Intent.ACTION_VIEW, Uri.parse(LINK))).create()
        val next = shadowOf(app).nextStartedActivity
        assertNotNull("the link opens the key's screen", next)
        assertEquals(RecoveryKeyActivity::class.java.name, next.component?.className)
        assertNull("the key's screen gets no link", next.data)
        assertNoKey(next.toUri(Intent.URI_INTENT_SCHEME))
        @Suppress("DEPRECATION")
        assertNoKey(next.extras?.keySet()?.joinToString { "$it=${next.extras?.get(it)}" }.orEmpty())
        assertTrue(link.get().isFinishing)
        val screen = show(next)
        press(screen, "Keep on this phone")
        open.last().pause().stop()
        assertNoKey(ShadowLog.getLogs().joinToString("\n") { "${it.tag} ${it.msg} ${it.throwable}" })
        assertTrue(shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications.isEmpty())
        assertFalse(app.getSystemService(ClipboardManager::class.java).hasPrimaryClip())
    }

    @Test
    fun theLinksScreenLeavesNoTraceInRecentsAndTheKeysScreenTakesNoOtherApp() {
        // The manifest this build ships, as merged: Robolectric's own reading of it leaves persistableMode out.
        val link = activity(KeyLinkActivity::class.java.name)
        // Android writes a task's first intent, link and all, to its own disk: never this one's.
        assertEquals("persistNever", link.getAttribute("android:persistableMode"))
        assertEquals("true", link.getAttribute("android:excludeFromRecents"))
        assertEquals("true", link.getAttribute("android:noHistory"))
        assertEquals("", link.getAttribute("android:taskAffinity"))
        assertTrue(link.hasAttribute("android:taskAffinity"))
        assertEquals("no other app opens the key's screen, or hands it a key", "false", activity(RecoveryKeyActivity::class.java.name).getAttribute("android:exported"))
    }

    // --- The screen -------------------------------------------------------------------------------------------------

    private fun scanned(): Intent = RecoveryKeyActivity.scanned(app, KeyLink.read(LINK))

    private fun show(intent: Intent): View {
        val made = Robolectric.buildActivity(RecoveryKeyActivity::class.java, intent).setup()
        open += made
        val decor = made.get().window.decorView
        // What the window manager tells a window on a phone once it is up, which Robolectric's does not: until then no
        // node of it is visible to a service, and a listing would be empty whatever it held.
        decor.parent.javaClass.getMethod("dispatchAppVisibility", Boolean::class.javaPrimitiveType).invoke(decor.parent, true)
        idle()
        return decor
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    // An activity of the merged manifest, which the Android Gradle plugin names to Robolectric in test_config.properties.
    private fun activity(name: String): Element {
        val config = Properties().apply { SealedKeyTest::class.java.classLoader!!.getResourceAsStream("com/android/tools/test_config.properties")!!.use(::load) }
        val manifest = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File(config.getProperty("android_merged_manifest")))
        val all = manifest.getElementsByTagName("activity")
        return (0 until all.length).map { all.item(it) as Element }.single { it.getAttribute("android:name") == name }
    }

    private fun press(screen: View, words: String) {
        val press = views(screen).filterIsInstance<TextView>().single { it.text.toString() == words }
        assertTrue(press.performClick())
        idle()
    }

    private fun views(root: View): List<View> = buildList {
        fun each(view: View) {
            add(view)
            if (view is ViewGroup) for (index in 0 until view.childCount) each(view.getChildAt(index))
        }
        each(root)
    }

    // Everything a Bundle holds, the Bundles in it too, as text.
    @Suppress("DEPRECATION")
    private fun deep(bundle: Bundle): String = bundle.keySet().joinToString("\n") { key ->
        when (val value = bundle.get(key)) {
            is Bundle -> "$key=${deep(value)}"
            is android.util.SparseArray<*> -> "$key=" + (0 until value.size()).joinToString { "${value.valueAt(it)}" }
            else -> "$key=$value"
        }
    }

    private fun holdsKey(view: View): Boolean {
        val words = listOfNotNull((view as? TextView)?.text, view.contentDescription).joinToString(" ")
        return GROUPS.any { it in words || it.toList().joinToString(" ") in words }
    }

    private fun everythingSaid(root: View): String = views(root).joinToString("\n") { listOfNotNull((it as? TextView)?.text, it.contentDescription).joinToString(" ") }

    private fun assertNoKey(text: String) {
        for (group in GROUPS) {
            assertFalse("\"$group\" is in: $text", group in text)
            assertFalse("\"$group\", spelled, is in: $text", group.toList().joinToString(" ") in text)
        }
    }

    /**
     * A view as :control's touch service gets it: the node Android makes of it, read through [NodeAdapter] as the service
     * reads every node. Its children are all the view's own, more than Android would hand a service.
     */
    private class ViewNode(private val view: View, override val parent: UiNode? = null) : UiNode {
        private val node = NodeAdapter(view.createAccessibilityNodeInfo())
        override val packageName get() = node.packageName
        override val className get() = node.className
        override val text get() = node.text
        override val contentDescription get() = node.contentDescription
        override val hintText get() = node.hintText
        override val bounds: Bounds get() = node.bounds
        override val isVisibleToUser get() = node.isVisibleToUser
        override val isClickable get() = node.isClickable
        override val isLongClickable get() = node.isLongClickable
        override val isEditable get() = node.isEditable
        override val isFocusable get() = node.isFocusable
        override val isFocused get() = node.isFocused
        override val isCheckable get() = node.isCheckable
        override val isChecked get() = node.isChecked
        override val isEnabled get() = node.isEnabled
        override val isScrollable get() = node.isScrollable
        override val isPassword get() = node.isPassword
        override val isShowingHint get() = node.isShowingHint
        override val isSealed get() = node.isSealed
        override val children: List<UiNode>
            get() = (view as? ViewGroup)?.let { group -> (0 until group.childCount).map { ViewNode(group.getChildAt(it), this) } }.orEmpty()

        override fun refresh() = true

        override fun click() = false

        override fun longClick() = false

        override fun setText(text: String) = false

        override fun requestFocus() = false

        override fun scroll(direction: ScrollDirection) = false
    }

    private companion object {
        const val LETTERS = "HBJUFRFKVRDICBNIJLJJVIEEK"
        const val LINK = "https://intentic.dev/phone/key#$LETTERS&ROG+Strix+G731GV"
        val GROUPS = LETTERS.chunked(5)
    }
}
