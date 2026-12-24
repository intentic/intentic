#ifndef STAND_INS_H
#define STAND_INS_H

#define COBJMACROS
#include <windows.h>
#include <stdbool.h>

/* The directory for temporary files, which is printed as TEMP. */
extern wchar_t temporary[MAX_PATH];

/* Says a line, with what differs from run to run and from PC to PC taken out of it. */
void say(const wchar_t *format, ...);

typedef struct {
    char name[64], publisher[64], version[24], location[600];
    wchar_t full_name[160];
} Registered;

/* This Windows, and what goes wrong on it. */
extern struct world {
    const wchar_t *build; /* NULL: it does not say */
    Registered package[8];
    int packages;
    int refuse_adds; /* how many of the next registrations fail */
    HRESULT add_refusal;
    HRESULT writer_refusal;
    bool declined, key_stays;
} world;

extern LONG live;   /* objects given out and not yet let go of */
extern int handles; /* and handles to keys */

/* A package this user has. */
void registered(const char *name, const char *publisher, const char *version, const wchar_t *location);

/* The text of the file at `path`, and its length; nothing when there is none. */
size_t read_file(const wchar_t *path, char *out, size_t room);

/* Has `dll` call the functions here where it would call Windows'. */
void stand_in_for(HMODULE dll);

#endif
