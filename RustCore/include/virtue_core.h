#ifndef VIRTUE_CORE_H
#define VIRTUE_CORE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Pass readable byte spans valid for the duration of the call. The absolute
// filesystem path must exclude its trailing NUL. Serialize writes per journal.
// If requested, index_json receives a NUL-terminated array of entry metadata
// on success or NULL on failure. Release it with virtue_free_index.
// Status: 0 success, 1 invalid snapshot, 2 file error, 3 invalid argument or panic.
int32_t virtue_write_snapshot(const uint8_t *json, size_t json_len,
                              const char *path, size_t path_len, char **index_json);

// Returns JSON owned by the caller, or NULL. Release with virtue_free_index.
char *virtue_reference_request(const uint8_t *json, size_t len);

void virtue_free_index(char *index_json);

#ifdef __cplusplus
}
#endif

#endif
