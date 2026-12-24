// TLS for Blood over AWS-LC's libssl: certificate slots, configurations and sessions, as flat C functions over handles.
// A session touches no socket: ciphertext goes in with `feed` and comes out with `drain`.
//
// A handle is a pointer in a uint64_t, so Blood can keep it and not look inside. Slots and configurations count their
// holders and may be used from several threads at once; a session belongs to one thread at a time.
#ifndef INTENTIC_AWSLC_TLS_H
#define INTENTIC_AWSLC_TLS_H

#include <stddef.h>
#include <stdint.h>

// ---- Certificate slots ------------------------------------------------------------------------------------------

// 0 when there is no memory.
uint64_t itc_tls_slot_new(void);
void itc_tls_slot_share(uint64_t slot);
void itc_tls_slot_release(uint64_t slot);
// Takes a PEM chain, leaf first, and its key. 0 when the slot holds them now; otherwise it holds what it held and the
// answer says what is wrong: 1 the chain does not read, 2 it has no certificate, 3 the key does not read, 4 the key is
// of a kind TLS does not use, 5 the key is another certificate's, 6 no memory.
int32_t itc_tls_slot_replace(uint64_t slot, const uint8_t *chain, size_t chain_len, const uint8_t *key, size_t key_len);
void itc_tls_slot_clear(uint64_t slot);
int32_t itc_tls_slot_present(uint64_t slot);

// ---- Slots by name ----------------------------------------------------------------------------------------------
// Which slot is presented for which name. It may change at any time, and every configuration made with it goes by it.

// 0 when there is no memory.
uint64_t itc_tls_names_new(void);
void itc_tls_names_share(uint64_t names);
void itc_tls_names_release(uint64_t names);
// The slot a server presents for a name, `*.` first for one label of any name; an empty name is every other one. For a
// client, the slot under the empty name is what it presents when a server asks. 0 for what is no name, or no memory.
int32_t itc_tls_names_present(uint64_t names, const uint8_t *name, size_t name_len, uint64_t slot);
// Has the name present what a name never given does.
void itc_tls_names_present_no_more(uint64_t names, const uint8_t *name, size_t name_len);

// ---- Configurations ---------------------------------------------------------------------------------------------
// Everything up to the first session is set from one thread; after that nothing changes it but the slots.

// It holds `names` as well; 0 is a client that presents nothing.
uint64_t itc_tls_config_new(int32_t server, uint64_t names);
void itc_tls_config_share(uint64_t config);
void itc_tls_config_release(uint64_t config);
// The protocols of RFC 7301's ProtocolNameList: a length byte and the name, for each.
int32_t itc_tls_config_alpn(uint64_t config, const uint8_t *wire, size_t wire_len);
// Named groups, most wanted first.
int32_t itc_tls_config_groups(uint64_t config, const uint16_t *groups, size_t count);
int32_t itc_tls_config_versions(uint64_t config, uint16_t least, uint16_t most);
// What a client trusts. Each adds; the answer is how many certificates it took, and -1 for a failure.
int32_t itc_tls_config_roots_bundled(uint64_t config);
int32_t itc_tls_config_roots_pem(uint64_t config, const uint8_t *pem, size_t pem_len);
// `ca_only` takes a certificate only when it is a self-signed authority.
int32_t itc_tls_config_root_der(uint64_t config, const uint8_t *der, size_t der_len, int32_t ca_only);
// A certificate refused wherever it stands in a chain, whoever issued it.
int32_t itc_tls_config_deny_der(uint64_t config, const uint8_t *der, size_t der_len);
// Takes any certificate from a server. The handshake still proves that the server holds its key.
void itc_tls_config_trust_anyone(uint64_t config);
// The time certificates are checked against, in seconds since 1970, instead of the clock.
void itc_tls_config_clock(uint64_t config, int64_t now);

// ---- Sessions ---------------------------------------------------------------------------------------------------

// A client's session to `name`, a DNS name or an IP address; a server's has no name. 0 for a name that is neither.
uint64_t itc_tls_session_new(uint64_t config, const uint8_t *name, size_t name_len);
void itc_tls_session_free(uint64_t session);
// How many bytes of ciphertext `feed` takes now.
uint64_t itc_tls_session_room(uint64_t session);
uint64_t itc_tls_session_feed(uint64_t session, const uint8_t *cipher, size_t cipher_len);
// The transport has ended: what is still missing is missing for good.
void itc_tls_session_end(uint64_t session);
// 1 once the handshake is done, 0 while it needs more from the peer, -1 when it failed.
int32_t itc_tls_session_step(uint64_t session);
// 0 with the bytes written in `got`, -1 when the session failed; the bytes before a failure are still good.
int32_t itc_tls_session_read(uint64_t session, uint8_t *out, size_t out_len, uint64_t *got);
// The same, and -2 after our own close_notify.
int32_t itc_tls_session_write(uint64_t session, const uint8_t *plain, size_t plain_len, uint64_t *took);
// The ciphertext waiting to be sent, and up to `out_len` bytes of it.
uint64_t itc_tls_session_pending(uint64_t session);
uint64_t itc_tls_session_drain(uint64_t session, uint8_t *out, size_t out_len);
int32_t itc_tls_session_close_notify(uint64_t session);
int32_t itc_tls_session_is_established(uint64_t session);
int32_t itc_tls_session_peer_closed(uint64_t session);
uint16_t itc_tls_session_group(uint64_t session);
uint16_t itc_tls_session_version(uint64_t session);
uint16_t itc_tls_session_cipher(uint64_t session);
// These three answer the length, and write it when `out_len` is enough. 0 is none.
uint64_t itc_tls_session_alpn(uint64_t session, uint8_t *out, size_t out_len);
uint64_t itc_tls_session_server_name(uint64_t session, uint8_t *out, size_t out_len);
uint64_t itc_tls_session_peer_certificate(uint64_t session, uint64_t index, uint8_t *out, size_t out_len);

enum {
  ITC_TLS_FAULT_NONE = 0,
  // The peer's certificate; `code` is AWS-LC's X509_V_ERR_*.
  ITC_TLS_FAULT_CERTIFICATE = 1,
  // The peer refused us; `code` is the alert it sent.
  ITC_TLS_FAULT_ALERT = 2,
  // The transport ended where the protocol does not.
  ITC_TLS_FAULT_TRUNCATED = 3,
  // A server with nothing in the slot for the name asked for.
  ITC_TLS_FAULT_NO_CERTIFICATE = 4,
  // The peer broke the protocol; the reason is AWS-LC's.
  ITC_TLS_FAULT_PROTOCOL = 5,
};
// For a QUIC library that moves the handshake itself: an SSL of this configuration, for TLS 1.3 alone and without a
// transport, whose certificates are presented and checked as a session's are. NULL for a name that is none. The caller
// sets the QUIC method and may use the app data, and gives the SSL back to itc_tls_quic_free and not to SSL_free.
void *itc_tls_quic_new(uint64_t config, const uint8_t *name, size_t name_len);
void itc_tls_quic_free(void *ssl);
// Why a certificate was refused, or that there was none to present. NULL when neither is so; good until the SSL is freed.
const char *itc_tls_quic_refusal(void *ssl);

// Why the session failed. Answers the reason's length, cut to `out_len`.
uint64_t itc_tls_session_fault(uint64_t session, int32_t *kind, int32_t *code, uint8_t *out, size_t out_len);

#endif
