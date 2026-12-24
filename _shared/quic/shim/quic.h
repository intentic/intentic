// The whole C surface Blood sees of ngtcp2 and AWS-LC's TLS: QUIC connections that are given packets and times and give
// packets and events back. Nothing here opens a socket or reads a clock but the last three functions, which send and
// receive batches on a socket the caller owns.
//
// A pointer returned here is a handle Blood cannot look inside. Every buffer comes with its length, every function checks
// what it is given, and a refusal is a negative ITQ_ code. Derived in part from Blood's pkg/quic (LICENSE.blood).
#ifndef INTENTIC_QUIC_SHIM_H
#define INTENTIC_QUIC_SHIM_H
#include <stddef.h>
#include <stdint.h>

enum {
  ITQ_OK = 0,
  ITQ_BAD_ARGUMENT = -1,
  ITQ_NO_MEMORY = -2,
  ITQ_NO_STREAM = -3,     // closed on both sides and read to its end, or never opened
  ITQ_BLOCKED = -4,       // the peer allows no more streams now, or the socket no more packets
  ITQ_STREAM_STOPPED = -5,  // the peer asked for no more on this stream
  ITQ_STREAM_DONE = -6,   // written after its end or its reset
  ITQ_DRAINING = -7,      // the peer closed: nothing more is sent
  ITQ_TIMED_OUT = -8,     // silent for the idle time
  ITQ_HANDSHAKE_TIMED_OUT = -9,
  ITQ_DROP = -10,         // forget the connection without a word
  ITQ_RETRY = -11,        // forget it, and ask the client to prove its address
  ITQ_FAILED = -12,       // broken: itq_close(ITQ_CLOSE_FAILED) writes the packet that says why
  ITQ_NO_VERSION = -13,   // the server speaks no version this does
  ITQ_TOO_LARGE = -14,
};

typedef struct {
  uint8_t ip[16];
  uint32_t scope;
  uint16_t port;
  uint8_t family;  // 4 or 6; 0 is no address
  uint8_t ecn;     // of the datagram this address belongs to, where one does
} itq_addr;

typedef struct {
  uint64_t idle_ns;
  uint64_t keep_alive_ns;  // 0 sends none
  uint64_t handshake_ns;
  uint64_t window;         // unread bytes the peer may have here at once, over all streams
  uint64_t stream_window;  // and on one
  uint64_t bidi_streams;   // streams the peer may hold open at once
  uint64_t uni_streams;
  uint64_t send_buffer;    // bytes written and not yet acknowledged, over all streams
  uint64_t stream_send_buffer;
  uint64_t max_udp_payload;
  uint64_t datagram;       // the largest DATAGRAM frame taken; 0 is no datagrams
  uint32_t congestion;     // 0 NewReno, 1 CUBIC, 2 BBR
  uint32_t reserved;
} itq_config;

// What the caller schedules a connection by, answered with every call that may change it.
typedef struct {
  uint64_t expiry;  // when itq_expire is next due; UINT64_MAX is never
  uint64_t held;    // bytes of memory the connection holds
  uint32_t events;  // 1 when itq_next_event has one
  uint32_t ids;     // 1 when itq_next_id has one
} itq_state;

enum {
  ITQ_EVENT_CONNECTED = 1,
  ITQ_EVENT_STREAM = 2,
  ITQ_EVENT_DATAGRAM = 3,
  ITQ_EVENT_STREAMS = 4,  // the peer allows another stream after ITQ_BLOCKED; `flags` 1 for unidirectional
  ITQ_EVENT_MOVED = 5,    // the peer's address is another one now
};

enum {
  ITQ_ID_NEW = 1,  // packets to this connection id are this connection's from now on
  ITQ_ID_GONE = 2,
};

