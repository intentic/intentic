package dev.intentic.app.conversation

import android.content.ClipData
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.text.format.Formatter
import android.view.Gravity
import android.view.View
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import dev.intentic.app.R
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestUploadInner
import dev.intentic.app.ui.Ui
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Files staged for the next message (`useChatAttachments.ts`): picked through Android's own chooser, which offers the
 * phone's photos, its files and its camera, or shared into the app from another, then copied into the app's cache and
 * handed to the core, which puts each in the workspace the moment it is staged, so Send is instant. Each shows over the
 * box until it is sent or removed: in a conversation a chip (a thumbnail for a picture, else its name); in the New agent
 * sheet ([big]) the mock's `.att`, a 44 by 64 thumbnail beside its name and, under it, where it came from and its size.
 * The copy stays in the cache until the file is sent or removed, so a sandbox picked after it was staged gets it too
 * ([uploadAgain]). A file another device staged for the same message ([hold]) shows by its name, with no copy here.
 */
class Attachments(
    private val activity: ComponentActivity,
    private val ui: Ui,
    private val changed: () -> Unit,
    private val big: Boolean = false,
) {
    /** One staged file: its workspace path once uploaded, or why it was not. */
    class Staged(val id: String, val name: String, val thumbnail: Bitmap?, val file: File?, val mime: String?, val from: String?) {
        var path: String? = null
        var failed: String? = null
        /** Which upload an answer is for: a sandbox picked since makes the last one's answer stale. */
        internal var round = 0
        val uploading: Boolean get() = path == null && failed == null
        val size: Long get() = file?.length() ?: 0L
    }

    private val staged = mutableListOf<Staged>()
    private val chips = ui.row()
    private val main = Handler(Looper.getMainLooper())
    private var camera: File? = null

    /** The chips, over the field; gone while nothing is staged. */
    val strip = HorizontalScrollView(activity).apply {
        isHorizontalScrollBarEnabled = false
        visibility = View.GONE
        // The sheet's one file spans the row, its × at the far end; several scroll sideways.
        isFillViewport = big
        addView(chips.apply { if (!big) setPadding(ui.dp(8), ui.dp(8), ui.dp(8), 0) })
    }

    // Registered without the activity's lifecycle, so a composer built after the screen started (the New agent sheet,
    // made once the board's first frame is up) can still register; let go of when the activity is destroyed.
    private val picker = activity.activityResultRegistry.register("composer-attach", ActivityResultContracts.StartActivityForResult()) { result ->
        val shot = camera
        camera = null
        if (result.resultCode != android.app.Activity.RESULT_OK) {
            shot?.delete()
            return@register
        }
        val picked = buildList {
            result.data?.clipData?.let { clip -> (0 until clip.itemCount).forEach { add(clip.getItemAt(it).uri) } }
            result.data?.data?.let { if (it !in this) add(it) }
        }
        when {
            picked.isNotEmpty() -> {
                shot?.takeIf { it.length() == 0L }?.delete()
                picked.forEach { take(it, null) }
            }
            shot != null && shot.length() > 0 -> stageFile(shot, shot.name, "image/jpeg", null)
            else -> shot?.delete()
        }
    }.also { launcher ->
        activity.lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onDestroy(owner: LifecycleOwner) = launcher.unregister()
        })
    }

    val paths: List<String> get() = staged.mapNotNull { it.path }
    val any: Boolean get() = staged.isNotEmpty()
    val uploading: Boolean get() = staged.any { it.uploading }
    val failed: Boolean get() = staged.any { it.failed != null }

    /** Android's chooser: any file, several at once, and the camera beside them. */
    fun open() {
        val files = Intent(Intent.ACTION_GET_CONTENT).apply {
            type = "*/*"
            addCategory(Intent.CATEGORY_OPENABLE)
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        }
        val chooser = Intent.createChooser(files, activity.getString(R.string.chat_chat_pane_attach_files))
        cameraIntent()?.let { chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(it)) }
        picker.launch(chooser)
    }

    /** Files another app shared ([from], its name, when known), staged and uploading at once as picked ones are. */
    fun share(uris: List<Uri>, from: String?) = uris.forEach { take(it, from) }

    /** Forgets what was staged, its copies with it: sent with a message, or the screen's composer cleared. */
    fun clear() {
        staged.forEach(::discard)
        staged.clear()
        redraw()
    }

    /** The draft's files as they now stand, by workspace path: one staged here stays as it is, and so does one still on its way. */
    fun hold(paths: List<String>) {
        if (paths == this.paths) return
        val (here, waiting) = staged.partition { it.path != null }
        here.filter { it.path !in paths }.forEach(::discard)
        staged.clear()
        paths.mapTo(staged) { path ->
            here.firstOrNull { it.path == path }
                ?: Staged(UUID.randomUUID().toString(), path.substringAfterLast('/'), null, null, null, null).apply { this.path = path }
        }
        staged += waiting
        redraw()
    }

    /** What is staged, handed over and gone from the strip: sent, its copies kept until [forget] or [putBack]. */
    fun takeAll(): List<Staged> = staged.toList().also {
        staged.clear()
        redraw()
    }

    /** Staged again, ahead of anything staged since: a send that was refused. */
    fun putBack(items: List<Staged>) {
        staged.addAll(0, items)
        redraw()
    }

    /** The copies of files that went with a message, deleted. */
    fun forget(items: List<Staged>) = items.forEach(::discard)

    /**
     * Every staged file to the workspace again: another sandbox is open, and the last copy went to the one before, where
     * a file with no copy here stays.
     */
    fun uploadAgain() {
        staged.removeAll { it.path != null && it.file?.exists() != true }
        staged.forEach { item ->
            if (item.file?.exists() == true) {
                item.path = null
                item.failed = null
                upload(item)
            }
        }
        redraw()
    }

    // The camera writes into the app's cache through its FileProvider, the one place another app may write for it.
    private fun cameraIntent(): Intent? {
        val dir = File(activity.cacheDir, "camera").apply { mkdirs() }
        val file = File(dir, "photo-${System.currentTimeMillis()}.jpg")
        val uri = runCatching { FileProvider.getUriForFile(activity, "${activity.packageName}.files", file) }.getOrNull() ?: return null
        camera = file
        return Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
            putExtra(MediaStore.EXTRA_OUTPUT, uri)
            clipData = ClipData.newRawUri("", uri)
            addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    private fun take(uri: Uri, from: String?) {
        val resolver = activity.contentResolver
        copier.execute {
            val name = runCatching {
                resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) cursor.getString(0) else null
                }
            }.getOrNull() ?: uri.lastPathSegment?.substringAfterLast('/') ?: "file"
            val dir = File(activity.cacheDir, "attach/${UUID.randomUUID()}").apply { mkdirs() }
            val file = File(dir, name.substringAfterLast('/'))
            val copied = runCatching {
                resolver.openInputStream(uri)?.use { input -> file.outputStream().use { input.copyTo(it) } } != null
            }.getOrDefault(false)
            val mime = runCatching { resolver.getType(uri) }.getOrNull()
            main.post {
                if (copied) {
                    stageFile(file, name, mime, from)
                } else {
                    dir.deleteRecursively()
                    val failed = Staged(UUID.randomUUID().toString(), name, null, null, mime, from).apply {
                        this.failed = activity.getString(R.string.chat_chat_attachment_strip_upload_failed)
                    }
                    staged += failed
                    redraw()
                }
            }
        }
    }

    // The file is the core's to read now: it sends it to the workspace. The copy here stays until the file is sent or
    // removed, for another sandbox picked meanwhile.
    private fun stageFile(file: File, name: String, mime: String?, from: String?) {
        val item = Staged(UUID.randomUUID().toString(), name, if (mime?.startsWith("image/") == true) thumbnail(file) else null, file, mime, from)
        staged += item
        upload(item)
        redraw()
    }

    private fun upload(item: Staged) {
        val file = item.file ?: return
        val round = ++item.round
        Calls.send(Request.Upload(RequestUploadInner(file = file.absolutePath, name = item.name))) { outcome ->
            if (item.round != round) return@send
            when (outcome) {
                is Outcome.Uploaded -> item.path = outcome.content.path
                is Outcome.Failed -> item.failed = outcome.content.message
                else -> item.failed = activity.getString(R.string.chat_chat_attachment_strip_upload_failed)
            }
            redraw()
        }
    }

    private fun discard(item: Staged) {
        item.round++
        val file = item.file ?: return
        file.delete()
        file.parentFile?.takeIf { it.name != "camera" }?.delete()
    }

    private fun thumbnail(file: File): Bitmap? = runCatching {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.absolutePath, bounds)
        var sample = 1
        while (bounds.outWidth / (sample * 2) >= THUMB && bounds.outHeight / (sample * 2) >= THUMB) sample *= 2
        BitmapFactory.decodeFile(file.absolutePath, BitmapFactory.Options().apply { inSampleSize = sample })
    }.getOrNull()

    private fun redraw() {
        chips.removeAllViews()
        staged.forEach { chips.addView(if (big) card(it) else chip(it)) }
        strip.visibility = if (staged.isEmpty()) View.GONE else View.VISIBLE
        changed()
    }

    private fun remove(item: Staged) {
        staged.remove(item)
        discard(item)
        redraw()
    }

    private fun chip(item: Staged): View {
        val name = ui.text(item.name, Ui.Type.ITEM, if (item.failed != null) R.color.danger else R.color.content).apply {
            maxLines = 1
            maxWidth = ui.dp(140)
            ellipsize = android.text.TextUtils.TruncateAt.MIDDLE
        }
        val status = when {
            item.failed != null -> activity.getString(R.string.chat_chat_attachment_strip_upload_failed)
            item.uploading -> activity.getString(R.string.chat_composer_intent_refused_uploading)
            else -> null
        }
        val words = ui.column(name).apply {
            status?.let { addView(ui.text(it, Ui.Type.META, if (item.failed != null) R.color.danger else R.color.subtle)) }
            setPadding(ui.dp(8), 0, 0, 0)
        }
        val remove = ui.iconButton(R.drawable.ic_clear, activity.getString(R.string.chat_chat_file_chip_remove_attachment)) { remove(item) }
            .apply { layoutParams = LinearLayout.LayoutParams(ui.dp(44), ui.dp(48)) }
        return ui.row().apply {
            setPadding(ui.dp(4), 0, 0, 0)
            background = ui.surface(R.color.overlay, radius = 10, stroke = if (item.failed != null) R.color.danger else R.color.line)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginEnd = ui.dp(8) }
            item.thumbnail?.let { bitmap -> addView(picture(bitmap, 36, 36, 6)) }
            addView(words)
            addView(remove)
        }
    }

    // The New agent sheet's `.att`: the thumbnail (or a file's glyph on the card's ground) 44 by 64, 8 round in the
    // rule; its name at 13.2/500; where it came from and its size at 12.1 in the muted ink; and a 30dp ×. One file
    // spans the row with the × at its end, as the mock's; several sit side by side, each as wide as its words.
    private fun card(item: Staged): View {
        val bad = item.failed != null
        val alone = staged.size == 1
        val name = ui.text(item.name, Ui.Type.ITEM, if (bad) R.color.danger else R.color.content).apply {
            maxLines = 1
            if (!alone) maxWidth = ui.dp(150)
            ellipsize = android.text.TextUtils.TruncateAt.MIDDLE
        }
        val said = when {
            bad -> activity.getString(R.string.chat_chat_attachment_strip_upload_failed)
            else -> listOfNotNull(
                item.from?.let { activity.getString(R.string.chat_chat_attachment_strip_shared_from, it) },
                item.file?.let { Formatter.formatShortFileSize(activity, item.size) },
                activity.getString(R.string.chat_composer_intent_refused_uploading).takeIf { item.uploading },
            ).joinToString(" · ")
        }
        val words = ui.column(name, ui.text(said, Ui.Type.META, if (bad) R.color.danger else R.color.muted).apply { maxLines = 1 }).apply {
            val width = if (alone) 0 else LinearLayout.LayoutParams.WRAP_CONTENT
            layoutParams = LinearLayout.LayoutParams(width, LinearLayout.LayoutParams.WRAP_CONTENT, if (alone) 1f else 0f).apply {
                marginStart = ui.dp(10)
                marginEnd = ui.dp(4)
            }
        }
        val face = item.thumbnail?.let { picture(it, 44, 64, 8) } ?: ImageView(activity).apply {
            setImageDrawable(ui.icon(R.drawable.glyph_file, R.color.muted))
            scaleType = ImageView.ScaleType.CENTER
            background = ui.surface(R.color.card, radius = 8, stroke = R.color.line)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(ui.dp(44), ui.dp(64))
        }
        // The mock's 30dp ×, inside a whole finger's target.
        val remove = ui.iconButton(R.drawable.ic_clear, activity.getString(R.string.chat_chat_file_chip_remove_attachment)) { remove(item) }
            .apply {
                setImageDrawable(ui.icon(R.drawable.ic_clear, R.color.muted))
                layoutParams = LinearLayout.LayoutParams(ui.dp(44), ui.dp(48))
            }
        return ui.row(face, words, remove).apply {
            gravity = Gravity.CENTER_VERTICAL
            // The file is one stop for TalkBack, its × another.
            contentDescription = "${item.name}, $said"
            isFocusable = true
            layoutParams = if (alone) {
                LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            } else {
                LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginEnd = ui.dp(12) }
            }
        }
    }

    private fun picture(bitmap: Bitmap, width: Int, height: Int, radius: Int): ImageView =
        ImageView(activity).apply {
            setImageBitmap(bitmap)
            scaleType = ImageView.ScaleType.CENTER_CROP
            clipToOutline = true
            outlineProvider = android.view.ViewOutlineProvider.BACKGROUND
            background = ui.surface(R.color.card, radius = radius, stroke = if (big) R.color.line else null)
            // The sheet's thumbnail sits inside its rule, which the picture would otherwise cover.
            if (big) ui.dp(1).let { setPadding(it, it, it, it) }
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(ui.dp(width), ui.dp(height))
        }

    private companion object {
        /** A thumbnail's longest side in pixels, near what the chip draws on a dense screen. */
        const val THUMB = 160

        /** Copies off the main thread, one at a time in the order they were picked, for every screen alike. */
        val copier = Executors.newSingleThreadExecutor()
    }
}
