// Streams: what was written and is not yet acknowledged, what arrived and is not yet read, and what to tell about it.
#include <openssl/rand.h>
#include <string.h>

#include "internal.h"

static size_t least(size_t a, size_t b) { return a < b ? a : b; }
static uint64_t least64(uint64_t a, uint64_t b) { return a < b ? a : b; }

int itq_streams_init(itq_conn *conn) {
  link_init(&conn->ready[0]);
  link_init(&conn->ready[1]);
  link_init(&conn->parked);
  link_init(&conn->notices);
  link_init(&conn->thirsty);
  if (RAND_bytes((uint8_t *)&conn->bucket_seed, sizeof conn->bucket_seed) != 1) return 0;
  conn->bucket_seed |= 1;
  conn->bucket_bits = 3;
  conn->buckets = itq_alloc(conn, sizeof(stream *) << conn->bucket_bits);
  if (conn->buckets == NULL) return 0;
  memset(conn->buckets, 0, sizeof(stream *) << conn->bucket_bits);
  return 1;
}

// The peer picks ids, so the seed keeps it from picking ones that share a bucket.
static size_t bucket_of(uint64_t seed, uint32_t bits, int64_t id) { return ((uint64_t)id * seed) >> (64 - bits); }

stream *itq_stream_at(itq_conn *conn, int64_t id) {
  stream *s = conn->buckets[bucket_of(conn->bucket_seed, conn->bucket_bits, id)];
  while (s != NULL && s->id != id) s = s->bucket;
  return s;
}

static void grow(itq_conn *conn) {
  uint32_t bits = conn->bucket_bits + 1;
  if (conn->streams >> conn->bucket_bits == 0 || bits > 20) return;
  stream **bigger = itq_alloc(conn, sizeof(stream *) << bits);
  if (bigger == NULL) return;
  memset(bigger, 0, sizeof(stream *) << bits);
  for (size_t i = 0; i < (size_t)1 << conn->bucket_bits; i++) {
    for (stream *s = conn->buckets[i], *next; s != NULL; s = next) {
      size_t to = bucket_of(conn->bucket_seed, bits, s->id);
      next = s->bucket;
      s->bucket = bigger[to];
      bigger[to] = s;
    }
  }
  itq_release(conn, conn->buckets);
  conn->buckets = bigger;
  conn->bucket_bits = bits;
}

stream *itq_stream_new(itq_conn *conn, int64_t id) {
  stream *s = itq_alloc(conn, sizeof *s);
  if (s == NULL) return NULL;
  memset(s, 0, sizeof *s);
  link_init(&s->sending);
  link_init(&s->noticed);
  link_init(&s->thirsty);
  s->id = id;
  int ours = ((id & 1) != 0) == (ngtcp2_conn_is_server2(conn->quic) != 0), both = ngtcp2_is_bidi_stream(id);
  s->can_send = both || ours;
  s->can_receive = both || !ours;
  grow(conn);
  size_t at = bucket_of(conn->bucket_seed, conn->bucket_bits, id);
  s->bucket = conn->buckets[at];
  conn->buckets[at] = s;
  conn->streams++;
  return s;
}

static void notice(itq_conn *conn, stream *s, uint32_t what) {
  s->notice |= what;
  if (!linked(&s->noticed)) link_last(&conn->notices, &s->noticed);
}

static void release_chunks(itq_conn *conn, chunk *c) {
  while (c != NULL) {
    chunk *next = c->next;
    itq_release(conn, c);
    c = next;
  }
}

