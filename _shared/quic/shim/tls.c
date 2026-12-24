// The TLS of a connection: a session of _shared/awslc's, which knows whom to trust and what to show, whose messages and
// secrets go to ngtcp2 rather than into records.
#include <ngtcp2/ngtcp2_crypto_boringssl.h>
#include <openssl/err.h>
#include <openssl/rand.h>
#include <string.h>

#include "internal.h"

static ngtcp2_conn *conn_of(SSL *ssl) {
  ngtcp2_crypto_conn_ref *ref = SSL_get_app_data(ssl);
  return ref->get_conn(ref);
}

static int set_read_secret(SSL *ssl, enum ssl_encryption_level_t level, const SSL_CIPHER *cipher, const uint8_t *secret,
                           size_t len) {
  (void)cipher;
  return ngtcp2_crypto_derive_and_install_rx_key(
             conn_of(ssl), NULL, NULL, NULL, ngtcp2_crypto_boringssl_from_ssl_encryption_level(level), secret, len) == 0;
}

static int set_write_secret(SSL *ssl, enum ssl_encryption_level_t level, const SSL_CIPHER *cipher,
                            const uint8_t *secret, size_t len) {
  (void)cipher;
  return ngtcp2_crypto_derive_and_install_tx_key(
             conn_of(ssl), NULL, NULL, NULL, ngtcp2_crypto_boringssl_from_ssl_encryption_level(level), secret, len) == 0;
}

static int add_handshake_data(SSL *ssl, enum ssl_encryption_level_t level, const uint8_t *data, size_t len) {
  ngtcp2_conn *conn = conn_of(ssl);
  int wrong = ngtcp2_conn_submit_crypto_data(conn, ngtcp2_crypto_boringssl_from_ssl_encryption_level(level), data, len);
  if (wrong != 0) ngtcp2_conn_set_tls_error(conn, wrong);
  return wrong == 0;
}

static int flush_flight(SSL *ssl) {
  (void)ssl;
  return 1;
}

static int send_alert(SSL *ssl, enum ssl_encryption_level_t level, uint8_t alert) {
  (void)level;
  ngtcp2_conn_set_tls_alert(conn_of(ssl), alert);
  return 1;
}

static const SSL_QUIC_METHOD METHOD = {set_read_secret, set_write_secret, add_handshake_data, flush_flight, send_alert};

SSL *itq_tls_session(uint64_t config, const uint8_t *name, size_t name_len, int server, void *app_data) {
  SSL *ssl = itc_tls_quic_new(config, name, name_len);
  if (ssl == NULL) return NULL;
  SSL_set_app_data(ssl, app_data);
  if (SSL_is_server(ssl) == server && SSL_set_quic_method(ssl, &METHOD)) return ssl;
  itc_tls_quic_free(ssl);
  ERR_clear_error();
  return NULL;
}

int32_t itq_tls_serves(uint64_t config) {
  SSL *ssl = itq_tls_session(config, NULL, 0, 1, NULL);
  itc_tls_quic_free(ssl);
  return ssl != NULL;
}

int32_t itq_random(uint8_t *out, size_t out_len) { return RAND_bytes(out, out_len) == 1; }
