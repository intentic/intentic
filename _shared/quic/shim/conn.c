// A connection: packets and times go in, packets and events come out. Derived in part from Blood's pkg/quic.
#include <openssl/rand.h>
#include <stdlib.h>
#include <string.h>

#include "internal.h"

static atomic_uint_fast64_t live;

uint64_t itq_live(void) { return atomic_load(&live); }

// Every allocation of a connection is counted, ngtcp2's too, so that a peer cannot make one hold more than it may: past
// that, an allocation fails and the connection with it.
typedef struct {
  _Alignas(16) size_t len;
} allocation;

static void *counted_alloc(size_t len, void *user_data) {
  itq_conn *conn = user_data;
  if (len > conn->held_most || conn->held + len > conn->held_most) return NULL;
  allocation *a = malloc(sizeof *a + len);
  if (a == NULL) return NULL;
  a->len = len;
  conn->held += len;
  return a + 1;
}

static void counted_free(void *at, void *user_data) {
  itq_conn *conn = user_data;
  if (at == NULL) return;
  allocation *a = (allocation *)at - 1;
  conn->held -= a->len;
  free(a);
}

static void *counted_calloc(size_t count, size_t size, void *user_data) {
  if (size != 0 && count > SIZE_MAX / size) return NULL;
  void *at = counted_alloc(count * size, user_data);
  if (at != NULL) memset(at, 0, count * size);
  return at;
}

static void *counted_realloc(void *at, size_t len, void *user_data) {
  void *bigger = counted_alloc(len, user_data);
  if (bigger != NULL && at != NULL) {
    size_t had = ((allocation *)at - 1)->len;
    memcpy(bigger, at, had < len ? had : len);
    counted_free(at, user_data);
  }
  return bigger;
}

void *itq_alloc(itq_conn *conn, size_t len) { return counted_alloc(len, conn); }
void itq_release(itq_conn *conn, void *at) { counted_free(at, conn); }

static void tell_id(itq_conn *conn, uint32_t kind, const uint8_t *id, size_t len) {
  uint32_t at = (conn->ids_first + conn->ids_count++) % ID_EVENTS;
  conn->ids[at].kind = kind;
  conn->ids[at].len = (uint32_t)len;
  memcpy(conn->ids[at].id, id, len);
}

static ngtcp2_conn *conn_of_ref(ngtcp2_crypto_conn_ref *ref) { return ((itq_conn *)ref->user_data)->quic; }

static void on_rand(uint8_t *out, size_t len, const ngtcp2_rand_ctx *ctx) {
  (void)ctx;
  // Without chance there is nothing safe to go on with.
  if (RAND_bytes(out, len) != 1) abort();
}

static int on_new_id(ngtcp2_conn *quic, ngtcp2_cid *id, ngtcp2_stateless_reset_token *token, size_t len, void *user) {
  itq_conn *conn = user;
  (void)quic;
  if (conn->ids_count == ID_EVENTS || len != ID_BYTES || RAND_bytes(id->data, len) != 1) {
    return NGTCP2_ERR_CALLBACK_FAILURE;
  }
  id->datalen = len;
  if (ngtcp2_crypto_generate_stateless_reset_token(token->data, conn->key, KEY_BYTES, id) != 0) {
    return NGTCP2_ERR_CALLBACK_FAILURE;
  }
  tell_id(conn, ITQ_ID_NEW, id->data, len);
  return 0;
}

static int on_id_gone(ngtcp2_conn *quic, const ngtcp2_cid *id, void *user) {
  itq_conn *conn = user;
  (void)quic;
  if (conn->ids_count == ID_EVENTS) return NGTCP2_ERR_CALLBACK_FAILURE;
  tell_id(conn, ITQ_ID_GONE, id->data, id->datalen);
  return 0;
}

static int on_handshake(ngtcp2_conn *quic, void *user) {
  (void)quic;
  ((itq_conn *)user)->tell_connected = 1;
  return 0;
}

static int on_stream_open(ngtcp2_conn *quic, int64_t id, void *user) {
  itq_conn *conn = user;
  stream *s = itq_stream_new(conn, id);
  if (s == NULL) return NGTCP2_ERR_CALLBACK_FAILURE;
  ngtcp2_conn_set_stream_user_data(quic, id, s);
  s->notice |= ITQ_STREAM_OPENED;
  link_last(&conn->notices, &s->noticed);
  return 0;
}