// Appends to a list of chunks, a new chunk as large as what the stream already holds, so that many small pieces do not
// each cost one. Answers what did not fit in memory as a shorter length.
static size_t append(itq_conn *conn, chunk **first, chunk **last, const uint8_t *data, size_t len, uint64_t holds) {
  size_t done = 0;
  while (done < len) {
    chunk *c = *last;
    if (c == NULL || c->len == c->capacity) {
      size_t capacity = (size_t)least64(holds + len - done, CHUNK_MOST);
      if (capacity < CHUNK_LEAST) capacity = CHUNK_LEAST;
      c = itq_alloc(conn, sizeof *c + capacity);
      if (c == NULL) return done;
      c->next = NULL;
      c->len = 0;
      c->capacity = (uint32_t)capacity;
      if (*last != NULL) (*last)->next = c;
      else *first = c;
      *last = c;
    }
    size_t step = least(c->capacity - c->len, len - done);
    memcpy(c->data + c->len, data + done, step);
    c->len += (uint32_t)step;
    done += step;
  }
  return done;
}

// Lets the peer send as many bytes again as were read or thrown away.
static void credit(itq_conn *conn, stream *s, uint64_t bytes) {
  if (bytes == 0) return;
  if (!s->closed) ngtcp2_conn_extend_max_stream_offset(conn->quic, s->id, bytes);
  ngtcp2_conn_extend_max_offset(conn->quic, bytes);
  conn->owed_window += bytes;
}

static void discard_unread(itq_conn *conn, stream *s) {
  release_chunks(conn, s->in);
  s->in = s->in_last = NULL;
  s->in_at = 0;
  credit(conn, s, s->unread);
  s->unread = 0;
}

void itq_stream_unqueue(stream *s) {
  unlink_one(&s->sending);
  s->queued = QUEUED_NOWHERE;
}

static void discard_unsent(itq_conn *conn, stream *s) {
  release_chunks(conn, s->out);
  s->out = s->out_last = s->out_next = NULL;
  conn->unacked -= s->written - s->acked;
  s->acked = s->sent = s->written;
  itq_stream_unqueue(s);
  unlink_one(&s->thirsty);
}

static void gone_when_over(itq_conn *conn, stream *s) {
  if (s->closed && (!s->can_receive || s->read_over)) notice(conn, s, ITQ_STREAM_GONE);
}

// Gives the peer its streams back in handfuls rather than one frame for each.
static void owe_stream(itq_conn *conn, uint64_t *owed, uint64_t most, int both) {
  if (++*owed < most / 8) return;
  if (both) ngtcp2_conn_extend_max_streams_bidi(conn->quic, (size_t)*owed);
  else ngtcp2_conn_extend_max_streams_uni(conn->quic, (size_t)*owed);
  *owed = 0;
}

void itq_stream_forget(itq_conn *conn, stream *s) {
  if (!s->closed) ngtcp2_conn_set_stream_user_data(conn->quic, s->id, NULL);
  discard_unread(conn, s);
  discard_unsent(conn, s);
  unlink_one(&s->noticed);
  stream **at = &conn->buckets[bucket_of(conn->bucket_seed, conn->bucket_bits, s->id)];
  while (*at != s) at = &(*at)->bucket;
  *at = s->bucket;
  conn->streams--;
  if (!ngtcp2_conn_is_local_stream2(conn->quic, s->id)) {
    if (ngtcp2_is_bidi_stream(s->id)) owe_stream(conn, &conn->owed_bidi, conn->config.bidi_streams, 1);
    else owe_stream(conn, &conn->owed_uni, conn->config.uni_streams, 0);
  }
  itq_release(conn, s);
}

void itq_streams_free(itq_conn *conn) {
  if (conn->buckets == NULL) return;
  for (size_t i = 0; i < (size_t)1 << conn->bucket_bits; i++) {
    for (stream *s = conn->buckets[i], *next; s != NULL; s = next) {
      next = s->bucket;
      release_chunks(conn, s->in);
      release_chunks(conn, s->out);
      itq_release(conn, s);
    }
  }
  itq_release(conn, conn->buckets);
  conn->buckets = NULL;
}

int itq_stream_received(itq_conn *conn, stream *s, const uint8_t *data, size_t len, int end) {
  if (s->read_over) {
    credit(conn, s, len);
    return 1;
  }
  if (append(conn, &s->in, &s->in_last, data, len, s->unread) != len) return 0;
  s->unread += len;
  if (end) s->end_received = 1;
  notice(conn, s, ITQ_STREAM_READABLE);
  return 1;
}

