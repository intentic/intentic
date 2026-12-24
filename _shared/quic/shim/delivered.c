// Whether the peer has every byte of a stream and its end. ngtcp2 knows, and its acknowledgement callback cannot say: the
// one for a last frame with data looks the same with the end in it and without.
#include "ngtcp2_conn.h"

int itq_ngtcp2_delivered(ngtcp2_conn *conn, int64_t stream_id);
int itq_ngtcp2_delivered(ngtcp2_conn *conn, int64_t stream_id) {
  ngtcp2_strm *strm = ngtcp2_conn_find_stream(conn, stream_id);
  return strm != NULL && ngtcp2_strm_is_all_tx_data_fin_acked(strm);
}
