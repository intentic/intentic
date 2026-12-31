// The shell OpenCode runs every command with, as `<dir>/bash -c <command>` (runtimes/opencode/shell/opencode-shell.ts
// puts it there). It asks the daemon how to run the command over `<dir>/shell.sock`, and hands what a masked command
// prints back to the daemon before OpenCode reads it. The same protocol, words and exit codes as the node script it stands
// in for (opencode-shell-script.ts); tests/opencode-shell.integration.test.ts runs both and compares.
//
// It fails closed: a daemon that cannot be asked means the command is not run, and output it cannot mask is not shown.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/auxv.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define BASH "/bin/bash"
#define NOT_RUN "Not run: the sandbox daemon could not be reached to prepare this command.\n"
#define WITHHELD "\n[The rest of this command's output was withheld: the sandbox daemon could not be reached to mask it.]\n"

// Whole lines are masked as they come. A line longer than this is cut at a space at least TAIL from its end, since a
// stored value is one word and no word straddles a cut there. Both count UTF-16 units, as the script's strings do.
#define LONG_LINE 65536
#define TAIL 4096
#define CUT_SEARCH 16384
#define LINE_WAIT_MS 200
#define READ_BYTES 65536
#define JSON_DEPTH 64
#define ASK_AGAIN_MS 200

extern char **environ;

typedef struct {
    char *data;
    size_t length, capacity;
} Text;

static void out_of_memory(void) {
    static const char message[] = "opencode-shell: out of memory\n";
    (void)!write(STDERR_FILENO, message, sizeof message - 1);
    _exit(1);
}

static void reserve(Text *text, size_t more) {
    if (text->capacity - text->length > more) {
        return;
    }
    size_t capacity = text->capacity == 0 ? 256 : text->capacity;
    while (capacity - text->length <= more) {
        capacity *= 2;
    }
    text->data = realloc(text->data, capacity);
    if (text->data == NULL) {
        out_of_memory();
    }
    text->capacity = capacity;
}

// Always NUL-terminated, so a finished text is a C string too.
static void append(Text *text, const char *bytes, size_t length) {
    reserve(text, length);
    memcpy(text->data + text->length, bytes, length);
    text->length += length;
    text->data[text->length] = '\0';
}

static void append_string(Text *text, const char *string) { append(text, string, strlen(string)); }

static void clear(Text *text) {
    free(text->data);
    *text = (Text){0};
}

// ---------------------------------------------------------------------------------------------------------------------
// UTF-8, decoded as WHATWG says: one replacement character per longest beginning of a character that never came whole

#define REPLACEMENT "\xEF\xBF\xBD"

typedef struct {
    char held[4];
    uint8_t length, need, low, high;
} Decoder;

static size_t utf16_units(const char *text, size_t length) {
    size_t units = 0;
    for (size_t at = 0; at < length; at++) {
        const uint8_t byte = (uint8_t)text[at];
        units += (byte & 0xC0) != 0x80 ? (byte >= 0xF0 ? 2 : 1) : 0;
    }
    return units;
}

static void decode(Decoder *decoder, const char *bytes, size_t length, Text *into) {
    size_t at = 0;
    while (at < length) {
        const uint8_t byte = (uint8_t)bytes[at];
        if (decoder->need != 0) {
            if (byte < decoder->low || byte > decoder->high) {
                append_string(into, REPLACEMENT);
                decoder->need = decoder->length = 0;
                continue; // the byte starts something of its own
            }
            decoder->held[decoder->length++] = (char)byte;
            decoder->low = 0x80;
            decoder->high = 0xBF;
            if (--decoder->need == 0) {
                append(into, decoder->held, decoder->length);
                decoder->length = 0;
            }
            at++;
            continue;
        }
        size_t plain = at;
        while (plain < length && (uint8_t)bytes[plain] < 0x80) {
            plain++;
        }
        if (plain > at) {
            append(into, bytes + at, plain - at);
            at = plain;
            continue;
        }
        at++;
        if (byte < 0xC2 || byte > 0xF4) {
            append_string(into, REPLACEMENT);
            continue;
        }
        decoder->held[0] = (char)byte;
        decoder->length = 1;
        decoder->need = byte < 0xE0 ? 1 : byte < 0xF0 ? 2 : 3;
        decoder->low = byte == 0xE0 ? 0xA0 : byte == 0xF0 ? 0x90 : 0x80;
        decoder->high = byte == 0xED ? 0x9F : byte == 0xF4 ? 0x8F : 0xBF;
    }
}

