package dev.intentic.device.store

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.util.concurrent.CopyOnWriteArrayList

/** The two ways the owner picks the link to behave. */
enum class LinkMode(val key: String) {
    /** Connect when the app is opened or the sandbox wakes it, and close after five quiet minutes. */
    ON_DEMAND("on-demand"),

    /** Keep the link up, retrying with the backoff, and start again after boot. */
    STAY("stay"),
}

/**
 * The owner's choices that are not a list: how the link behaves, and whether the agent is paused. While somebody else
 * manages the phone ([managed]) the agent is theirs to stop: nothing pauses it here, whichever switch asks, and the link
 * stays up whatever was chosen before. That choice is kept, and holds again once the phone is let go.
 */
class Settings(private val kv: KeyValue, private val managed: () -> Boolean = { false }) {
    private val pauseListeners = CopyOnWriteArrayList<(Boolean) -> Unit>()

    var mode: LinkMode
        get() = if (managed()) LinkMode.STAY else LinkMode.entries.firstOrNull { it.key == kv.getString("mode") } ?: LinkMode.ON_DEMAND
        set(value) = kv.putString("mode", value.key)

    /** Kept across restarts: a reboot must not quietly end the owner's pause. */
    var paused: Boolean
        get() = kv.getBoolean("paused", false) && !managed()
        set(value) {
            if (value != paused && !managed()) {
                kv.putBoolean("paused", value)
                pauseListeners.forEach { it(value) }
            }
        }

    /** The phone's user accepted being managed, which ends a pause made before. */
    fun endPause() {
        if (kv.getBoolean("paused", false)) {
            kv.putBoolean("paused", false)
            pauseListeners.forEach { it(false) }
        }
    }

    /** The Firebase token this phone can be woken with, when Firebase is configured and Google Play services gave one. */
    var fcmToken: String?
        get() = kv.getString("fcmToken")
        set(value) = kv.putString("fcmToken", value)

    fun onPauseChanged(listener: (Boolean) -> Unit) {
        pauseListeners += listener
    }
}

/** The sandbox this phone is paired with: its address, the card's id, and the durable token (sealed at rest). */
data class Pairing(val sandboxUrl: String, val id: String, val token: String)

class PairingStore(private val kv: KeyValue, private val box: SecretBox) {
    @Volatile
    private var cached: Pairing? = null

    @Volatile
    private var loaded = false

    @Synchronized
    fun get(): Pairing? {
        if (!loaded) {
            cached = read()
            loaded = true
        }
        return cached
    }

    /**
     * Whether a pairing is kept, without opening its token: what a status row reads on the main thread, where the Keystore's
     * first unwrap (tens of milliseconds) must not run. [get] stays the word on whether that token still opens.
     */
    fun held(): Boolean = if (loaded) cached != null else kv.getString("pairing.url") != null && kv.getString("pairing.token") != null

    @Synchronized
    fun save(pairing: Pairing) {
        kv.putString("pairing.url", pairing.sandboxUrl)
        kv.putString("pairing.id", pairing.id)
        kv.putString("pairing.token", box.seal(pairing.token))
        cached = pairing
        loaded = true
    }

    @Synchronized
    fun clear() {
        kv.putString("pairing.url", null)
        kv.putString("pairing.id", null)
        kv.putString("pairing.token", null)
        cached = null
        loaded = true
    }

    private fun read(): Pairing? {
        val url = kv.getString("pairing.url") ?: return null
        val id = kv.getString("pairing.id") ?: return null
        val sealed = kv.getString("pairing.token") ?: return null
        // A token that will not open (the Keystore key is gone) is no pairing: the owner pairs again.
        val token = box.open(sealed) ?: return null
        return Pairing(url, id, token)
    }
}

/** A list kept as a JSON array under one key. */
private class JsonList(private val kv: KeyValue, private val key: String) {
    fun read(): List<JSONObject> {
        val text = kv.getString(key) ?: return emptyList()
        return try {
            val array = JSONArray(text)
            (0 until array.length()).mapNotNull { array.optJSONObject(it) }
        } catch (ignored: JSONException) {
            emptyList()
        }
    }

    fun write(items: List<JSONObject>) {
        kv.putString(key, if (items.isEmpty()) null else JSONArray(items).toString())
    }
}