static int on_stream_data(ngtcp2_conn *quic, uint32_t flags, int64_t id, uint64_t offset, const uint8_t *data,
                          size_t len, void *user, void *stream_user) {
  (void)offset;
  if (stream_user == NULL) {
    ngtcp2_conn_extend_max_stream_offset(quic, id, len);
    ngtcp2_conn_extend_max_offset(quic, len);
    return 0;
  }
  return itq_stream_received(user, stream_user, data, len, (flags & NGTCP2_STREAM_DATA_FLAG_FIN) != 0)
             ? 0
             : NGTCP2_ERR_CALLBACK_FAILURE;
}

static int on_stream_acked(ngtcp2_conn *quic, int64_t id, uint64_t offset, uint64_t len, void *user,
                           void *stream_user) {
  if (stream_user != NULL) itq_stream_acked(user, stream_user, offset + len, itq_ngtcp2_delivered(quic, id));
  return 0;
}

static int on_stream_reset(ngtcp2_conn *quic, int64_t id, uint64_t size, uint64_t code, void *user,
                           void *stream_user) {
  (void)quic, (void)id, (void)size;
  if (stream_user != NULL) itq_stream_reset_by_peer(user, stream_user, code);
  return 0;
}

static int on_stop_sending(ngtcp2_conn *quic, int64_t id, uint64_t code, void *user, void *stream_user) {
  (void)quic, (void)id;
  if (stream_user != NULL) itq_stream_stopped_by_peer(user, stream_user, code);
  return 0;
}

static int on_stream_close(ngtcp2_conn *quic, uint32_t flags, int64_t id, uint64_t rx_code, uint64_t tx_code,
                           void *user, void *stream_user) {
  (void)quic, (void)flags, (void)id, (void)rx_code, (void)tx_code;
  if (stream_user != NULL) itq_stream_closed(user, stream_user);
  return 0;
}

static int on_stream_window(ngtcp2_conn *quic, int64_t id, uint64_t most, void *user, void *stream_user) {
  (void)quic, (void)id, (void)most;
  if (stream_user != NULL) itq_stream_ready(user, stream_user);
  return 0;
}

static int on_window(ngtcp2_conn *quic, uint64_t most, void *user) {
  (void)quic, (void)most;
  itq_stream_unpark(user);
  return 0;
}

static int on_bidi_allowed(ngtcp2_conn *quic, uint64_t most, void *user) {
  itq_conn *conn = user;
  (void)quic, (void)most;
  if (conn->want_bidi) conn->want_bidi = 0, conn->tell_bidi = 1;
  return 0;
}

static int on_uni_allowed(ngtcp2_conn *quic, uint64_t most, void *user) {
  itq_conn *conn = user;
  (void)quic, (void)most;
  if (conn->want_uni) conn->want_uni = 0, conn->tell_uni = 1;
  return 0;
}

static int on_datagram(ngtcp2_conn *quic, uint32_t flags, const uint8_t *data, size_t len, void *user) {
  itq_conn *conn = user;
  (void)quic, (void)flags;
  if (!itq_datagram_push(conn, &conn->in, data, len)) return NGTCP2_ERR_CALLBACK_FAILURE;
  conn->tell_datagram = 1;
  return 0;
}

static int on_stateless_reset(ngtcp2_conn *quic, const ngtcp2_pkt_stateless_reset2 *reset, void *user) {
  (void)quic, (void)reset;
  ((itq_conn *)user)->was_reset = 1;
  return 0;
}