static void decode_end(Decoder *decoder, Text *into) {
    if (decoder->need != 0) {
        append_string(into, REPLACEMENT);
        decoder->need = decoder->length = 0;
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// JSON: strings written, and one object's own keys read

static void append_json(Text *text, const char *bytes, size_t length) {
    Text clean = {0};
    Decoder decoder = {0};
    decode(&decoder, bytes, length, &clean);
    decode_end(&decoder, &clean);
    append(text, "\"", 1);
    size_t from = 0;
    for (size_t at = 0; at < clean.length; at++) {
        const uint8_t byte = (uint8_t)clean.data[at];
        if (byte >= 0x20 && byte != '"' && byte != '\\') {
            continue;
        }
        append(text, clean.data + from, at - from);
        from = at + 1;
        char escaped[8];
        const int size = byte < 0x20 ? snprintf(escaped, sizeof escaped, "\\u%04x", byte) : snprintf(escaped, sizeof escaped, "\\%c", byte);
        append(text, escaped, (size_t)size);
    }
    append(text, clean.data + from, clean.length - from);
    append(text, "\"", 1);
    clear(&clean);
}

typedef struct {
    const char *at, *end;
} Json;

static void json_space(Json *json) {
    while (json->at < json->end && (*json->at == ' ' || *json->at == '\t' || *json->at == '\n' || *json->at == '\r')) {
        json->at++;
    }
}

static bool json_take(Json *json, char expected) {
    json_space(json);
    if (json->at < json->end && *json->at == expected) {
        json->at++;
        return true;
    }
    return false;
}

static int hex4(const char *text) {
    int value = 0;
    for (int at = 0; at < 4; at++) {
        const char c = text[at];
        const int digit = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
        if (digit < 0) {
            return -1;
        }
        value = value << 4 | digit;
    }
    return value;
}

static void append_code_point(Text *text, uint32_t cp) {
    char bytes[4];
    size_t size;
    if (cp < 0x80) {
        bytes[0] = (char)cp;
        size = 1;
    } else if (cp < 0x800) {
        bytes[0] = (char)(0xC0 | cp >> 6);
        bytes[1] = (char)(0x80 | (cp & 0x3F));
        size = 2;
    } else if (cp < 0x10000) {
        bytes[0] = (char)(0xE0 | cp >> 12);
        bytes[1] = (char)(0x80 | (cp >> 6 & 0x3F));
        bytes[2] = (char)(0x80 | (cp & 0x3F));
        size = 3;
    } else {
        bytes[0] = (char)(0xF0 | cp >> 18);
        bytes[1] = (char)(0x80 | (cp >> 12 & 0x3F));
        bytes[2] = (char)(0x80 | (cp >> 6 & 0x3F));
        bytes[3] = (char)(0x80 | (cp & 0x3F));
        size = 4;
    }
    append(text, bytes, size);
}

// A string into `text`, which is a string of its own from then on. Half a surrogate pair is a replacement character, as
// it becomes when node writes one.
static bool json_string(Json *json, Text *text) {
    if (!json_take(json, '"')) {
        return false;
    }
    append(text, "", 0);
    while (json->at < json->end) {
        const char *from = json->at;
        while (json->at < json->end && *json->at != '"' && *json->at != '\\' && (uint8_t)*json->at >= 0x20) {
            json->at++;
        }
        append(text, from, (size_t)(json->at - from));
        if (json->at == json->end || (uint8_t)*json->at < 0x20) {
            return false;
        }
        if (*json->at++ == '"') {
            return true;
        }
        if (json->at == json->end) {
            return false;
        }
        const char escape = *json->at++;
        switch (escape) {
            case '"': case '\\': case '/': append(text, &escape, 1); break;
            case 'b': append(text, "\b", 1); break;
            case 'f': append(text, "\f", 1); break;
            case 'n': append(text, "\n", 1); break;
            case 'r': append(text, "\r", 1); break;
            case 't': append(text, "\t", 1); break;
            case 'u': {
                const int unit = json->end - json->at < 4 ? -1 : hex4(json->at);
                if (unit < 0) {
                    return false;
                }
                json->at += 4;
                uint32_t cp = (uint32_t)unit;
                if (unit >= 0xD800 && unit < 0xE000) {
                    const int low = unit < 0xDC00 && json->end - json->at >= 6 && json->at[0] == '\\' && json->at[1] == 'u' ? hex4(json->at + 2) : -1;
                    cp = 0xFFFD;
                    if (low >= 0xDC00 && low < 0xE000) {
                        cp = 0x10000 + ((uint32_t)(unit - 0xD800) << 10) + (uint32_t)(low - 0xDC00);
                        json->at += 6;
                    }
                }
                append_code_point(text, cp);
                break;
            }
            default: return false;
        }
    }
    return false;
}

static bool json_word(Json *json, const char *word) {
    const size_t length = strlen(word);
    if ((size_t)(json->end - json->at) < length || memcmp(json->at, word, length) != 0) {
        return false;
    }
    json->at += length;
    return true;
}

// Past one value of any kind.
static bool json_skip(Json *json, int depth) {
    json_space(json);
    if (json->at == json->end || depth > JSON_DEPTH) {
        return false;
    }
    const char first = *json->at;
    if (first == '"') {
        Text ignored = {0};
        const bool whole = json_string(json, &ignored);
        clear(&ignored);
        return whole;
    }
    if (first == '{' || first == '[') {
        const char last = first == '{' ? '}' : ']';
        json->at++;
        if (json_take(json, last)) {
            return true;
        }
        do {
            if (first == '{') {
                json_space(json);
                if (json->at == json->end || *json->at != '"' || !json_skip(json, depth + 1) || !json_take(json, ':')) {
                    return false;
                }
            }
            if (!json_skip(json, depth + 1)) {
                return false;
            }
        } while (json_take(json, ','));
        return json_take(json, last);
    }
    if (first == 't') {
        return json_word(json, "true");
    }
    if (first == 'f') {
        return json_word(json, "false");
    }
    if (first == 'n') {
        return json_word(json, "null");
    }
    const char *from = json->at;
    while (json->at < json->end && *json->at != '\0' && strchr("+-.0123456789Ee", *json->at) != NULL) {
        json->at++;
    }
    return json->at > from;
}

// What the daemon answers with, across its three endpoints. A key of the wrong kind is as good as absent.
typedef struct {
    Text refused, run, output, note;
    bool has_refused, has_run, has_output, has_note, masked;
    Text *argv;
    size_t argc; // 0 unless argv is an array of strings and nothing else
} Reply;

static void drop_argv(Reply *reply) {
    for (size_t at = 0; at < reply->argc; at++) {
        clear(&reply->argv[at]);
    }
    free(reply->argv);
    reply->argv = NULL;
    reply->argc = 0;
}

static void clear_reply(Reply *reply) {
    clear(&reply->refused);
    clear(&reply->run);
    clear(&reply->output);
    clear(&reply->note);
    drop_argv(reply);
    *reply = (Reply){0};
}

static bool read_argv(Json *json, Reply *reply) {
    drop_argv(reply);
    json->at++;
    if (json_take(json, ']')) {
        return true;
    }
    bool strings = true;
    do {
        json_space(json);
        if (json->at == json->end || *json->at != '"') {
            strings = false;
            if (!json_skip(json, 1)) {
                return false;
            }
            continue;
        }
        reply->argv = realloc(reply->argv, (reply->argc + 1) * sizeof(Text));
        if (reply->argv == NULL) {
            out_of_memory();
        }
        Text *part = &reply->argv[reply->argc++];
        *part = (Text){0};
        if (!json_string(json, part)) {
            return false;
        }
        strings = strings && memchr(part->data, '\0', part->length) == NULL;
    } while (json_take(json, ','));
    if (!strings) {
        drop_argv(reply);
    }
    return json_take(json, ']');
}

static bool read_reply(const Text *body, Reply *reply) {
    Json json = {.at = body->data, .end = body->data + body->length};
    if (body->length == 0 || !json_take(&json, '{')) {
        return false;
    }
    if (!json_take(&json, '}')) {
        do {
            Text key = {0};
            if (!json_string(&json, &key) || !json_take(&json, ':')) {
                clear(&key);
                return false;
            }
            json_space(&json);
            const char kind = json.at < json.end ? *json.at : '\0';
            struct { const char *name; Text *value; bool *has; } strings[] = {
                {"refused", &reply->refused, &reply->has_refused},
                {"run", &reply->run, &reply->has_run},
                {"output", &reply->output, &reply->has_output},
                {"note", &reply->note, &reply->has_note},
            };
            bool read = false, whole = false;
            for (size_t at = 0; at < sizeof strings / sizeof strings[0]; at++) {
                if (strcmp(key.data, strings[at].name) == 0) {
                    clear(strings[at].value);
                    *strings[at].has = kind == '"';
                    if (kind == '"') {
                        read = true;
                        whole = json_string(&json, strings[at].value);
                    }
                }
            }
            if (strcmp(key.data, "masked") == 0) {
                reply->masked = kind == 't';
            } else if (strcmp(key.data, "argv") == 0) {
                if (kind == '[') {
                    read = true;
                    whole = read_argv(&json, reply);
                } else {
                    drop_argv(reply);
                }
            }
            clear(&key);
            if (!(read ? whole : json_skip(&json, 1))) {
                return false;
            }
        } while (json_take(&json, ','));
        if (!json_take(&json, '}')) {
            return false;
        }
    }
    json_space(&json);
    return json.at == json.end;
}

// ---------------------------------------------------------------------------------------------------------------------
// One HTTP request to the daemon's socket. It waits as long as the daemon takes: an answer can wait on a person.

static struct sockaddr_un daemon_socket = {.sun_family = AF_UNIX};

static bool send_all(int fd, const Text *text) {
    size_t sent = 0;
    while (sent < text->length) {
        const ssize_t wrote = send(fd, text->data + sent, text->length - sent, MSG_NOSIGNAL);
        if (wrote < 0 && errno != EINTR) {
            return false;
        }
        sent += wrote > 0 ? (size_t)wrote : 0;
    }
    return true;
}

// The value of a header, or NULL. `head` ends with the blank line, and its lines are looked at whatever their case.
static const char *header(const char *head, const char *name) {
    const size_t length = strlen(name);
    for (const char *line = strstr(head, "\r\n"); line != NULL && line[2] != '\r'; line = strstr(line + 2, "\r\n")) {
        if (strncasecmp(line + 2, name, length) == 0 && line[2 + length] == ':') {
            const char *value = line + 3 + length;
            return value + strspn(value, " \t");
        }
    }
    return NULL;
}

static bool unchunk(const char *from, const char *end, Text *body) {
    for (;;) {
        char *after = NULL;
        errno = 0;
        const unsigned long long size = strtoull(from, &after, 16);
        const char *line = after == from || errno != 0 ? NULL : memmem(after, (size_t)(end - after), "\r\n", 2);
        if (line == NULL) {
            return false;
        }
        from = line + 2;
        if (size == 0) {
            return true;
        }
        if (size > (size_t)(end - from) || (size_t)(end - from) - size < 2) {
            return false;
        }
        append(body, from, (size_t)size);
        from += size + 2;
    }
}

static bool ask_once(const char *path, const Text *body, Reply *reply) {
    const int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) {
        return false;
    }
    int connected;
    do {
        connected = connect(fd, (const struct sockaddr *)&daemon_socket, sizeof daemon_socket);
    } while (connected != 0 && errno == EINTR);
    Text request = {0};
    char head[256];
    const int head_length = snprintf(head, sizeof head,
        "POST %s HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: %zu\r\nConnection: close\r\n\r\n",
        path, body->length);
    append(&request, head, (size_t)head_length);
    append(&request, body->data, body->length);
    const bool sent = connected == 0 && send_all(fd, &request);
    clear(&request);

    // The connection closes after the answer, so all of it is what comes until then, or until its stated length.
    Text answer = {0};
    size_t head_end = 0, wanted = SIZE_MAX;
    bool read_all = false;
    while (sent && !read_all) {
        reserve(&answer, 16384);
        const ssize_t got = recv(fd, answer.data + answer.length, answer.capacity - answer.length - 1, 0);
        if (got < 0) {
            if (errno == EINTR) {
                continue;
            }
            break;
        }
        answer.length += (size_t)got;
        answer.data[answer.length] = '\0';
        if (head_end == 0) {
            const char *blank = memmem(answer.data, answer.length, "\r\n\r\n", 4);
            if (blank != NULL) {
                head_end = (size_t)(blank - answer.data) + 4;
                const char *length = header(answer.data, "content-length");
                wanted = length == NULL ? SIZE_MAX : head_end + (size_t)strtoull(length, NULL, 10);
            }
        }
        read_all = got == 0 || (head_end != 0 && answer.length >= wanted);
    }
    close(fd);

    Text text = {0};
    bool whole = false;
    if (read_all && head_end != 0) {
        const char *coding = header(answer.data, "transfer-encoding");
        if (coding != NULL && strncasecmp(coding, "chunked", 7) == 0) {
            whole = unchunk(answer.data + head_end, answer.data + answer.length, &text);
        } else if (wanted == SIZE_MAX || answer.length >= wanted) {
            append(&text, answer.data + head_end, (wanted == SIZE_MAX ? answer.length : wanted) - head_end);
            whole = true;
        }
    }
    clear(&answer);
    const bool understood = whole && read_reply(&text, reply);
    clear(&text);
    return understood;
}

static int64_t now_ms(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

// How long a daemon that does not answer is waited for, as `<dir>/held` says (opencode-shell.ts writes it): OpenCode's
// server may outlive one, and the next listens at the same path. No file, no wait.
static int64_t waits_for(void) {
    char path[sizeof daemon_socket.sun_path];
    memcpy(path, daemon_socket.sun_path, sizeof path);
    char *slash = strrchr(path, '/');
    if (slash == NULL || (size_t)(path + sizeof path - slash) <= sizeof "/held") {
        return 0;
    }
    memcpy(slash, "/held", sizeof "/held");
    const int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) {
        return 0;
    }
    char digits[24];
    const ssize_t got = read(fd, digits, sizeof digits - 1);
    close(fd);
    if (got <= 0) {
        return 0;
    }
    digits[got] = '\0';
    const long long wait = strtoll(digits, NULL, 10);
    return wait > 0 ? (int64_t)wait : 0;
}

static bool ask(const char *path, const Text *body, Reply *reply) {
    const int64_t since = now_ms();
    while (!ask_once(path, body, reply)) {
        if (now_ms() - since >= waits_for()) {
            return false;
        }
        clear_reply(reply);
        const struct timespec pause = {.tv_nsec = ASK_AGAIN_MS * 1000000};
        nanosleep(&pause, NULL);
    }
    return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Output and processes

static void put(int fd, const char *bytes, size_t length) {
    while (length > 0) {
        const ssize_t wrote = write(fd, bytes, length);
        if (wrote < 0) {
            if (errno == EAGAIN) {
                struct pollfd ready = {.fd = fd, .events = POLLOUT};
                poll(&ready, 1, -1);
            } else if (errno != EINTR) {
                return; // whoever read this is gone, and the command still has to end and be reported
            }
            continue;
        }
        bytes += wrote;
        length -= (size_t)wrote;
    }
}

static void say(const char *text) { put(STDOUT_FILENO, text, strlen(text)); }

static const char *errno_name(int number) {
    const char *name = strerrorname_np(number);
    return name == NULL ? "UNKNOWN" : name;
}

static void append_failure(Text *text, const char *program, int failure) {
    append_string(text, "failed to start ");
    append_string(text, program);
    append_string(text, ": spawn ");
    append_string(text, program);
    append_string(text, " ");
    append_string(text, errno_name(failure));
    append_string(text, "\n");
}

// A child starts with every signal as the system has it, whatever OpenCode had blocked or ignored.
static void reset_signals(void) {
    for (int number = 1; number < 32; number++) {
        if (number != SIGKILL && number != SIGSTOP) {
            signal(number, SIG_DFL);
        }
    }
    sigset_t none;
    sigemptyset(&none);
    sigprocmask(SIG_SETMASK, &none, NULL);
}

// Starts argv, its output into `output` (and its input empty) unless that is -1. Answers the pid, or 0 with why it could
// not be started: the child reports a failed exec over a pipe that a successful one closes.
static pid_t start(char *const *argv, int output, int *failure) {
    int report[2];
    if (pipe2(report, O_CLOEXEC) != 0) {
        *failure = errno;
        return 0;
    }
    const pid_t pid = fork();
    if (pid < 0) {
        *failure = errno;
        close(report[0]);
        close(report[1]);
        return 0;
    }
    if (pid == 0) {
        reset_signals();
        if (output >= 0) {
            const int nothing = open("/dev/null", O_RDONLY | O_CLOEXEC);
            dup2(nothing, STDIN_FILENO);
            dup2(output, STDOUT_FILENO);
            dup2(output, STDERR_FILENO);
        }
        execvp(argv[0], argv);
        const int reason = errno;
        (void)!write(report[1], &reason, sizeof reason);
        _exit(127);
    }
    close(report[1]);
    int reason = 0;
    ssize_t got;
    do {
        got = read(report[0], &reason, sizeof reason);
    } while (got < 0 && errno == EINTR);
    close(report[0]);
    if (got == (ssize_t)sizeof reason) {
        waitpid(pid, NULL, 0);
        *failure = reason;
        return 0;
    }
    return pid;
}

static int code_of(int status) { return WIFEXITED(status) ? WEXITSTATUS(status) : 128; }

static int wait_for(pid_t pid) {
    int status;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) {
            return 1;
        }
    }
    return code_of(status);
}