void itq_stream_reset_by_peer(itq_conn *conn, stream *s, uint64_t code) {
  if (s->read_over) return;
  discard_unread(conn, s);
  s->was_reset = 1;
  s->reset_code = code;
  notice(conn, s, ITQ_STREAM_RESET);
}

void itq_stream_stopped_by_peer(itq_conn *conn, stream *s, uint64_t code) {
  if (s->send_over) return;
  discard_unsent(conn, s);
  s->send_over = s->stopped = 1;
  s->stop_code = code;
  notice(conn, s, ITQ_STREAM_STOP);
}

void itq_stream_closed(itq_conn *conn, stream *s) {
  s->closed = 1;
  discard_unsent(conn, s);
  s->send_over = 1;
  gone_when_over(conn, s);
}

static uint64_t limit_of(const itq_conn *conn, int pressed) {
  uint64_t limit = 2 * least64(conn->congestion_window, UINT32_MAX);
  if (limit > conn->config.stream_send_buffer) limit = conn->config.stream_send_buffer;
  if (limit < CHUNK_MOST || pressed) limit = CHUNK_MOST;
  return limit;
}

static uint64_t less(uint64_t from, uint64_t what) { return from > what ? from - what : 0; }

static uint64_t own_room(const itq_conn *conn, const stream *s, int pressed) {
  return less(limit_of(conn, pressed), s->written - s->acked);
}

static uint64_t shared_room(const itq_conn *conn) { return less(conn->config.send_buffer, conn->unacked); }

// Tells a writer that was turned away once a good part of the room is back, and not for every packet acknowledged. The
// stream's own acknowledgements ask again while it is the stream that holds too much, and the connection's otherwise.
static void notice_room(itq_conn *conn, stream *s) {
  if (!s->wants_room || s->send_over) return;
  uint64_t enough = limit_of(conn, s->pressed) / 4;
  if (own_room(conn, s, s->pressed) < enough) return;
  if (shared_room(conn) < enough) {
    if (!linked(&s->thirsty)) link_last(&conn->thirsty, &s->thirsty);
    return;
  }
  s->wants_room = 0;
  unlink_one(&s->thirsty);
  notice(conn, s, ITQ_STREAM_WRITABLE);
}

void itq_stream_notice_room(itq_conn *conn) {
  link *end = conn->thirsty.prev;
  while (linked(&conn->thirsty) && shared_room(conn) >= limit_of(conn, 0) / 4) {
    link *first = conn->thirsty.next;
    unlink_one(first);
    notice_room(conn, OF(stream, thirsty, first));
    if (first == end) break;
  }
}

void itq_stream_acked(itq_conn *conn, stream *s, uint64_t upto, int delivered) {
  if (s->send_over) return;
  if (upto > s->sent) upto = s->sent;
  if (upto > s->acked) {
    conn->unacked -= upto - s->acked;
    s->acked = upto;
    while (s->out != NULL && s->out_start + s->out->len <= upto) {
      chunk *c = s->out;
      if (s->out_next == c) s->out_next = c->next, s->out_next_at = 0;
      s->out_start += c->len;
      s->out = c->next;
      if (s->out == NULL) s->out_last = NULL;
      itq_release(conn, c);
    }
    notice_room(conn, s);
  }
  if (delivered && s->finish_sent) {
    s->send_over = 1;
    notice(conn, s, ITQ_STREAM_DELIVERED);
  }
}

// Queues a stream that has something to send, unless it waits its turn already.
void itq_stream_ready(itq_conn *conn, stream *s) {
  int waiting = s->sent < s->written || (s->finish && !s->finish_sent);
  if (!waiting || s->send_over || s->queued != QUEUED_NOWHERE) return;
  link_last(&conn->ready[s->yields ? 1 : 0], &s->sending);
  s->queued = s->yields ? QUEUED_YIELDING : QUEUED_READY;
}