static const ngtcp2_callbacks CALLBACKS = {
    .client_initial = ngtcp2_crypto_client_initial_cb,
    .recv_client_initial = ngtcp2_crypto_recv_client_initial_cb,
    .recv_crypto_data = ngtcp2_crypto_recv_crypto_data_cb,
    .handshake_completed = on_handshake,
    .encrypt = ngtcp2_crypto_encrypt_cb,
    .decrypt = ngtcp2_crypto_decrypt_cb,
    .hp_mask = ngtcp2_crypto_hp_mask_cb,
    .recv_stream_data = on_stream_data,
    .acked_stream_data_offset = on_stream_acked,
    .stream_open = on_stream_open,
    .recv_retry = ngtcp2_crypto_recv_retry_cb,
    .extend_max_local_streams_bidi = on_bidi_allowed,
    .extend_max_local_streams_uni = on_uni_allowed,
    .rand = on_rand,
    .remove_connection_id = on_id_gone,
    .update_key = ngtcp2_crypto_update_key_cb,
    .stream_reset = on_stream_reset,
    .extend_max_stream_data = on_stream_window,
    .delete_crypto_aead_ctx = ngtcp2_crypto_delete_crypto_aead_ctx_cb,
    .delete_crypto_cipher_ctx = ngtcp2_crypto_delete_crypto_cipher_ctx_cb,
    .recv_datagram = on_datagram,
    .version_negotiation = ngtcp2_crypto_version_negotiation_cb,
    .recv_stateless_reset2 = on_stateless_reset,
    .get_new_connection_id2 = on_new_id,
    .get_path_challenge_data2 = ngtcp2_crypto_get_path_challenge_data2_cb,
    .recv_stop_sending = on_stop_sending,
    .stream_close2 = on_stream_close,
    .extend_max_data = on_window,
};

// What fits an Ethernet frame over IPv6, over IPv4 with PPPoE, and through a common tunnel.
static const uint16_t PROBES[] = {1452, 1406, 1342};

static itq_conn *blank(const itq_config *config, const itq_addr *remote) {
  itq_conn *conn = calloc(1, sizeof *conn);
  if (conn == NULL) return NULL;
  atomic_fetch_add(&live, 1);
  conn->config = *config;
  conn->remote = *remote;
  conn->remote.ecn = 0;
  itq_config *c = &conn->config;
  if (c->stream_send_buffer < CHUNK_MOST) c->stream_send_buffer = CHUNK_MOST;
  if (c->send_buffer < c->stream_send_buffer) c->send_buffer = c->stream_send_buffer;
  // Twice what is buffered for its chunks and their gaps, and enough for ngtcp2's own books and every stream's.
  conn->held_most = 2 * c->window + 2 * c->send_buffer + 2 * (c->bidi_streams + c->uni_streams) * CHUNK_LEAST +
                    2 * DATAGRAM_BYTES + 4 * 1024 * 1024;
  conn->mem = (ngtcp2_mem){.user_data = conn,
                           .malloc = counted_alloc,
                           .free = counted_free,
                           .calloc = counted_calloc,
                           .realloc = counted_realloc};
  conn->ref.get_conn = conn_of_ref;
  conn->ref.user_data = conn;
  if (!itq_streams_init(conn)) {
    itq_free(conn);
    return NULL;
  }
  return conn;
}

static void configure(const itq_config *config, uint64_t now, ngtcp2_settings *settings,
                      ngtcp2_transport_params *params) {
  static const ngtcp2_cc_algo CONGESTION[] = {NGTCP2_CC_ALGO_RENO, NGTCP2_CC_ALGO_CUBIC, NGTCP2_CC_ALGO_BBR};
  ngtcp2_settings_default(settings);
  settings->cc_algo = CONGESTION[config->congestion];
  settings->initial_ts = now;
  settings->max_tx_udp_payload_size = config->max_udp_payload;
  settings->handshake_timeout = config->handshake_ns;
  settings->pmtud_probes = PROBES;
  settings->pmtud_probeslen = sizeof PROBES / sizeof *PROBES;
  ngtcp2_transport_params_default(params);
  params->initial_max_stream_data_bidi_local = config->stream_window;
  params->initial_max_stream_data_bidi_remote = config->stream_window;
  params->initial_max_stream_data_uni = config->stream_window;
  params->initial_max_data = config->window;
  params->initial_max_streams_bidi = config->bidi_streams;
  params->initial_max_streams_uni = config->uni_streams;
  params->max_idle_timeout = config->idle_ns;
  params->max_datagram_frame_size = config->datagram;
  params->active_connection_id_limit = 4;
}

