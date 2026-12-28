#ifndef ATRI_KMS_H
#define ATRI_KMS_H

#include <stdint.h>

#define ATRI_CANVAS_W 472
#define ATRI_CANVAS_H 266

/* X6 Pro (RK3562) verified portrait panel constants (480x960 @ 59.88Hz) */
#define ATRI_PANEL_X_OFFSET 107
#define ATRI_PANEL_Y_OFFSET 488 /* 960 - (0 + 472) */
#define ATRI_PANEL_BUF_W    266 /* rotated ATRI_CANVAS_H */
#define ATRI_PANEL_BUF_H    472 /* rotated ATRI_CANVAS_W */

#define ATRI_DEFAULT_CRTC_ID  68
#define ATRI_DEFAULT_PLANE_ID 76 /* Esmart1-win0, zpos=2 */

typedef struct {
    uint32_t handle;
    uint32_t fb_id;
    uint32_t pitch;
    uint64_t size;
    uint8_t *map;
} atri_kms_buf_t;

typedef struct {
    int fd;
    uint32_t crtc_id;
    uint32_t plane_id;
    int active;
    int front; /* 0 or 1 */
    atri_kms_buf_t buf[2];
    int dst_x;
    int dst_y;
    int dst_w;
    int dst_h;
    int last_err;
    uint64_t frames_presented;
} atri_kms_t;

void atri_kms_init_state(atri_kms_t *k);
int atri_kms_open(atri_kms_t *k);
void atri_kms_close(atri_kms_t *k);
int atri_kms_hide(atri_kms_t *k);

/*
 * Present a 472x266 RGBA8888 logical frame rotated 270 deg (CCW 90) onto the
 * X6 Pro panel at dst [107, 488, 266, 472].
 * ox, oy are logical pixel offsets (used for quake effect).
 */
int atri_kms_present(atri_kms_t *k, const uint8_t *rgba, int ox, int oy);

#endif /* ATRI_KMS_H */