// Lets go of a run the daemon prepared, printing what it has to add after the command's output: a command that came back
// still running, filed as a background job. One that does not land leaves the daemon to drop the run in its own time.
static void done(const Text *run) {
    Text body = {0};
    append_string(&body, "{\"run\":");
    append_json(&body, run->data, run->length);
    append_string(&body, "}");
    Reply reply = {0};
    if (ask("/done", &body, &reply) && reply.has_note && reply.note.length > 0) {
        say("\n");
        put(STDOUT_FILENO, reply.note.data, reply.note.length);
        say("\n");
    }
    clear_reply(&reply);
    clear(&body);
}

// ---------------------------------------------------------------------------------------------------------------------
// The two ways a command runs: as it prints, or with what it prints masked by the daemon first

static int run_plain(char *const *argv, const Reply *plan) {
    int failure = 0;
    const pid_t pid = start(argv, -1, &failure);
    if (pid == 0) {
        Text message = {0};
        append_failure(&message, argv[0], failure);
        put(STDERR_FILENO, message.data, message.length);
        return 127;
    }
    const int code = wait_for(pid);
    if (plan->has_run) {
        done(&plan->run);
    }
    return code;
}

typedef struct {
    const char *session;
    const Text *run;
    Text held;
    size_t units; // of `held`, in UTF-16
    Decoder decoder;
    bool withheld;
    int64_t flush_at; // when the whole lines held are sent whatever has come since; -1 while nothing waits
} Mask;