static int config_valid(const itq_config *c) {
  return c->window <= NGTCP2_MAX_VARINT / 4 && c->stream_window <= c->window && c->bidi_streams <= 1 << 20 &&
         c->uni_streams <= 1 << 20 && c->send_buffer <= NGTCP2_MAX_VARINT / 4 && c->congestion <= 2 &&
         c->max_udp_payload >= NGTCP2_MAX_UDP_PAYLOAD_SIZE && c->max_udp_payload <= 65527 && c->datagram <= 65535 &&
         c->handshake_ns > 0;
}

static int paths(const itq_addr *local, const itq_addr *remote, ngtcp2_sockaddr_union addrs[2], ngtcp2_path *path) {
  ngtcp2_socklen lens[2];
  if (!itq_to_sockaddr(local, &addrs[0], &lens[0]) || !itq_to_sockaddr(remote, &addrs[1], &lens[1])) return 0;
  memset(path, 0, sizeof *path);
  ngtcp2_addr_init(&path->local, &addrs[0].sa, lens[0]);
  ngtcp2_addr_init(&path->remote, &addrs[1].sa, lens[1]);
  return 1;
}

static void *ready(itq_conn *conn, uint64_t tls, const uint8_t *name, size_t name_len) {
  conn->ssl = itq_tls_session(tls, name, name_len, name == NULL, &conn->ref);
  if (conn->ssl == NULL) {
    itq_free(conn);
    return NULL;
  }
  ngtcp2_conn_set_tls_native_handle(conn->quic, conn->ssl);
  if (conn->config.keep_alive_ns > 0) ngtcp2_conn_set_keep_alive_timeout(conn->quic, conn->config.keep_alive_ns);
  return conn;
}

void *itq_client(uint64_t tls, const uint8_t *name, size_t name_len, const itq_addr *local, const itq_addr *remote,
                 const itq_config *config, uint64_t now) {
  ngtcp2_cid dcid = {.datalen = 16}, scid = {.datalen = ID_BYTES};
  ngtcp2_settings settings;
  ngtcp2_transport_params params;
  ngtcp2_sockaddr_union addrs[2];
  ngtcp2_path path;
  if (name_len == 0 || !config_valid(config) || !paths(local, remote, addrs, &path) ||
      RAND_bytes(dcid.data, dcid.datalen) != 1 || RAND_bytes(scid.data, scid.datalen) != 1) {
    return NULL;
  }
  itq_conn *conn = blank(config, remote);
  if (conn == NULL) return NULL;
  if (RAND_bytes(conn->key, KEY_BYTES) != 1) {
    itq_free(conn);
    return NULL;
  }
  configure(&conn->config, now, &settings, &params);
  if (ngtcp2_conn_client_new(&conn->quic, &dcid, &scid, &path, NGTCP2_PROTO_VER_V1, &CALLBACKS, &settings, &params,
                             &conn->mem, conn) != 0) {
    conn->quic = NULL;
    itq_free(conn);
    return NULL;
  }
  tell_id(conn, ITQ_ID_NEW, scid.data, scid.datalen);
  return ready(conn, tls, name, name_len);
}

void *itq_server(uint64_t tls, const uint8_t *packet, size_t packet_len, const uint8_t *key, size_t key_len,
                 const itq_addr *local, const itq_addr *remote, const itq_config *config, uint64_t now) {
  ngtcp2_pkt_hd hd;
  ngtcp2_cid original, scid = {.datalen = ID_BYTES};
  ngtcp2_settings settings;
  ngtcp2_transport_params params;
  ngtcp2_sockaddr_union addrs[2];
  ngtcp2_path path;
  if (key_len != KEY_BYTES || !config_valid(config) || !paths(local, remote, addrs, &path) || RAND_bytes(scid.data, scid.datalen) != 1) {
    return NULL;
  }
  int opening = itq_opening(packet, packet_len, key, remote, now, &hd, &original);
  if (opening != 1 && opening != 2) return NULL;
  itq_conn *conn = blank(config, remote);
  if (conn == NULL) return NULL;
  memcpy(conn->key, key, KEY_BYTES);
  configure(&conn->config, now, &settings, &params);
  params.original_dcid = opening == 2 ? original : hd.dcid;
  params.original_dcid_present = 1;
  if (opening == 2) {
    params.retry_scid = hd.dcid;
    params.retry_scid_present = 1;
    settings.token = hd.token;
    settings.tokenlen = hd.tokenlen;
    settings.token_type = NGTCP2_TOKEN_TYPE_RETRY;
  }
  params.stateless_reset_token_present = 1;
  if (ngtcp2_crypto_generate_stateless_reset_token(params.stateless_reset_token, key, KEY_BYTES, &scid) != 0 ||
      ngtcp2_conn_server_new(&conn->quic, &hd.scid, &scid, &path, hd.version, &CALLBACKS, &settings, &params,
                             &conn->mem, conn) != 0) {
    conn->quic = NULL;
    itq_free(conn);
    return NULL;
  }
  tell_id(conn, ITQ_ID_NEW, scid.data, scid.datalen);
  // The client uses the id it chose until it learns ours, and a late copy of its first packet still names it.
  tell_id(conn, ITQ_ID_NEW, hd.dcid.data, hd.dcid.datalen);
  return ready(conn, tls, NULL, 0);
}