/** A folder the owner picked: the name the agent addresses it with, the tree Android granted, and whether it may be changed. */
data class Folder(val name: String, val uri: String, val writable: Boolean)

class FolderStore(private val kv: KeyValue) {
    private val list = JsonList(kv, "folders")
    private var cachedRaw: String? = null
    private var cached: List<Folder> = emptyList()

    @Synchronized
    fun all(): List<Folder> {
        val raw = kv.getString("folders")
        if (raw == null) {
            cachedRaw = null
            cached = emptyList()
            return emptyList()
        }
        if (raw === cachedRaw || raw == cachedRaw) {
            return cached
        }
        val parsed = list.read().map { Folder(it.optString("name"), it.optString("uri"), it.optBoolean("writable")) }
        cachedRaw = raw
        cached = parsed
        return parsed
    }

    /** Exact name first; a case-insensitive match only when it is unambiguous. */
    fun find(name: String): Folder? {
        val folders = all()
        return folders.firstOrNull { it.name == name } ?: folders.filter { it.name.equals(name, ignoreCase = true) }.singleOrNull()
    }

    /** Adds a folder; a name already taken becomes "Name (2)". */
    @Synchronized
    fun add(name: String, uri: String, writable: Boolean): Folder {
        val folders = all()
        val taken = folders.map { it.name.lowercase() }.toSet()
        var unique = name
        var counter = 2
        while (unique.lowercase() in taken) {
            unique = "$name ($counter)"
            counter += 1
        }
        val added = Folder(unique, uri, writable)
        write(folders + added)
        return added
    }

    @Synchronized
    fun remove(name: String): Folder? {
        val folders = all()
        val gone = folders.firstOrNull { it.name == name } ?: return null
        write(folders - gone)
        return gone
    }

    @Synchronized
    fun clear(): List<Folder> {
        val gone = all()
        write(emptyList())
        return gone
    }

    private fun write(folders: List<Folder>) {
        val raw = if (folders.isEmpty()) null else JSONArray(folders.map { JSONObject().put("name", it.name).put("uri", it.uri).put("writable", it.writable) }).toString()
        kv.putString("folders", raw)
        cachedRaw = raw
        cached = folders
    }
}

/** What the agent may do in an allowed app: look, or look and touch. */
enum class AppMode(val key: String) {
    READ("read"),
    ACT("act"),
    ;

    companion object {
        fun of(key: String?): AppMode? = entries.firstOrNull { it.key == key }
    }
}

/** An app the owner allowed the agent into. [sensitive] marks one that always asks first, and "Destructive actions" must be on to act in. */
data class AllowedApp(val pkg: String, val label: String, val mode: AppMode, val sensitive: Boolean)

/**
 * The phone's own allow-list. The agent asks (ask_access), only the owner grants. While somebody else manages the phone
 * ([everything]) the list is not what decides: every app may be looked at and acted in. It is kept, and holds again after.
 */
class AppAllowList(private val kv: KeyValue, val everything: () -> Boolean = { false }) {
    private val list = JsonList(kv, "apps")
    private var cachedRaw: String? = null
    private var cached: List<AllowedApp> = emptyList()
    private var cachedByPkg: Map<String, AllowedApp> = emptyMap()

    private fun load(): List<AllowedApp> {
        val raw = kv.getString("apps")
        if (raw == null) {
            cachedRaw = null
            cached = emptyList()
            cachedByPkg = emptyMap()
            return emptyList()
        }
        if (raw === cachedRaw || raw == cachedRaw) {
            return cached
        }
        val parsed = list.read().mapNotNull {
            val mode = AppMode.of(it.optString("mode")) ?: return@mapNotNull null
            AllowedApp(it.optString("package"), it.optString("label"), mode, it.optBoolean("sensitive"))
        }
        cachedRaw = raw
        cached = parsed
        cachedByPkg = parsed.associateBy { it.pkg }
        return parsed
    }

    @Synchronized
    fun all(): List<AllowedApp> = load()

    /** What the agent may do in [pkg] now, or null when it may do nothing. */
    @Synchronized
    fun find(pkg: String): AllowedApp? {
        load()
        val listed = cachedByPkg[pkg]
        return if (everything()) AllowedApp(pkg, listed?.label ?: pkg, AppMode.ACT, sensitive = false) else listed
    }