// The first `cut` bytes held, masked and written. After one the daemon did not mask, nothing more is shown: the command
// runs on with its output read and dropped.
static void send_held(Mask *mask, size_t cut) {
    if (cut == 0) {
        return;
    }
    if (!mask->withheld) {
        Text body = {0};
        append_string(&body, "{\"session\":");
        append_json(&body, mask->session, strlen(mask->session));
        append_string(&body, ",\"run\":");
        append_json(&body, mask->run->data, mask->run->length);
        append_string(&body, ",\"output\":");
        append_json(&body, mask->held.data, cut);
        append_string(&body, "}");
        Reply reply = {0};
        if (ask("/output", &body, &reply) && reply.has_output) {
            put(STDOUT_FILENO, reply.output.data, reply.output.length);
        } else {
            mask->withheld = true;
            say(WITHHELD);
        }
        clear_reply(&reply);
        clear(&body);
    }
    mask->units -= utf16_units(mask->held.data, cut);
    mask->held.length -= cut;
    memmove(mask->held.data, mask->held.data + cut, mask->held.length + 1);
}

// Where to cut a line too long to wait for its end: after the last space before its tail.
static size_t cut_of(const Text *held) {
    size_t at = held->length;
    for (size_t units = 0; at > 0 && units < TAIL;) {
        at--;
        const uint8_t byte = (uint8_t)held->data[at];
        units += (byte & 0xC0) != 0x80 ? (byte >= 0xF0 ? 2 : 1) : 0;
    }
    const size_t limit = at;
    for (size_t units = 0; at > 1 && units < CUT_SEARCH;) {
        at--;
        const uint8_t byte = (uint8_t)held->data[at];
        if (byte == ' ' || byte == '\t') {
            return at + 1;
        }
        units += (byte & 0xC0) != 0x80 ? (byte >= 0xF0 ? 2 : 1) : 0;
    }
    return limit;
}

