package dev.intentic.app.recovery

import android.content.Context
import dev.intentic.app.secret.KeyWrap
import dev.intentic.app.secret.KeystoreKey
import java.io.File
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

/**
 * The recovery keys this phone keeps, one per PC scanned, in one [file] only [wrap] can open: AES-GCM under a key of the
 * Android Keystore (secret/KeystoreKey.kt), which never leaves this phone. The file is in noBackupFilesDir, so no backup
 * and no new phone gets it, and it is no part of the core's store, so signing out, another account or no sandbox at all
 * leave it as it is. Nothing here sends, logs or copies a key.
 *
 * The same key scanned again changes nothing. A key whose PC already has another under the same name is kept beside it:
 * the link cannot tell a PC that has a new key from a second PC of the same model, and dropping a key that still opens a
 * disk loses that disk. The newer comes first, and the older says so ([Kept.older]).
 */
class KeptKeys(private val file: File, private val wrap: KeyWrap, private val clock: () -> Long = System::currentTimeMillis) {
    /** One key, with when this phone kept it, and whether another of the same PC's name was kept after it. */
    data class Kept(val key: RecoveryKey, val kept: Long, val older: Boolean) {
        override fun toString(): String = "Kept(${key.pc ?: "unnamed"}, $kept)"
    }

    /** What the file holds: the keys, newest first; or a file this phone can no longer open (its Keystore key is gone). */
    sealed interface Shelf {
        data class Keys(val keys: List<Kept>) : Shelf

        data object Unreadable : Shelf
    }

    enum class Keeping { KEPT, ALREADY }

    @Serializable
    private data class Entry(val letters: String, val pc: String? = null, val kept: Long)

    // How many there are as last read or written (only this app writes the file), -1 for a file that cannot be opened, and
    // null before the first look. A count, never the keys: they are read from the file each time they are shown.
    @Volatile private var counted: Int? = null

    @Synchronized
    fun read(): Shelf = (entries()?.let { Shelf.Keys(shelved(it)) } ?: Shelf.Unreadable).also { counted = (it as? Shelf.Keys)?.keys?.size ?: -1 }

    /** How many are kept, or null when the file cannot be opened. */
    fun count(): Int? = (counted ?: read().let { counted })?.takeIf { it >= 0 }

    /**
     * Keeps [key]; [Keeping.ALREADY] when its letters are kept already, which writes nothing. A file that cannot be opened is
     * set aside whole, never written over, and the key starts a new one.
     */
    @Synchronized
    fun keep(key: RecoveryKey): Keeping {
        val before = entries() ?: emptyList<Entry>().also { setAside() }
        if (before.any { it.letters == key.letters }) return Keeping.ALREADY
        write(before + Entry(key.letters, key.pc, clock()))
        return Keeping.KEPT
    }

    /** Forgets the key of these [letters]; the others stay. */
    @Synchronized
    fun remove(letters: String) {
        val before = entries() ?: return
        write(before.filterNot { it.letters == letters })
    }

    // Null when there is a file this key cannot open; empty when there is none.
    private fun entries(): List<Entry>? {
        if (!file.isFile) return emptyList()
        val plain = wrap.unwrap(file.readText()) ?: return null
        return try {
            JSON.decodeFromString(LIST, plain.decodeToString())
        } catch (unreadable: SerializationException) {
            null
        } catch (unreadable: IllegalArgumentException) {
            null
        }
    }

    private fun shelved(entries: List<Entry>): List<Kept> {
        val newest = entries.sortedByDescending { it.kept }
        return newest.mapIndexed { index, entry ->
            val older = entry.pc != null && newest.subList(0, index).any { it.pc == entry.pc }
            Kept(RecoveryKey(entry.letters, entry.pc), entry.kept, older)
        }
    }

    // Written aside and renamed over, so a process killed mid-write leaves the old list or the new one, never half.
    private fun write(entries: List<Entry>) {
        val partial = File(file.parentFile, "${file.name}.partial")
        partial.writeText(wrap.wrap(JSON.encodeToString(LIST, entries).encodeToByteArray()))
        check(partial.renameTo(file)) { "could not keep the recovery keys in ${file.path}" }
        counted = entries.size
    }

    private fun setAside() {
        if (file.isFile) file.renameTo(File(file.parentFile, "${file.name}.unreadable"))
    }

    companion object {
        private val JSON = Json { ignoreUnknownKeys = true }
        private val LIST = ListSerializer(Entry.serializer())

        @Volatile private var shared: KeptKeys? = null

        /** This phone's, in noBackupFilesDir. */
        fun on(context: Context): KeptKeys =
            shared ?: synchronized(this) {
                shared ?: KeptKeys(File(context.applicationContext.noBackupFilesDir, FILE), KeyWrap(KeystoreKey::recoveryKeys)).also { shared = it }
            }

        /** A preview's or a test's, in place of this phone's. */
        fun use(keys: KeptKeys?) {
            shared = keys
        }

        const val FILE = "recovery-keys"
    }
}