void itq_stream_park(itq_conn *conn, stream *s) {
  itq_stream_unqueue(s);
  link_last(&conn->parked, &s->sending);
  s->queued = QUEUED_PARKED;
}

void itq_stream_unpark(itq_conn *conn) {
  while (linked(&conn->parked)) {
    stream *s = OF(stream, sending, conn->parked.next);
    itq_stream_unqueue(s);
    itq_stream_ready(conn, s);
  }
}

size_t itq_stream_gather(stream *s, ngtcp2_vec *out, size_t out_len, size_t bytes, int *finish) {
  size_t count = 0, total = 0;
  uint32_t at = s->out_next_at;
  for (chunk *c = s->out_next; c != NULL && count < out_len && total < bytes; c = c->next, at = 0) {
    if (c->len == at) continue;
    out[count].base = c->data + at;
    out[count].len = c->len - at;
    total += out[count++].len;
  }
  *finish = s->finish && total == s->written - s->sent;
  return count;
}

void itq_stream_advance(stream *s, size_t bytes, int finish) {
  s->sent += bytes;
  while (s->out_next != NULL) {
    size_t step = least(s->out_next->len - s->out_next_at, bytes);
    s->out_next_at += (uint32_t)step;
    bytes -= step;
    if (s->out_next_at < s->out_next->len) break;
    s->out_next = s->out_next->next;
    s->out_next_at = 0;
  }
  if (finish && s->sent == s->written) s->finish_sent = 1;
}

static int sendable(const stream *s) {
  if (s == NULL) return ITQ_NO_STREAM;
  if (!s->can_send) return ITQ_BAD_ARGUMENT;
  if (s->stopped) return ITQ_STREAM_STOPPED;
  return s->finish || s->send_over ? ITQ_STREAM_DONE : ITQ_OK;
}

int64_t itq_open(void *handle, uint32_t unidirectional) {
  itq_conn *conn = handle;
  int64_t id = -1;
  int refused = unidirectional ? ngtcp2_conn_open_uni_stream(conn->quic, &id, NULL)
                               : ngtcp2_conn_open_bidi_stream(conn->quic, &id, NULL);
  if (refused == NGTCP2_ERR_STREAM_ID_BLOCKED) {
    if (unidirectional) conn->want_uni = 1;
    else conn->want_bidi = 1;
    return ITQ_BLOCKED;
  }
  if (refused) return ITQ_NO_MEMORY;
  stream *s = itq_stream_new(conn, id);
  if (s == NULL) {
    ngtcp2_conn_shutdown_stream(conn->quic, 0, id, 0);
    return ITQ_NO_MEMORY;
  }
  ngtcp2_conn_set_stream_user_data(conn->quic, id, s);
  return id;
}

// A stream's first few bytes always have room, so that what says what a stream is never waits for the others.
static uint64_t room_of(const itq_conn *conn, const stream *s, int pressed) {
  uint64_t room = least64(own_room(conn, s, pressed), shared_room(conn));
  return s->written == 0 && room < FIRST_BYTES ? FIRST_BYTES : room;
}

// Remembers a writer there was no room for, until it writes again.
static void want_room(itq_conn *conn, stream *s, int pressed) {
  s->wants_room = 1;
  s->pressed = pressed;
  if (own_room(conn, s, pressed) > 0 && !linked(&s->thirsty)) link_last(&conn->thirsty, &s->thirsty);
}

int64_t itq_writable(void *handle, int64_t id, uint32_t pressed) {
  itq_conn *conn = handle;
  stream *s = itq_stream_at(conn, id);
  int refused = sendable(s);
  return refused ? refused : (int64_t)room_of(conn, s, pressed != 0);
}

int32_t itq_want_room(void *handle, int64_t id, uint32_t pressed) {
  itq_conn *conn = handle;
  stream *s = itq_stream_at(conn, id);
  int refused = sendable(s);
  if (refused) return refused;
  want_room(conn, s, pressed != 0);
  notice_room(conn, s);
  return ITQ_OK;
}