static void flush_lines(Mask *mask) {
    mask->flush_at = -1;
    const char *newline = mask->held.length == 0 ? NULL : memrchr(mask->held.data, '\n', mask->held.length);
    if (newline != NULL) {
        send_held(mask, (size_t)(newline - mask->held.data) + 1);
    } else if (mask->units >= LONG_LINE) {
        send_held(mask, cut_of(&mask->held));
    }
}

static int run_masked(const char *session, char *const *argv, const Reply *plan) {
    // Seen through sigtimedwait below; the command itself starts with nothing blocked.
    sigset_t child;
    sigemptyset(&child);
    sigaddset(&child, SIGCHLD);
    sigprocmask(SIG_BLOCK, &child, NULL);

    // One pipe for both streams, so they come back in the order they were written.
    int output[2];
    if (pipe2(output, O_CLOEXEC) != 0) {
        say(NOT_RUN);
        return 1;
    }
    Mask mask = {.session = session, .run = &plan->run, .flush_at = -1};
    int failure = 0;
    const pid_t pid = start(argv, output[1], &failure);
    close(output[1]);
    static char buffer[READ_BYTES];
    for (;;) {
        const int64_t wait = mask.flush_at < 0 ? -1 : mask.flush_at - now_ms();
        struct pollfd ready = {.fd = output[0], .events = POLLIN};
        const int found = poll(&ready, 1, mask.flush_at < 0 ? -1 : wait > 0 ? (int)wait : 0);
        if (found == 0) {
            flush_lines(&mask);
            continue;
        }
        const ssize_t got = found < 0 ? -1 : read(output[0], buffer, sizeof buffer);
        if (got == 0) {
            break;
        }
        if (got < 0) {
            if (errno == EINTR) {
                continue;
            }
            break;
        }
        const size_t before = mask.held.length;
        decode(&mask.decoder, buffer, (size_t)got, &mask.held);
        mask.units += utf16_units(mask.held.data + before, mask.held.length - before);
        if (mask.units >= LONG_LINE) {
            flush_lines(&mask);
        } else if (mask.flush_at < 0) {
            mask.flush_at = now_ms() + LINE_WAIT_MS;
        }
    }
    close(output[0]);

    int code;
    if (pid == 0) {
        const size_t before = mask.held.length;
        append_failure(&mask.held, argv[0], failure);
        mask.units += utf16_units(mask.held.data + before, mask.held.length - before);
        code = -failure & 0xFF; // what node exits with for a command it could not spawn
    } else {
        // A command can close its output and run on; what it said by then still shows in time.
        int status = 0;
        pid_t ended = waitpid(pid, &status, WNOHANG);
        while (ended == 0 && mask.flush_at >= 0) {
            const int64_t wait = mask.flush_at - now_ms();
            if (wait <= 0) {
                flush_lines(&mask);
                break;
            }
            const struct timespec limit = {.tv_sec = wait / 1000, .tv_nsec = wait % 1000 * 1000000};
            sigtimedwait(&child, NULL, &limit);
            ended = waitpid(pid, &status, WNOHANG);
        }
        code = ended == pid ? code_of(status) : wait_for(pid);
    }
    decode_end(&mask.decoder, &mask.held);
    send_held(&mask, mask.held.length);
    done(&plan->run);
    return code;
}