void itq_free(void *handle) {
  itq_conn *conn = handle;
  if (conn == NULL) return;
  itq_streams_free(conn);
  itq_datagrams_free(conn, &conn->in);
  itq_datagrams_free(conn, &conn->out);
  ngtcp2_conn_del(conn->quic);
  itc_tls_quic_free(conn->ssl);
  OPENSSL_cleanse(conn->key, KEY_BYTES);
  free(conn);
  atomic_fetch_sub(&live, 1);
}

// ngtcp2 holds that time never goes back, and ends the process when it does.
static uint64_t forward(const itq_conn *conn, uint64_t now) {
  uint64_t last = ngtcp2_conn_get_timestamp(conn->quic);
  return now < last ? last : now;
}

static void state_of(const itq_conn *conn, itq_state *out) {
  out->expiry = ngtcp2_conn_get_expiry2(conn->quic);
  out->held = conn->held;
  out->events = conn->tell_connected || conn->tell_moved || conn->tell_datagram || conn->tell_bidi ||
                conn->tell_uni || linked(&conn->notices);
  out->ids = conn->ids_count > 0;
}

static int refusal(itq_conn *conn, int error) {
  conn->error = error;
  switch (error) {
    case NGTCP2_ERR_DRAINING:
    case NGTCP2_ERR_CLOSING:
      return ITQ_DRAINING;
    case NGTCP2_ERR_RETRY:
      return ITQ_RETRY;
    case NGTCP2_ERR_DROP_CONN:
      return ITQ_DROP;
    case NGTCP2_ERR_IDLE_CLOSE:
      return ITQ_TIMED_OUT;
    case NGTCP2_ERR_HANDSHAKE_TIMEOUT:
      return ITQ_HANDSHAKE_TIMED_OUT;
    case NGTCP2_ERR_RECV_VERSION_NEGOTIATION:
      return ITQ_NO_VERSION;
    default:
      return ITQ_FAILED;
  }
}

static void after(itq_conn *conn, itq_state *state) {
  ngtcp2_conn_info info;
  ngtcp2_conn_get_conn_info2(conn->quic, &info);
  conn->congestion_window = info.cwnd;
  itq_addr remote;
  itq_from_sockaddr(ngtcp2_conn_get_path2(conn->quic)->remote.addr, &remote);
  if (!itq_same_addr(&remote, &conn->remote)) {
    conn->remote = remote;
    conn->tell_moved = 1;
  }
  itq_stream_notice_room(conn);
  state_of(conn, state);
}

// Whether two datagrams from one sender are for one connection, by the id after a short header's first byte.
static int same_connection(const uint8_t *a, size_t a_len, const uint8_t *b, size_t b_len) {
  if (a_len <= ID_BYTES || b_len <= ID_BYTES || ((a[0] | b[0]) & 0x80) != 0) return 0;
  return memcmp(a + 1, b + 1, ID_BYTES) == 0;
}

