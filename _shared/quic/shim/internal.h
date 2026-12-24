// What the shim's files share and Blood never sees.
#ifndef INTENTIC_QUIC_INTERNAL_H
#define INTENTIC_QUIC_INTERNAL_H
#include <netinet/in.h>
#include <ngtcp2/ngtcp2.h>
#include <ngtcp2/ngtcp2_crypto.h>
#include <openssl/ssl.h>
#include <stdatomic.h>

#include "quic.h"

enum {
  ID_BYTES = 8,         // every connection id made here
  KEY_BYTES = 32,       // the endpoint's key: Retry tokens and stateless resets come from it
  CHUNK_LEAST = 2048,
  CHUNK_MOST = 65536,
  FIRST_BYTES = 16,
  DATAGRAM_BYTES = 256 * 1024,  // queued per direction; the oldest go first
  ID_EVENTS = 64,
};

// Of _shared/awslc's shim (tls.h there), which this links with. A configuration is one of its handles.
void itc_tls_config_share(uint64_t config);
void itc_tls_config_release(uint64_t config);
void *itc_tls_quic_new(uint64_t config, const uint8_t *name, size_t name_len);
void itc_tls_quic_free(void *ssl);
const char *itc_tls_quic_refusal(void *ssl);

// NULL for a configuration of the other side's kind.
SSL *itq_tls_session(uint64_t config, const uint8_t *name, size_t name_len, int server, void *app_data);

typedef struct chunk {
  struct chunk *next;
  uint32_t len;
  uint32_t capacity;
  uint8_t data[];
} chunk;

typedef struct link {
  struct link *next, *prev;
} link;

typedef struct stream {
  link sending;   // in the list `queued` names
  link noticed;   // in conn->notices
  link thirsty;   // in conn->thirsty
  struct stream *bucket;
  int64_t id;
  uint64_t stop_code, reset_code;

  // Written and not yet acknowledged: from `acked` to `written`, of which what is before `sent` was in a packet once.
  chunk *out, *out_last, *out_next;
  uint64_t out_start;  // where in the stream the first chunk begins
  uint32_t out_next_at;
  uint64_t acked, sent, written;

  // Received in order and not yet read.
  chunk *in, *in_last;
  uint32_t in_at;
  uint64_t unread;

  uint32_t notice;  // the ITQ_STREAM_ bits not told yet
  uint8_t can_send, can_receive;
  uint8_t queued;
  uint8_t finish, finish_sent, stopped, send_over;  // send_over: reset, stopped, or delivered
  uint8_t wants_room, pressed, yields;              // pressed: turned away while memory was short
  uint8_t end_received, was_reset, read_over;  // read_over: nothing more will be read
  uint8_t closed;                              // ngtcp2 has let it go
} stream;

enum { QUEUED_NOWHERE, QUEUED_READY, QUEUED_YIELDING, QUEUED_PARKED };

typedef struct datagram {
  struct datagram *next;
  uint32_t len;
  uint8_t data[];
} datagram;

typedef struct {
  datagram *first, *last;
  size_t bytes;
} datagrams;

struct itq_conn {
  ngtcp2_conn *quic;
  SSL *ssl;
  ngtcp2_crypto_conn_ref ref;
  ngtcp2_mem mem;
  uint64_t held, held_most;
  itq_config config;
  uint8_t key[KEY_BYTES];
  itq_addr remote;

  stream **buckets;
  uint32_t bucket_bits, streams;
  uint64_t bucket_seed;
  link ready[2];  // streams with something to send; the second is served when the first has nothing
  link parked;    // and those that wait for the connection's own window
  link notices;
  link thirsty;   // turned away because the connection as a whole holds too much
  uint64_t unacked;       // written and not acknowledged, over all streams
  uint64_t congestion_window;
  uint64_t owed_window;   // read since the peer was last told
  uint64_t owed_bidi, owed_uni;

  datagrams in, out;

  itq_id ids[ID_EVENTS];
  uint32_t ids_first, ids_count;
  uint8_t tell_connected, tell_moved, tell_datagram, tell_bidi, tell_uni;
  uint8_t want_bidi, want_uni;
  uint8_t was_reset;  // by a stateless reset
  int error;          // what ngtcp2 said when it broke
};
typedef struct itq_conn itq_conn;

void *itq_alloc(itq_conn *conn, size_t len);
void itq_release(itq_conn *conn, void *at);

// Reads a client's first packet: what itq_admit answers, with the header and the id it chose before any Retry.
int itq_opening(const uint8_t *packet, size_t packet_len, const uint8_t *key, const itq_addr *from, uint64_t now,
                ngtcp2_pkt_hd *hd, ngtcp2_cid *original);
int itq_to_sockaddr(const itq_addr *in, ngtcp2_sockaddr_union *out, ngtcp2_socklen *len);
void itq_from_sockaddr(const ngtcp2_sockaddr *in, itq_addr *out);
int itq_same_addr(const itq_addr *a, const itq_addr *b);

// Streams, as the connection's callbacks and packet writer use them.
int itq_streams_init(itq_conn *conn);
void itq_streams_free(itq_conn *conn);
stream *itq_stream_at(itq_conn *conn, int64_t id);
stream *itq_stream_new(itq_conn *conn, int64_t id);
int itq_stream_received(itq_conn *conn, stream *s, const uint8_t *data, size_t len, int end);
void itq_stream_acked(itq_conn *conn, stream *s, uint64_t upto, int delivered);
void itq_stream_reset_by_peer(itq_conn *conn, stream *s, uint64_t code);
void itq_stream_stopped_by_peer(itq_conn *conn, stream *s, uint64_t code);
void itq_stream_closed(itq_conn *conn, stream *s);
void itq_stream_forget(itq_conn *conn, stream *s);
void itq_stream_ready(itq_conn *conn, stream *s);
void itq_stream_unqueue(stream *s);
void itq_stream_park(itq_conn *conn, stream *s);
size_t itq_stream_gather(stream *s, ngtcp2_vec *out, size_t out_len, size_t bytes, int *finish);
void itq_stream_advance(stream *s, size_t bytes, int finish);
void itq_stream_unpark(itq_conn *conn);
void itq_stream_notice_room(itq_conn *conn);
void itq_datagrams_free(itq_conn *conn, datagrams *queue);
void itq_datagram_drop(itq_conn *conn, datagrams *queue);
int itq_datagram_push(itq_conn *conn, datagrams *queue, const uint8_t *data, size_t len);

// Compiled into the ngtcp2 archive by build.sh, because ngtcp2 keeps the answer to itself.
int itq_ngtcp2_delivered(ngtcp2_conn *conn, int64_t stream_id);

static inline void link_init(link *l) { l->next = l->prev = l; }
static inline int linked(const link *l) { return l->next != l; }
static inline void unlink_one(link *l) {
  l->prev->next = l->next;
  l->next->prev = l->prev;
  link_init(l);
}
static inline void link_last(link *list, link *l) {
  l->prev = list->prev;
  l->next = list;
  list->prev->next = l;
  list->prev = l;
}
#define OF(type, member, at) ((type *)(void *)((char *)(at) - offsetof(type, member)))
#endif