// The socket is beside this file, wherever OpenCode was told the shell is.
static bool find_socket(void) {
    const char *self = (const char *)(uintptr_t)getauxval(AT_EXECFN);
    char resolved[4096];
    if (self == NULL || self[0] != '/') {
        const ssize_t length = readlink("/proc/self/exe", resolved, sizeof resolved - 1);
        if (length <= 0) {
            return false;
        }
        resolved[length] = '\0';
        self = resolved;
    }
    const char *slash = strrchr(self, '/');
    const int length = snprintf(daemon_socket.sun_path, sizeof daemon_socket.sun_path, "%.*s/shell.sock", (int)(slash - self), self);
    return length > 0 && (size_t)length < sizeof daemon_socket.sun_path;
}

static bool prepare(const char *session, const char *command, Reply *plan) {
    char *cwd = getcwd(NULL, 0);
    if (cwd == NULL || !find_socket()) {
        free(cwd);
        return false;
    }
    Text body = {0};
    append_string(&body, "{\"session\":");
    append_json(&body, session, strlen(session));
    append_string(&body, ",\"command\":");
    append_json(&body, command, strlen(command));
    append_string(&body, ",\"cwd\":");
    append_json(&body, cwd, strlen(cwd));
    append_string(&body, "}");
    const bool answered = ask("/prepare", &body, plan);
    clear(&body);
    free(cwd);
    return answered;
}