enum {
  ITQ_STREAM_OPENED = 1,
  ITQ_STREAM_READABLE = 2,
  ITQ_STREAM_WRITABLE = 4,
  ITQ_STREAM_RESET = 8,
  ITQ_STREAM_STOP = 16,
  ITQ_STREAM_DELIVERED = 32,  // finished, and the peer has every byte
  ITQ_STREAM_GONE = 64,       // last: the id is unknown from here on
};

typedef struct {
  uint32_t kind;
  uint32_t flags;
  int64_t stream;
  uint64_t reset_code;
  uint64_t stop_code;
} itq_event;

typedef struct {
  uint32_t kind;
  uint32_t len;
  uint8_t id[20];
} itq_id;

typedef struct {
  itq_addr to;
  itq_addr from;
  uint32_t segment;  // every packet in the batch is this long but the last, which may be shorter
  uint32_t ecn;
} itq_sent;

typedef struct {
  uint64_t len;
  uint64_t code;
  uint32_t end;     // 0 more may come, 1 finished, 2 reset with `code`
  uint32_t update;  // 1 when the peer's window is worth a packet: transmit soon
  uint64_t held;    // as in itq_state
} itq_read_answer;

typedef struct {
  uint64_t code;
  uint32_t kind;  // 0 none, 1 the peer's application, 2 the peer's transport, 3 a stateless reset, 4 ours: the transport failed
  uint32_t reason_len;
} itq_ending;

typedef struct {
  uint64_t rtt_ns, min_rtt_ns, window, in_flight, sent_packets, sent_bytes, received_packets, received_bytes, lost_packets,
      discarded_packets;
} itq_stats;

// What a datagram is, before any connection is asked.
enum { ITQ_ROUTE_DROP = 0, ITQ_ROUTE_LONG = 1, ITQ_ROUTE_SHORT = 2, ITQ_ROUTE_VERSION = 3 };
typedef struct {
  uint32_t kind;
  uint32_t dcid_len;
  uint32_t scid_len;
  uint8_t dcid[20];
  uint8_t scid[20];
} itq_route_answer;

// TLS is a configuration of _shared/awslc's, by its handle there. A connection holds it for as long as it lives. This says
// whether one is a server's.
int32_t itq_tls_serves(uint64_t config);

int32_t itq_random(uint8_t *out, size_t out_len);

int32_t itq_route(const uint8_t *packet, size_t packet_len, itq_route_answer *out);
// Whether a packet may open a connection: 0 it may not; 1 it may; 2 it may and proved its address with our Retry; 3 it
// carries a token of ours that is stale or another address's.
int32_t itq_admit(const uint8_t *packet, size_t packet_len, const uint8_t *key, size_t key_len, const itq_addr *from,
                  uint64_t now);
int64_t itq_write_versions(const uint8_t *dcid, size_t dcid_len, const uint8_t *scid, size_t scid_len, uint8_t *out,
                           size_t out_len);
int64_t itq_write_retry(const uint8_t *packet, size_t packet_len, const uint8_t *key, size_t key_len,
                        const itq_addr *from, uint64_t now, uint8_t *out, size_t out_len);
int64_t itq_write_refusal(const uint8_t *packet, size_t packet_len, uint64_t code, uint8_t *out, size_t out_len);
int64_t itq_write_reset(const uint8_t *key, size_t key_len, const uint8_t *dcid, size_t dcid_len, uint8_t *out,
                        size_t out_len);

void *itq_client(uint64_t tls, const uint8_t *name, size_t name_len, const itq_addr *local, const itq_addr *remote,
                 const itq_config *config, uint64_t now);
void *itq_server(uint64_t tls, const uint8_t *packet, size_t packet_len, const uint8_t *key, size_t key_len,
                 const itq_addr *local, const itq_addr *remote, const itq_config *config, uint64_t now);
void itq_free(void *conn);
uint64_t itq_live(void);

// Takes one datagram, or several of `segment` bytes laid end to end, and answers how many bytes it took: it stops before
// a datagram that names another connection.
int64_t itq_receive(void *conn, const uint8_t *data, size_t data_len, size_t segment, const itq_addr *local,
                    const itq_addr *remote, uint64_t now, itq_state *state);