int64_t itq_receive(void *handle, const uint8_t *data, size_t data_len, size_t segment, const itq_addr *local,
                    const itq_addr *remote, uint64_t now, itq_state *state) {
  itq_conn *conn = handle;
  ngtcp2_sockaddr_union addrs[2];
  ngtcp2_path path;
  ngtcp2_pkt_info info = {.ecn = remote->ecn & 3};
  if (segment == 0 || !paths(local, remote, addrs, &path)) return ITQ_BAD_ARGUMENT;
  now = forward(conn, now);
  size_t at = 0, first = segment < data_len ? segment : data_len;
  while (at < data_len) {
    size_t len = data_len - at < segment ? data_len - at : segment;
    if (at > 0 && !same_connection(data, first, data + at, len)) break;
    int error = ngtcp2_conn_read_pkt(conn->quic, &path, &info, data + at, len, now);
    if (error != 0) return refusal(conn, error);
    at += len;
  }
  after(conn, state);
  return (int64_t)at;
}

int32_t itq_expire(void *handle, uint64_t now, itq_state *state) {
  itq_conn *conn = handle;
  int error = ngtcp2_conn_handle_expiry(conn->quic, forward(conn, now));
  if (error != 0) return refusal(conn, error);
  after(conn, state);
  return ITQ_OK;
}

// Fills one packet: datagrams first, which are worth nothing late, then the streams in turn.
static ngtcp2_ssize write_packet(ngtcp2_conn *quic, ngtcp2_path *path, ngtcp2_pkt_info *info, uint8_t *out,
                                 size_t out_len, ngtcp2_tstamp now, void *user) {
  itq_conn *conn = user;
  while (conn->out.first != NULL) {
    datagram *d = conn->out.first;
    // The path may have become narrower since it was queued.
    if ((int64_t)d->len > itq_datagram_room(conn)) {
      itq_datagram_drop(conn, &conn->out);
      continue;
    }
    int accepted = 0;
    ngtcp2_ssize wrote = ngtcp2_conn_write_datagram(quic, path, info, out, out_len, &accepted,
                                                    NGTCP2_WRITE_DATAGRAM_FLAG_MORE, 0, d->data, d->len, now);
    if (accepted) itq_datagram_drop(conn, &conn->out);
    if (wrote != NGTCP2_ERR_WRITE_MORE) return wrote;
  }
  for (;;) {
    link *list = linked(&conn->ready[0]) ? &conn->ready[0] : &conn->ready[1];
    if (!linked(list)) break;
    stream *s = OF(stream, sending, list->next);
    ngtcp2_vec pieces[8];
    int finish = 0;
    size_t count = itq_stream_gather(s, pieces, 8, out_len, &finish);
    ngtcp2_ssize taken = -1;
    uint32_t flags = NGTCP2_WRITE_STREAM_FLAG_MORE | NGTCP2_WRITE_STREAM_FLAG_ALLOW_TAIL_SPLIT_MERGE |
                     (finish ? NGTCP2_WRITE_STREAM_FLAG_FIN : 0);
    ngtcp2_ssize wrote =
        ngtcp2_conn_writev_stream(quic, path, info, out, out_len, &taken, flags, s->id, pieces, count, now);
    if (wrote == NGTCP2_ERR_STREAM_DATA_BLOCKED) {
      // Its own window opens it again, or the connection's.
      if (ngtcp2_conn_get_max_stream_data_left2(quic, s->id) == 0) itq_stream_unqueue(s);
      else itq_stream_park(conn, s);
      continue;
    }
    if (wrote == NGTCP2_ERR_STREAM_SHUT_WR || wrote == NGTCP2_ERR_STREAM_NOT_FOUND) {
      itq_stream_unqueue(s);
      continue;
    }
    if (taken >= 0) {
      size_t offered = 0;
      for (size_t i = 0; i < count; i++) offered += pieces[i].len;
      itq_stream_advance(s, (size_t)taken, finish && (size_t)taken == offered);
      // To the back of the queue, or out of it.
      itq_stream_unqueue(s);
      itq_stream_ready(conn, s);
    }
    if (wrote != NGTCP2_ERR_WRITE_MORE) return wrote;
  }
  return ngtcp2_conn_writev_stream(quic, path, info, out, out_len, NULL, 0, -1, NULL, 0, now);
}

