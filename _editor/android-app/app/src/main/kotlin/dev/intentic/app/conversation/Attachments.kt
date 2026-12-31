package dev.intentic.app.conversation

import android.Manifest
import android.app.Dialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.provider.Settings
import android.text.format.Formatter
import android.util.Log
import android.view.Gravity
import android.view.View
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import dev.intentic.app.R
import dev.intentic.app.core.Calls
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestUploadInner
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.showOverSandbox
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Files staged for the next message (`useChatAttachments.ts`): the phone's photos, a picture taken now or any of its files
 * ([open]), pasted into the box, or shared into the app from another, then copied into the app's cache and handed to the
 * core, which puts each in the workspace the moment it is staged, or once the sandbox answers, so Send is instant. Each shows over the
 * box until it is sent or removed: in a conversation a chip (a thumbnail for a picture, else its name); in the New agent
 * sheet ([big]) the mock's `.att`, a 44 by 64 thumbnail beside its name and, under it, where it came from and its size.
 * The copy stays in the cache until the file is sent or removed, so a sandbox picked after it was staged gets it too
 * ([uploadAgain]). A file another device staged for the same message ([hold]) shows by its name, with no copy here.
 */
class Attachments(
    private val activity: ComponentActivity,
    private val ui: Ui,
    private val changed: () -> Unit,
    private val trouble: (String) -> Unit,
    private val big: Boolean = false,
) {
    /** One staged file: its workspace path once uploaded, or why it was not. */
    class Staged(val id: String, val name: String, val thumbnail: Bitmap?, val file: File?, val mime: String?, val from: String?) {
        var path: String? = null
        var failed: String? = null
        /** Which upload an answer is for: a sandbox picked since makes the last one's answer stale. */
        internal var round = 0
        /** Staged while the sandbox does not answer: it goes up once it does ([answering]). */
        internal var waits = false
        val uploading: Boolean get() = path == null && failed == null
        val size: Long get() = file?.length() ?: 0L
    }

    private val staged = mutableListOf<Staged>()
    private val chips = ui.row()
    private val main = Handler(Looper.getMainLooper())

    /** The chips, over the field; gone while nothing is staged. */
    val strip = HorizontalScrollView(activity).apply {
        isHorizontalScrollBarEnabled = false
        visibility = View.GONE
        // The sheet's one file spans the row, its × at the far end; several scroll sideways.
        isFillViewport = big
        addView(chips.apply { if (!big) setPadding(ui.dp(8), ui.dp(8), ui.dp(8), 0) })
    }

    private val files = launcher("composer-attach", ActivityResultContracts.GetMultipleContents()) { uris -> uris.forEach { take(it, null) } }
    private val photos = launcher("composer-photos", ActivityResultContracts.PickMultipleVisualMedia()) { uris -> uris.forEach { take(it, null) } }

    // What the camera wrote is found on disk rather than remembered: Android may end the app while the camera has the screen,
    // and the picture is then handed to the one started after it.
    private val shot = launcher("composer-camera", ActivityResultContracts.TakePicture()) { took ->
        // One backed out of leaves an empty file, or none.
        val (made, empty) = shots().listFiles().orEmpty().partition { it.length() > 0 }
        empty.forEach(File::delete)
        val file = made.maxByOrNull { it.lastModified() }.takeIf { took } ?: return@launcher
        copier.execute {
            val picture = thumbnail(file)
            main.post { stageFile(file, "photo.jpg", "image/jpeg", null, picture) }
        }
    }

    // Registered without the activity's lifecycle, so a composer built after the screen started (the New agent sheet,
    // made once the board's first frame is up) can still register; let go of when the activity is destroyed.
    private fun <I, O> launcher(key: String, contract: ActivityResultContract<I, O>, then: (O) -> Unit): ActivityResultLauncher<I> =
        activity.activityResultRegistry.register(key, contract, then).also { launcher ->
            activity.lifecycle.addObserver(object : DefaultLifecycleObserver {
                override fun onDestroy(owner: LifecycleOwner) = launcher.unregister()
            })
        }

    val paths: List<String> get() = staged.mapNotNull { it.path }
    val any: Boolean get() = staged.isNotEmpty()
    val first: String? get() = staged.firstOrNull()?.name
    val uploading: Boolean get() = staged.any { it.uploading }
    val failed: Boolean get() = staged.any { it.failed != null }

    /**
     * Where from: the phone's photos (Android's own picker, which needs no permission), its camera, or any file. Asked here
     * rather than by Android's chooser, which lists the apps that could answer, not the three things a person is after.
     */
    fun open() {
        PickSheet(activity, ui, activity.getString(R.string.chat_chat_pane_attach_files)).fill { sheet ->
            fun from(label: Int, icon: Int, pick: () -> Unit) = sheet.row(activity.getString(label), icon = icon) {
                sheet.dismiss()
                pick()
            }
            from(R.string.chat_chat_attachment_strip_photos, R.drawable.glyph_image) { photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)) }
            if (activity.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) from(R.string.sandbox_device_camera_title, R.drawable.ic_camera) { shoot() }
            from(R.string.shared_files, R.drawable.glyph_file) { files.launch("*/*") }
        }.show()
    }

    // Android refuses the camera's own app to one that names CAMERA in its manifest (calls do) and has not been let use it.
    // Refused for good, it answers by itself, and only its settings give the camera back.
    private var refusedOnce = false
    private val camera = launcher("composer-camera-leave", ActivityResultContracts.RequestPermission()) { let ->
        if (let) shoot() else if (!refusedOnce && !mayExplain()) {
            activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null)))
        }
    }

    // Android's word that it was refused once and may be asked for again.
    private fun mayExplain() = activity.shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)

    // The camera writes into the app's cache through its FileProvider, the one place another app may write for it.
    private fun shoot() {
        if (activity.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            refusedOnce = mayExplain()
            return camera.launch(Manifest.permission.CAMERA)
        }
        val file = File(shots(), "photo-${System.currentTimeMillis()}.jpg")
        try {
            shot.launch(FileProvider.getUriForFile(activity, "${activity.packageName}.files", file))
        } catch (error: ActivityNotFoundException) {
            Log.w("Attachments", "no camera app", error)
        }
    }

    private fun shots() = File(activity.cacheDir, "camera").apply { mkdirs() }

    /**
     * Files another app shared ([from], its name, when known), staged and uploading at once as picked ones are. [held] is
     * what lends the right to read them (a paste's payload), kept until they are copied.
     */
    fun share(uris: List<Uri>, from: String?, held: Any? = null) {
        uris.forEach { take(it, from) }
        if (held == null) return
        lent += held
        // The copies are made one after another, so this is after the last of them.
        copier.execute { main.post { lent -= held } }
    }

    private val lent = mutableListOf<Any>()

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

    /** Staged again, ahead of anything staged since: a send that was refused, or another composer's, its uploads begun anew. */
    fun putBack(items: List<Staged>) {
        staged.addAll(0, items)
        // The answer to one still on its way would redraw the composer it came from.
        items.filter { it.uploading }.forEach(::upload)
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

    /** The sandbox answers: what was staged while it did not goes up. */
    fun answering() = staged.filter { it.waits }.forEach(::upload)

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
            val picture = if (copied && mime?.startsWith("image/") == true) thumbnail(file) else null
            main.post {
                if (copied) {
                    stageFile(file, name, mime, from, picture)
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
    private fun stageFile(file: File, name: String, mime: String?, from: String?, thumbnail: Bitmap?) {
        val item = Staged(UUID.randomUUID().toString(), name, thumbnail, file, mime, from)
        staged += item
        upload(item)
        redraw()
    }

    private fun upload(item: Staged) {
        val file = item.file ?: return
        val round = ++item.round
        item.waits = AppState.snapshot.link !is LinkState.Live
        if (item.waits) return
        Calls.send(Request.Upload(RequestUploadInner(file = file.absolutePath, name = item.name))) { outcome ->
            if (item.round != round) return@send
            when (outcome) {
                is Outcome.Uploaded -> item.path = outcome.content.path
                is Outcome.Failed -> item.failed = outcome.content.message
                else -> item.failed = activity.getString(R.string.chat_chat_attachment_strip_upload_failed)
            }
            redraw()
            // The chip says that it failed, and [trouble] why.
            (outcome as? Outcome.Failed)?.let { trouble(it.content.message) }
        }
    }

    private fun discard(item: Staged) {
        item.round++
        val file = item.file ?: return
        file.delete()
        file.parentFile?.takeIf { it.name != "camera" }?.delete()
    }

    // No smaller than [side] either way, the way up it was taken: a phone writes that beside the picture, which only the
    // newer decoder reads. Off the main thread, since a camera's picture is twelve megapixels and more.
    private fun thumbnail(file: File, side: Int = THUMB): Bitmap? = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return@runCatching ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.setTargetSampleSize((minOf(info.size.width, info.size.height) / side).coerceAtLeast(1))
            }
        }
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.absolutePath, bounds)
        var sample = 1
        while (bounds.outWidth / (sample * 2) >= side && bounds.outHeight / (sample * 2) >= side) sample *= 2
        BitmapFactory.decodeFile(file.absolutePath, BitmapFactory.Options().apply { inSampleSize = sample })
    }.getOrNull()

    // A picture over the whole screen, to see that it is the one meant before it goes; a press or Back puts it away.
    private fun look(item: Staged) {
        val file = item.file ?: return
        val dialog = Dialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
        val view = ImageView(activity).apply {
            setImageBitmap(item.thumbnail)
            contentDescription = item.name
            setOnClickListener { dialog.dismiss() }
        }
        dialog.setContentView(view)
        dialog.showOverSandbox(activity)
        copier.execute { thumbnail(file, activity.resources.displayMetrics.widthPixels)?.let { main.post { view.setImageBitmap(it) } } }
    }

    // A file that did not make it, sent up again from the copy here.
    private fun retry(item: Staged) {
        item.failed = null
        upload(item)
        redraw()
    }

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
            item.failed != null -> failure(item)
            item.uploading -> activity.getString(R.string.chat_composer_intent_refused_uploading)
            else -> null
        }
        val words = ui.column(name).apply {
            status?.let { addView(ui.text(it, Ui.Type.META, if (item.failed != null) R.color.danger else R.color.subtle).apply { maxLines = 1 }) }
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
            minimumHeight = ui.dp(48)
            pressed(item, status)
        }
    }

    // What failed, and that a press tries it again where the copy to send is still here.
    private fun failure(item: Staged): String = listOfNotNull(
        activity.getString(R.string.chat_chat_attachment_strip_upload_failed),
        activity.getString(R.string.ui_action_try_again).takeIf { item.file != null },
    ).joinToString(" · ")

    // The file as one stop for TalkBack, its × another. A press tries a failed one again and shows a picture whole.
    private fun View.pressed(item: Staged, said: String?) {
        contentDescription = listOfNotNull(item.name, said).joinToString(", ")
        isFocusable = true
        val press: (() -> Unit)? = when {
            item.file == null -> null
            item.failed != null -> ({ retry(item) })
            item.thumbnail != null -> ({ look(item) })
            else -> null
        }
        press?.let { go -> setOnClickListener { go() } }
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
            bad -> failure(item)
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
            pressed(item, said)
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