int64_t itq_write(void *handle, int64_t id, const uint8_t *data, size_t data_len, uint32_t finish, uint32_t pressed) {
  itq_conn *conn = handle;
  stream *s = itq_stream_at(conn, id);
  int refused = sendable(s);
  if (refused) return refused;
  uint64_t room = room_of(conn, s, pressed != 0);
  size_t take = room < data_len ? (size_t)room : data_len;
  if (take > 0) {
    chunk *last = s->out_last;
    uint32_t last_len = last == NULL ? 0 : last->len;
    size_t taken = append(conn, &s->out, &s->out_last, data, take, s->written - s->acked);
    if (taken == 0) return ITQ_NO_MEMORY;
    if (last == NULL) s->out_start = s->written;
    if (s->out_next == NULL) {
      int fits = last != NULL && last->len > last_len;
      s->out_next = fits ? last : last != NULL ? last->next : s->out;
      s->out_next_at = fits ? last_len : 0;
    }
    s->written += taken;
    conn->unacked += taken;
    take = taken;
  }
  if (take < data_len) {
    want_room(conn, s, pressed != 0);
  } else {
    s->wants_room = 0;
    unlink_one(&s->thirsty);
    if (finish) s->finish = 1;
  }
  itq_stream_ready(conn, s);
  return (int64_t)take;
}

static int answer_end(const stream *s, itq_read_answer *answer) {
  answer->end = s->was_reset ? 2 : s->end_received ? 1 : 0;
  answer->code = s->was_reset ? s->reset_code : 0;
  return ITQ_OK;
}

int32_t itq_readable(void *handle, int64_t id, itq_read_answer *answer) {
  stream *s = itq_stream_at(handle, id);
  memset(answer, 0, sizeof *answer);
  if (s == NULL) return ITQ_NO_STREAM;
  if (!s->can_receive) return ITQ_BAD_ARGUMENT;
  answer->len = s->unread;
  return answer_end(s, answer);
}

int32_t itq_read(void *handle, int64_t id, uint8_t *out, size_t out_len, itq_read_answer *answer) {
  itq_conn *conn = handle;
  stream *s = itq_stream_at(conn, id);
  memset(answer, 0, sizeof *answer);
  if (s == NULL) return ITQ_NO_STREAM;
  if (!s->can_receive) return ITQ_BAD_ARGUMENT;
  size_t done = 0;
  while (done < out_len && s->in != NULL) {
    chunk *c = s->in;
    size_t step = least(c->len - s->in_at, out_len - done);
    memcpy(out + done, c->data + s->in_at, step);
    done += step;
    s->in_at += (uint32_t)step;
    if (s->in_at < c->len) break;
    s->in = c->next;
    s->in_at = 0;
    if (s->in == NULL) s->in_last = NULL;
    itq_release(conn, c);
  }
  s->unread -= done;
  answer->len = done;
  credit(conn, s, done);
  if (s->unread == 0) {
    answer_end(s, answer);
    if (answer->end != 0 && !s->read_over) {
      s->read_over = 1;
      gone_when_over(conn, s);
    }
  }
  // A window's update waits until it is worth a packet.
  if (conn->owed_window >= least64(conn->config.stream_window, conn->config.window) / 8) {
    conn->owed_window = 0;
    answer->update = 1;
  }
  answer->held = conn->held;
  return ITQ_OK;
}

int32_t itq_reset(void *handle, int64_t id, uint64_t code) {
  itq_conn *conn = handle;
  stream *s = itq_stream_at(conn, id);
  if (s == NULL) return ITQ_NO_STREAM;
  if (!s->can_send || code > NGTCP2_MAX_VARINT) return ITQ_BAD_ARGUMENT;
  if (s->send_over) return ITQ_OK;
  if (ngtcp2_conn_shutdown_stream_write(conn->quic, 0, id, code) != 0) return ITQ_NO_MEMORY;
  discard_unsent(conn, s);
  s->send_over = 1;
  return ITQ_OK;
}