int main(int argc, char **argv) {
    // As node does for what it starts: only the three standard streams reach the command.
    syscall(SYS_close_range, 3u, ~0u, 4u /* CLOSE_RANGE_CLOEXEC */);

    int first = 1;
    while (first < argc && (strcmp(argv[first], "-l") == 0 || strcmp(argv[first], "--login") == 0)) {
        first++;
    }
    const char *session = getenv("OPENCODE_SESSION_ID");
    // Anything but one command, or a command no session asked for, is bash's as it came.
    if (first + 1 >= argc || strcmp(argv[first], "-c") != 0 || session == NULL || session[0] == '\0') {
        argv[first - 1] = (char *)(uintptr_t)BASH;
        reset_signals();
        execv(BASH, argv + first - 1);
        fprintf(stderr, "failed to start " BASH ": spawn " BASH " %s\n", errno_name(errno));
        return 127;
    }

    // A reader that is gone is an error to write to, not the end of this: the command still ends and is reported.
    signal(SIGPIPE, SIG_IGN);
    Reply plan = {0};
    const bool answered = prepare(session, argv[first + 1], &plan);
    if (answered && plan.has_refused) {
        put(STDOUT_FILENO, plan.refused.data, plan.refused.length);
        say("\n");
        return 1;
    }
    if (!answered || plan.argc == 0 || (plan.masked && !plan.has_run)) {
        say(NOT_RUN);
        return 1;
    }
    char **command = calloc(plan.argc + 1, sizeof *command);
    if (command == NULL) {
        out_of_memory();
    }
    for (size_t at = 0; at < plan.argc; at++) {
        command[at] = plan.argv[at].data;
    }
    return plan.masked ? run_masked(session, command, &plan) : run_plain(command, &plan);
}
