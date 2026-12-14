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
import android.view.View
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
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
 * phone's photos, its files and its camera, then copied into the app's cache and handed to the core, which puts each in
 * the workspace the moment it is picked, so Send is instant. Each shows as a chip over the box: a thumbnail for a
 * picture, else its name, until it is sent or removed.
 */
class Attachments(private val activity: ComponentActivity, private val ui: Ui, private val changed: () -> Unit) {
    /** One staged file: its workspace path once uploaded, or why it was not. */
    class Staged(val id: String, val name: String, val thumbnail: Bitmap?) {
        var path: String? = null
        var failed: String? = null
        val uploading: Boolean get() = path == null && failed == null
    }

    private val staged = mutableListOf<Staged>()
    private val chips = ui.row()
    private val main = Handler(Looper.getMainLooper())
    private var camera: File? = null

    /** The chips, over the field; gone while nothing is staged. */
    val strip = HorizontalScrollView(activity).apply {
        isHorizontalScrollBarEnabled = false
        visibility = View.GONE
        addView(chips.apply { setPadding(ui.dp(8), ui.dp(8), ui.dp(8), 0) })
    }

    private val picker = activity.activityResultRegistry.register("composer-attach", activity, ActivityResultContracts.StartActivityForResult()) { result ->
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
                picked.forEach(::take)
            }
            shot != null && shot.length() > 0 -> stageFile(shot, shot.name, "image/jpeg")
            else -> shot?.delete()
        }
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

    /** Forgets what was staged: sent with a message, or the screen's composer cleared. */
    fun clear() {
        staged.clear()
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

    private fun take(uri: Uri) {
        val resolver = activity.contentResolver
        copier.execute {
            val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(0) else null
            } ?: uri.lastPathSegment ?: "file"
            val dir = File(activity.cacheDir, "attach/${UUID.randomUUID()}").apply { mkdirs() }
            val file = File(dir, name.substringAfterLast('/'))
            val copied = runCatching {
                resolver.openInputStream(uri)?.use { input -> file.outputStream().use { input.copyTo(it) } } != null
            }.getOrDefault(false)
            main.post {
                if (copied) {
                    stageFile(file, name, resolver.getType(uri))
                } else {
                    val failed = Staged(UUID.randomUUID().toString(), name, null).apply { this.failed = activity.getString(R.string.chat_chat_attachment_strip_upload_failed) }
                    staged += failed
                    redraw()
                }
            }
        }
    }

    // The file is the core's to read now: it sends it to the workspace and the copy here is deleted once it went.
    private fun stageFile(file: File, name: String, mime: String?) {
        val item = Staged(UUID.randomUUID().toString(), name, if (mime?.startsWith("image/") == true) thumbnail(file) else null)
        staged += item
        redraw()
        Calls.send(Request.Upload(RequestUploadInner(file = file.absolutePath, name = name))) { outcome ->
            when (outcome) {
                is Outcome.Uploaded -> item.path = outcome.content.path
                is Outcome.Failed -> item.failed = outcome.content.message
                else -> item.failed = activity.getString(R.string.chat_chat_attachment_strip_upload_failed)
            }
            file.delete()
            file.parentFile?.takeIf { it.name != "camera" }?.delete()
            redraw()
        }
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
        staged.forEach { chips.addView(chip(it)) }
        strip.visibility = if (staged.isEmpty()) View.GONE else View.VISIBLE
        changed()
    }

    private fun chip(item: Staged): View {
        val name = ui.text(item.name, 13f, 500, if (item.failed != null) R.color.danger else R.color.content).apply {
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
            status?.let { addView(ui.text(it, 11f, 400, if (item.failed != null) R.color.danger else R.color.subtle)) }
            setPadding(ui.dp(8), 0, 0, 0)
        }
        val remove = ui.iconButton(R.drawable.ic_clear, activity.getString(R.string.chat_chat_file_chip_remove_attachment)) {
            staged.remove(item)
            redraw()
        }.apply { layoutParams = LinearLayout.LayoutParams(ui.dp(44), ui.dp(48)) }
        return ui.row().apply {
            setPadding(ui.dp(4), 0, 0, 0)
            background = ui.surface(R.color.overlay, radius = 10, stroke = if (item.failed != null) R.color.danger else R.color.line)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginEnd = ui.dp(8) }
            item.thumbnail?.let { bitmap ->
                addView(ImageView(activity).apply {
                    setImageBitmap(bitmap)
                    scaleType = ImageView.ScaleType.CENTER_CROP
                    clipToOutline = true
                    outlineProvider = android.view.ViewOutlineProvider.BACKGROUND
                    background = ui.surface(R.color.card, radius = 6)
                    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                    layoutParams = LinearLayout.LayoutParams(ui.dp(36), ui.dp(36))
                })
            }
            addView(words)
            addView(remove)
        }
    }

    private companion object {
        /** A thumbnail's longest side in pixels, near what the chip draws on a dense screen. */
        const val THUMB = 160

        /** Copies off the main thread, one at a time in the order they were picked, for every screen alike. */
        val copier = Executors.newSingleThreadExecutor()
    }
}