int32_t itq_stop(void *handle, int64_t id, uint64_t code) {
  itq_conn *conn = handle;
  stream *s = itq_stream_at(conn, id);
  if (s == NULL) return ITQ_NO_STREAM;
  if (!s->can_receive || code > NGTCP2_MAX_VARINT) return ITQ_BAD_ARGUMENT;
  if (s->read_over) return ITQ_OK;
  if (!s->end_received && !s->was_reset && !s->closed &&
      ngtcp2_conn_shutdown_stream_read(conn->quic, 0, id, code) != 0) {
    return ITQ_NO_MEMORY;
  }
  s->read_over = 1;
  discard_unread(conn, s);
  gone_when_over(conn, s);
  return ITQ_OK;
}

int32_t itq_yield(void *handle, int64_t id, uint32_t yielding) {
  itq_conn *conn = handle;
  stream *s = itq_stream_at(conn, id);
  if (s == NULL) return ITQ_NO_STREAM;
  if (s->yields == (yielding != 0)) return ITQ_OK;
  s->yields = yielding != 0;
  if (s->queued != QUEUED_PARKED) itq_stream_unqueue(s);
  itq_stream_ready(conn, s);
  return ITQ_OK;
}

void itq_datagram_drop(itq_conn *conn, datagrams *queue) {
  datagram *d = queue->first;
  if (d == NULL) return;
  queue->first = d->next;
  if (queue->first == NULL) queue->last = NULL;
  queue->bytes -= sizeof *d + d->len;
  itq_release(conn, d);
}

void itq_datagrams_free(itq_conn *conn, datagrams *queue) {
  while (queue->first != NULL) itq_datagram_drop(conn, queue);
}

int itq_datagram_push(itq_conn *conn, datagrams *queue, const uint8_t *data, size_t len) {
  datagram *d = itq_alloc(conn, sizeof *d + len);
  if (d == NULL) return 0;
  d->next = NULL;
  d->len = (uint32_t)len;
  if (len > 0) memcpy(d->data, data, len);
  if (queue->last != NULL) queue->last->next = d;
  else queue->first = d;
  queue->last = d;
  queue->bytes += sizeof *d + len;
  while (queue->bytes > DATAGRAM_BYTES && queue->first != d) itq_datagram_drop(conn, queue);
  return 1;
}

// The largest datagram that fits a packet on the path as it is now, whatever else the packet's header needs.
int64_t itq_datagram_room(void *handle) {
  itq_conn *conn = handle;
  const ngtcp2_transport_params *peer = ngtcp2_conn_get_remote_transport_params2(conn->quic);
  if (peer == NULL || peer->max_datagram_frame_size == 0) return ITQ_BAD_ARGUMENT;
  // A short header with the longest id and packet number, the frame's type and length, and the tag.
  uint64_t packet = ngtcp2_conn_get_path_max_tx_udp_payload_size2(conn->quic) - (1 + 20 + 4 + 3 + 16);
  uint64_t frame = peer->max_datagram_frame_size > 3 ? peer->max_datagram_frame_size - 3 : 0;
  return (int64_t)least64(packet, frame);
}

int32_t itq_datagram_send(void *handle, const uint8_t *data, size_t data_len) {
  itq_conn *conn = handle;
  int64_t room = itq_datagram_room(conn);
  if (room < 0) return ITQ_BAD_ARGUMENT;
  if (data_len > (uint64_t)room) return ITQ_TOO_LARGE;
  return itq_datagram_push(conn, &conn->out, data, data_len) ? ITQ_OK : ITQ_NO_MEMORY;
}

int64_t itq_datagram_read(void *handle, uint8_t *out, size_t out_len) {
  itq_conn *conn = handle;
  datagram *d = conn->in.first;
  if (d == NULL) return ITQ_BLOCKED;
  if (d->len > out_len) return ITQ_TOO_LARGE;
  int64_t len = d->len;
  memcpy(out, d->data, d->len);
  itq_datagram_drop(conn, &conn->in);
  return len;
}
