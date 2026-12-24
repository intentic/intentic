// SQLite, as far as the core's store uses it (native.sh). A statement is prepared once and kept with its connection.
#include "shim.h"

#include <limits.h>
#include <sqlite3.h>
#include <stdlib.h>
#include <string.h>

// The store asks for fewer statements than this.
#define KEPT 16

struct db {
	sqlite3 *db;
	sqlite3_stmt *kept[KEPT];
};

// SQLite reads a null pointer as NULL, and an empty buffer may be one.
static const char *here(const uint8_t *bytes) { return bytes == NULL ? "" : (const char *)bytes; }

static uint64_t told(const char *text, uint8_t *out, size_t room) {
	size_t len = text == NULL ? 0 : strlen(text);
	if (len > 0) memcpy(out, text, len < room ? len : room);
	return len;
}

uint64_t itm_db_open(const uint8_t *path, size_t path_len, uint8_t *why, size_t room, uint64_t *why_len, size_t why_len_n) {
	if (why_len_n < 1) return 0;
	why_len[0] = 0;
	// A zero byte would open another file than the one named.
	if (path_len == 0 || path_len > 4096 || memchr(path, 0, path_len) != NULL) {
		why_len[0] = told("not a file name", why, room);
		return 0;
	}
	struct db *d = calloc(1, sizeof *d);
	char *name = malloc(path_len + 1);
	if (d == NULL || name == NULL) {
		why_len[0] = told("out of memory", why, room);
		free(name);
		free(d);
		return 0;
	}
	memcpy(name, path, path_len);
	name[path_len] = 0;
	int code = sqlite3_initialize();
	if (code == SQLITE_OK) code = sqlite3_open_v2(name, &d->db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, NULL);
	free(name);
	if (code != SQLITE_OK) {
		why_len[0] = told(d->db == NULL ? sqlite3_errstr(code) : sqlite3_errmsg(d->db), why, room);
		sqlite3_close_v2(d->db);
		free(d);
		return 0;
	}
	sqlite3_busy_timeout(d->db, 5000);
	return (uint64_t)(uintptr_t)d;
}

void itm_db_close(uint64_t db) {
	struct db *d = (struct db *)(uintptr_t)db;
	if (d == NULL) return;
	for (int i = 0; i < KEPT; i++) sqlite3_finalize(d->kept[i]);
	sqlite3_close_v2(d->db);
	free(d);
}

int32_t itm_db_run(uint64_t db, const uint8_t *sql, size_t sql_len) {
	struct db *d = (struct db *)(uintptr_t)db;
	if (d == NULL || sql_len > INT_MAX) return 0;
	const char *at = (const char *)sql, *end = at + sql_len;
	while (at < end) {
		sqlite3_stmt *s = NULL;
		if (sqlite3_prepare_v2(d->db, at, (int)(end - at), &s, &at) != SQLITE_OK) return 0;
		// Nothing but spaces or a comment was left.
		if (s == NULL) continue;
		int code;
		while ((code = sqlite3_step(s)) == SQLITE_ROW) {}
		sqlite3_finalize(s);
		if (code != SQLITE_DONE) return 0;
	}
	return 1;
}

static sqlite3_stmt *prepared(struct db *d, const uint8_t *sql, size_t sql_len) {
	if (d == NULL || sql_len > INT_MAX) return NULL;
	int i = 0;
	for (; i < KEPT && d->kept[i] != NULL; i++) {
		const char *text = sqlite3_sql(d->kept[i]);
		if (strlen(text) == sql_len && memcmp(text, sql, sql_len) == 0) return d->kept[i];
	}
	if (i == KEPT) {
		i = KEPT - 1;
		sqlite3_finalize(d->kept[i]);
		d->kept[i] = NULL;
	}
	if (sqlite3_prepare_v3(d->db, (const char *)sql, (int)sql_len, SQLITE_PREPARE_PERSISTENT, &d->kept[i], NULL) != SQLITE_OK)
		return NULL;
	return d->kept[i];
}

int32_t itm_db_write(uint64_t db, const uint8_t *sql, size_t sql_len, const uint8_t *name, size_t name_len,
                     const uint8_t *value, size_t value_len, int32_t blob) {
	struct db *d = (struct db *)(uintptr_t)db;
	sqlite3_stmt *s = prepared(d, sql, sql_len);
	if (s == NULL) return 0;
	int takes = sqlite3_bind_parameter_count(s), code = SQLITE_OK;
	if (takes >= 1) code = sqlite3_bind_text64(s, 1, here(name), name_len, SQLITE_TRANSIENT, SQLITE_UTF8);
	if (takes >= 2 && code == SQLITE_OK)
		code = blob ? sqlite3_bind_blob64(s, 2, here(value), value_len, SQLITE_TRANSIENT)
		            : sqlite3_bind_text64(s, 2, here(value), value_len, SQLITE_TRANSIENT, SQLITE_UTF8);
	if (code == SQLITE_OK) code = sqlite3_step(s);
	// Resetting tells the same error again, so the reason stays readable.
	sqlite3_reset(s);
	sqlite3_clear_bindings(s);
	return code == SQLITE_DONE;
}

int64_t itm_db_read(uint64_t db, const uint8_t *sql, size_t sql_len, const uint8_t *name, size_t name_len, uint8_t *out,
                    size_t room) {
	struct db *d = (struct db *)(uintptr_t)db;
	sqlite3_stmt *s = prepared(d, sql, sql_len);
	if (s == NULL) return -2;
	int64_t len = -2;
	int code = SQLITE_OK;
	if (sqlite3_bind_parameter_count(s) >= 1)
		code = sqlite3_bind_text64(s, 1, here(name), name_len, SQLITE_TRANSIENT, SQLITE_UTF8);
	if (code == SQLITE_OK) code = sqlite3_step(s);
	if (code == SQLITE_DONE) len = -1;
	if (code == SQLITE_ROW) {
		// A number is read as its digits, a blob and text as their bytes.
		const void *bytes = sqlite3_column_type(s, 0) == SQLITE_BLOB ? sqlite3_column_blob(s, 0) : sqlite3_column_text(s, 0);
		len = sqlite3_column_bytes(s, 0);
		if (len > 0 && bytes == NULL) len = -2;
		if (len > 0 && (uint64_t)len <= room) memcpy(out, bytes, (size_t)len);
	}
	sqlite3_reset(s);
	sqlite3_clear_bindings(s);
	return len;
}

uint64_t itm_db_why(uint64_t db, uint8_t *out, size_t room) {
	struct db *d = (struct db *)(uintptr_t)db;
	return told(d == NULL ? "no database" : sqlite3_errmsg(d->db), out, room);
}