// Writes the next batch of packets, all to one address, and answers its length: 0 is nothing now. Called until it is.
int64_t itq_transmit(void *conn, uint8_t *out, size_t out_len, uint64_t now, itq_sent *sent, itq_state *state);
int32_t itq_expire(void *conn, uint64_t now, itq_state *state);
enum { ITQ_CLOSE_APPLICATION = 0, ITQ_CLOSE_TRANSPORT = 1, ITQ_CLOSE_FAILED = 2 };
int64_t itq_close(void *conn, uint32_t kind, uint64_t code, const uint8_t *reason, size_t reason_len, uint8_t *out,
                  size_t out_len, uint64_t now, itq_sent *sent);
void itq_ending_of(void *conn, itq_ending *out, uint8_t *reason, size_t reason_len);
uint64_t itq_probe_timeout(void *conn);

// Answers the event's kind, or 0. What happens to one stream between two calls is one event.
int32_t itq_next_event(void *conn, itq_event *out);
// The same for the connection ids, which the caller must hear of before it routes another packet.
int32_t itq_next_id(void *conn, itq_id *out);
int32_t itq_alpn(void *conn, uint8_t *out, size_t out_len);
int32_t itq_group(void *conn);
int32_t itq_peer(void *conn, itq_addr *out);
void itq_stats_of(void *conn, itq_stats *out);
int32_t itq_update_keys(void *conn, uint64_t now);

int64_t itq_open(void *conn, uint32_t unidirectional);
int64_t itq_writable(void *conn, int64_t stream, uint32_t pressed);
// Has an event tell when there is a good part of the room again, which may be at once.
int32_t itq_want_room(void *conn, int64_t stream, uint32_t pressed);
int64_t itq_write(void *conn, int64_t stream, const uint8_t *data, size_t data_len, uint32_t finish, uint32_t pressed);
int32_t itq_read(void *conn, int64_t stream, uint8_t *out, size_t out_len, itq_read_answer *answer);
int32_t itq_readable(void *conn, int64_t stream, itq_read_answer *answer);
int32_t itq_reset(void *conn, int64_t stream, uint64_t code);
int32_t itq_stop(void *conn, int64_t stream, uint64_t code);
int32_t itq_yield(void *conn, int64_t stream, uint32_t yielding);
int32_t itq_datagram_send(void *conn, const uint8_t *data, size_t data_len);
int64_t itq_datagram_read(void *conn, uint8_t *out, size_t out_len);
int64_t itq_datagram_room(void *conn);

// One datagram, or a run of equal ones the kernel joined, in a batch's buffer.
typedef struct {
  itq_addr remote;
  itq_addr local;
  uint32_t offset;
  uint32_t len;
  uint32_t segment;
  uint32_t reserved;
} itq_batch;
// What a socket can do: cut one buffer into datagrams, join datagrams into one buffer, and that it is an IPv6 one.
enum { ITQ_UDP_SEGMENTS = 1, ITQ_UDP_JOINS = 2, ITQ_UDP_V6 = 4 };
int32_t itq_udp_prepare(int32_t fd, uint32_t buffer_bytes);
// Answers how many entries of `batch` it filled, or ITQ_BLOCKED when there is nothing to read. It may be 0 with more to
// come: what arrived was no use to anybody.
int32_t itq_udp_receive(int32_t fd, uint8_t *buffer, size_t buffer_len, itq_batch *batch, size_t batch_len);
// Answers how many entries left; fewer than given when the socket is full. A datagram the network refuses counts as sent:
// it is lost like any other. `features` loses ITQ_UDP_SEGMENTS when the interface turns out not to have it.
int32_t itq_udp_send(int32_t fd, const uint8_t *buffer, size_t buffer_len, const itq_batch *batch, size_t batch_len,
                     uint32_t *features);
#endif
