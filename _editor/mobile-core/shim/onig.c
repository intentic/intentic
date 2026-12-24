// Oniguruma, which the grammars that colour code are written for, and the grammars themselves (native.sh). A regex keeps its
// own region: each set of the grammars is one thread's at a time (src/syntax/colours.blood), so no two threads search with one regex at once.
#include "shim.h"

#include <oniguruma.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>

// Oniguruma's compiler keeps global state and says it is not to be entered twice.
static pthread_mutex_t compiling = PTHREAD_MUTEX_INITIALIZER;
static int ready;

struct regex {
	OnigRegex re;
	OnigRegion *region;
};

uint64_t itm_regex_new(const uint8_t *pattern, size_t len) {
	struct regex *r = calloc(1, sizeof *r);
	if (r == NULL) return 0;
	pthread_mutex_lock(&compiling);
	if (!ready) {
		OnigEncoding utf8[] = {ONIG_ENCODING_UTF8};
		ready = onig_initialize(utf8, 1) == ONIG_NORMAL;
	}
	OnigErrorInfo info;
	int code = onig_new(&r->re, pattern, pattern + len, ONIG_OPTION_CAPTURE_GROUP, ONIG_ENCODING_UTF8, ONIG_SYNTAX_DEFAULT, &info);
	pthread_mutex_unlock(&compiling);
	r->region = code == ONIG_NORMAL ? onig_region_new() : NULL;
	if (r->region != NULL) return (uint64_t)(uintptr_t)r;
	if (code == ONIG_NORMAL) onig_free(r->re);
	free(r);
	return 0;
}

void itm_regex_free(uint64_t regex) {
	struct regex *r = (struct regex *)(uintptr_t)regex;
	if (r == NULL) return;
	onig_region_free(r->region, 1);
	onig_free(r->re);
	free(r);
}

int32_t itm_regex_search(uint64_t regex, const uint8_t *text, size_t len, uint64_t from, int32_t *groups, size_t room) {
	struct regex *r = (struct regex *)(uintptr_t)regex;
	if (r == NULL || len > INT32_MAX || from > len) return 0;
	// A search Oniguruma gives up on (its limit on backtracking) finds nothing.
	if (onig_search(r->re, text, text + len, text + from, text + len, r->region, ONIG_OPTION_NONE) < 0) return 0;
	int32_t count = r->region->num_regs;
	for (int32_t i = 0; i < count && (size_t)i * 2 + 1 < room; i++) {
		groups[i * 2] = r->region->beg[i];
		groups[i * 2 + 1] = r->region->end[i];
	}
	return count;
}

extern const uint8_t itm_grammars_start[] __attribute__((visibility("hidden")));
extern const uint8_t itm_grammars_end[] __attribute__((visibility("hidden")));

uint64_t itm_grammars_len(void) { return (uint64_t)(itm_grammars_end - itm_grammars_start); }

uint64_t itm_grammars_read(uint64_t from, uint8_t *out, size_t room) {
	uint64_t all = itm_grammars_len();
	if (from >= all) return 0;
	uint64_t n = all - from < room ? all - from : room;
	memcpy(out, itm_grammars_start + from, n);
	return n;
}