int64_t itq_transmit(void *handle, uint8_t *out, size_t out_len, uint64_t now, itq_sent *sent, itq_state *state) {
  itq_conn *conn = handle;
  ngtcp2_path_storage path;
  ngtcp2_pkt_info info = {0};
  size_t segment = 0, most = ngtcp2_conn_get_max_tx_udp_payload_size2(conn->quic);
  if (out_len < most) return ITQ_BAD_ARGUMENT;
  now = forward(conn, now);
  // What the pace allows at once, and what one send of the kernel's segmentation takes.
  size_t quantum = ngtcp2_conn_get_send_quantum2(conn->quic);
  if (quantum < most) quantum = most;
  if (quantum > 65000) quantum = 65000;
  if (quantum > out_len) quantum = out_len;
  ngtcp2_path_storage_zero(&path);
  ngtcp2_ssize wrote = ngtcp2_conn_write_aggregate_pkt2(conn->quic, &path.path, &info, out, quantum, &segment,
                                                        write_packet, 64, now);
  if (wrote < 0) return refusal(conn, (int)wrote);
  ngtcp2_conn_update_pkt_tx_time(conn->quic, now);
  memset(sent, 0, sizeof *sent);
  if (wrote > 0) {
    itq_from_sockaddr(path.path.remote.addr, &sent->to);
    itq_from_sockaddr(path.path.local.addr, &sent->from);
    sent->segment = (uint32_t)segment;
    sent->ecn = info.ecn;
  }
  state_of(conn, state);
  return wrote;
}

int64_t itq_close(void *handle, uint32_t kind, uint64_t code, const uint8_t *reason, size_t reason_len, uint8_t *out,
                  size_t out_len, uint64_t now, itq_sent *sent) {
  itq_conn *conn = handle;
  ngtcp2_ccerr error;
  ngtcp2_path_storage path;
  ngtcp2_pkt_info info = {0};
  if (out_len < NGTCP2_MAX_UDP_PAYLOAD_SIZE || code > NGTCP2_MAX_VARINT) return ITQ_BAD_ARGUMENT;
  ngtcp2_ccerr_default(&error);
  if (kind == ITQ_CLOSE_APPLICATION) ngtcp2_ccerr_set_application_error(&error, code, reason, reason_len);
  else if (kind == ITQ_CLOSE_TRANSPORT) ngtcp2_ccerr_set_transport_error(&error, code, reason, reason_len);
  else if (conn->error == NGTCP2_ERR_CRYPTO) {
    ngtcp2_ccerr_set_tls_alert(&error, ngtcp2_conn_get_tls_alert2(conn->quic), reason, reason_len);
  } else {
    ngtcp2_ccerr_set_liberr(&error, conn->error, reason, reason_len);
  }
  ngtcp2_path_storage_zero(&path);
  memset(sent, 0, sizeof *sent);
  ngtcp2_ssize wrote =
      ngtcp2_conn_write_connection_close(conn->quic, &path.path, &info, out, out_len, &error, forward(conn, now));
  if (wrote < 0) return ITQ_DROP;
  if (wrote > 0) {
    itq_from_sockaddr(path.path.remote.addr, &sent->to);
    itq_from_sockaddr(path.path.local.addr, &sent->from);
    sent->segment = (uint32_t)wrote;
    sent->ecn = info.ecn;
  }
  return wrote;
}

static uint32_t copy_reason(const void *from, size_t len, uint8_t *out, size_t out_len) {
  if (len > out_len) len = out_len;
  if (len > 0) memcpy(out, from, len);
  return (uint32_t)len;
}