    /** Adds the app or replaces its entry. */
    @Synchronized
    fun put(app: AllowedApp) {
        write(load().filter { it.pkg != app.pkg } + app)
    }

    @Synchronized
    fun remove(pkg: String) {
        write(load().filter { it.pkg != pkg })
    }

    @Synchronized
    fun clear() {
        write(emptyList())
    }

    private fun write(apps: List<AllowedApp>) {
        val raw = if (apps.isEmpty()) null else JSONArray(
            apps.map { JSONObject().put("package", it.pkg).put("label", it.label).put("mode", it.mode.key).put("sensitive", it.sensitive) },
        ).toString()
        kv.putString("apps", raw)
        cachedRaw = raw
        cached = apps
        cachedByPkg = apps.associateBy { it.pkg }
    }
}

/** An ask_access the owner has not answered yet. */
data class AccessRequest(val pkg: String, val label: String, val mode: AppMode, val reason: String, val at: Long)

/** Requests waiting for the owner. Never grants: [AppAllowList] changes only when the owner taps Allow. */
class AccessRequests(private val kv: KeyValue, private val now: () -> Long = System::currentTimeMillis) {
    private val list = JsonList(kv, "accessRequests")
    private var cachedRaw: String? = null
    private var cached: List<AccessRequest> = emptyList()

    private fun parsed(): List<AccessRequest> {
        val raw = kv.getString("accessRequests")
        if (raw == null) {
            cachedRaw = null
            cached = emptyList()
            return emptyList()
        }
        if (raw === cachedRaw || raw == cachedRaw) {
            return cached
        }
        val items = list.read().mapNotNull {
            val mode = AppMode.of(it.optString("mode")) ?: return@mapNotNull null
            AccessRequest(it.optString("package"), it.optString("label"), mode, it.optString("reason"), it.optLong("at"))
        }
        cachedRaw = raw
        cached = items
        return items
    }

    @Synchronized
    fun all(): List<AccessRequest> {
        val at = now()
        return parsed().filter { at - it.at < EXPIRES_MS }
    }

    fun find(pkg: String, mode: AppMode): AccessRequest? = all().firstOrNull { it.pkg == pkg && it.mode == mode }

    /** Records a request; false when the same app and mode is already waiting (the agent asking again changes nothing) or too many wait. */
    @Synchronized
    fun add(request: AccessRequest): Boolean {
        val waiting = all()
        if (waiting.any { it.pkg == request.pkg && it.mode == request.mode } || waiting.size >= MAX_WAITING) {
            return false
        }
        write(waiting + request)
        return true
    }

    @Synchronized
    fun remove(pkg: String, mode: AppMode) {
        write(all().filterNot { it.pkg == pkg && it.mode == mode })
    }

    /** The owner said no: the same ask is not shown to them again for [COOLDOWN_MS], however often the agent repeats it. */
    @Synchronized
    fun deny(pkg: String, mode: AppMode) {
        val denied = deniedAt()
        denied.put("$pkg/${mode.key}", now())
        kv.putString("accessDenied", denied.toString())
    }

    fun deniedRecently(pkg: String, mode: AppMode): Boolean = now() - deniedAt().optLong("$pkg/${mode.key}", Long.MIN_VALUE / 2) < COOLDOWN_MS

    private fun deniedAt(): JSONObject =
        try {
            JSONObject(kv.getString("accessDenied") ?: "{}")
        } catch (ignored: JSONException) {
            JSONObject()
        }

    @Synchronized
    fun clear() {
        write(emptyList())
        kv.putString("accessDenied", null)
    }

    private fun write(requests: List<AccessRequest>) {
        val raw = if (requests.isEmpty()) null else JSONArray(
            requests.map {
                JSONObject().put("package", it.pkg).put("label", it.label).put("mode", it.mode.key).put("reason", it.reason).put("at", it.at)
            },
        ).toString()
        kv.putString("accessRequests", raw)
        cachedRaw = raw
        cached = requests
    }

    companion object {
        const val MAX_WAITING = 8
        const val EXPIRES_MS = 24 * 60 * 60_000L
        const val COOLDOWN_MS = 60 * 60_000L
    }
}