void itq_ending_of(void *handle, itq_ending *out, uint8_t *reason, size_t reason_len) {
  itq_conn *conn = handle;
  memset(out, 0, sizeof *out);
  if (conn->was_reset) {
    out->kind = 3;
  } else if (conn->error == NGTCP2_ERR_DRAINING || conn->error == NGTCP2_ERR_CLOSING) {
    const ngtcp2_ccerr *said = ngtcp2_conn_get_ccerr2(conn->quic);
    out->kind = said->type == NGTCP2_CCERR_TYPE_APPLICATION ? 1 : 2;
    out->code = said->error_code;
    out->reason_len = copy_reason(said->reason, said->reasonlen, reason, reason_len);
  } else if (conn->error != 0) {
    const char *text = ngtcp2_strerror(conn->error);
    out->kind = 4;
    out->code = ngtcp2_err_infer_quic_transport_error_code(conn->error);
    if (conn->error == NGTCP2_ERR_CRYPTO) {
      uint8_t alert = ngtcp2_conn_get_tls_alert2(conn->quic);
      const char *refusal = itc_tls_quic_refusal(conn->ssl);
      out->code = NGTCP2_CRYPTO_ERROR | alert;
      text = refusal != NULL ? refusal : SSL_alert_desc_string_long(alert);
    }
    out->reason_len = copy_reason(text, strlen(text), reason, reason_len);
  }
}

uint64_t itq_probe_timeout(void *handle) { return ngtcp2_conn_get_pto2(((itq_conn *)handle)->quic); }

int32_t itq_next_id(void *handle, itq_id *out) {
  itq_conn *conn = handle;
  memset(out, 0, sizeof *out);
  if (conn->ids_count == 0) return 0;
  *out = conn->ids[conn->ids_first];
  conn->ids_first = (conn->ids_first + 1) % ID_EVENTS;
  conn->ids_count--;
  return (int32_t)out->kind;
}

int32_t itq_next_event(void *handle, itq_event *out) {
  itq_conn *conn = handle;
  memset(out, 0, sizeof *out);
  out->stream = -1;
  if (conn->tell_connected) {
    conn->tell_connected = 0;
    out->kind = ITQ_EVENT_CONNECTED;
  } else if (conn->tell_moved) {
    conn->tell_moved = 0;
    out->kind = ITQ_EVENT_MOVED;
  } else if (conn->tell_datagram) {
    conn->tell_datagram = 0;
    out->kind = ITQ_EVENT_DATAGRAM;
  } else if (conn->tell_bidi || conn->tell_uni) {
    out->kind = ITQ_EVENT_STREAMS;
    out->flags = conn->tell_bidi ? 0 : 1;
    if (conn->tell_bidi) conn->tell_bidi = 0;
    else conn->tell_uni = 0;
  } else if (linked(&conn->notices)) {
    stream *s = OF(stream, noticed, conn->notices.next);
    out->kind = ITQ_EVENT_STREAM;
    out->stream = s->id;
    out->flags = s->notice;
    out->reset_code = s->reset_code;
    out->stop_code = s->stop_code;
    s->notice = 0;
    unlink_one(&s->noticed);
    if (out->flags & ITQ_STREAM_GONE) itq_stream_forget(conn, s);
  }
  return (int32_t)out->kind;
}

int32_t itq_alpn(void *handle, uint8_t *out, size_t out_len) {
  const uint8_t *name = NULL;
  unsigned len = 0;
  SSL_get0_alpn_selected(((itq_conn *)handle)->ssl, &name, &len);
  if (len > out_len) return 0;
  return (int32_t)copy_reason(name, len, out, out_len);
}

int32_t itq_group(void *handle) { return SSL_get_group_id(((itq_conn *)handle)->ssl); }

int32_t itq_peer(void *handle, itq_addr *out) {
  *out = ((itq_conn *)handle)->remote;
  return ITQ_OK;
}

void itq_stats_of(void *handle, itq_stats *out) {
  ngtcp2_conn_info info;
  ngtcp2_conn_get_conn_info2(((itq_conn *)handle)->quic, &info);
  *out = (itq_stats){.rtt_ns = info.smoothed_rtt,
                     .min_rtt_ns = info.min_rtt,
                     .window = info.cwnd,
                     .in_flight = info.bytes_in_flight,
                     .sent_packets = info.pkt_sent,
                     .sent_bytes = info.bytes_sent,
                     .received_packets = info.pkt_recv,
                     .received_bytes = info.bytes_recv,
                     .lost_packets = info.pkt_lost,
                     .discarded_packets = info.pkt_discarded};
}

int32_t itq_update_keys(void *handle, uint64_t now) {
  itq_conn *conn = handle;
  return ngtcp2_conn_initiate_key_update(conn->quic, forward(conn, now)) == 0 ? ITQ_OK : ITQ_BLOCKED;
}
