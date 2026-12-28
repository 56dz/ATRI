#include "atri_kms.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <unistd.h>

/* Minimal Linux DRM UAPI definitions (stable kernel ABI, zero libdrm dep) */
struct drm_mode_create_dumb {
    uint32_t height;
    uint32_t width;
    uint32_t bpp;
    uint32_t flags;
    uint32_t handle;
    uint32_t pitch;
    uint64_t size;
};
struct drm_mode_map_dumb {
    uint32_t handle;
    uint32_t pad;
    uint64_t offset;
};
struct drm_mode_destroy_dumb {
    uint32_t handle;
};
struct drm_mode_fb_cmd2 {
    uint32_t fb_id;
    uint32_t width;
    uint32_t height;
    uint32_t pixel_format;
    uint32_t flags;
    uint32_t handles[4];
    uint32_t pitches[4];
    uint32_t offsets[4];
    uint64_t modifier[4];
};
struct drm_mode_set_plane {
    uint32_t plane_id;
    uint32_t crtc_id;
    uint32_t fb_id;
    uint32_t flags;
    int32_t crtc_x;
    int32_t crtc_y;
    uint32_t crtc_w;
    uint32_t crtc_h;
    uint32_t src_x;
    uint32_t src_y;
    uint32_t src_h;
    uint32_t src_w;
};

#define ATRI_DRM_IOCTL_BASE 'd'
#define ATRI_DRM_IOWR(nr, type) _IOWR(ATRI_DRM_IOCTL_BASE, nr, type)
#define ATRI_DRM_MODE_RMFB         ATRI_DRM_IOWR(0xAF, unsigned int)
#define ATRI_DRM_MODE_CREATE_DUMB  ATRI_DRM_IOWR(0xB2, struct drm_mode_create_dumb)
#define ATRI_DRM_MODE_MAP_DUMB     ATRI_DRM_IOWR(0xB3, struct drm_mode_map_dumb)
#define ATRI_DRM_MODE_DESTROY_DUMB ATRI_DRM_IOWR(0xB4, struct drm_mode_destroy_dumb)
#define ATRI_DRM_MODE_SETPLANE     ATRI_DRM_IOWR(0xB7, struct drm_mode_set_plane)
#define ATRI_DRM_MODE_ADDFB2       ATRI_DRM_IOWR(0xB8, struct drm_mode_fb_cmd2)
#define ATRI_DRM_FORMAT_XRGB8888   0x34325258U

void atri_kms_init_state(atri_kms_t *k) {
    memset(k, 0, sizeof(*k));
    k->fd = -1;
    k->crtc_id = ATRI_DEFAULT_CRTC_ID;
    k->plane_id = ATRI_DEFAULT_PLANE_ID;
    k->dst_x = ATRI_PANEL_X_OFFSET;
    k->dst_y = ATRI_PANEL_Y_OFFSET;
    k->dst_w = ATRI_PANEL_BUF_W;
    k->dst_h = ATRI_PANEL_BUF_H;
}

static int create_dumb_buf(int fd, atri_kms_buf_t *b, uint32_t w, uint32_t h) {
    struct drm_mode_create_dumb creq;
    struct drm_mode_map_dumb mreq;
    struct drm_mode_fb_cmd2 fb2;
    void *map;

    memset(b, 0, sizeof(*b));
    memset(&creq, 0, sizeof(creq));
    creq.width = w;
    creq.height = h;
    creq.bpp = 32;
    if (ioctl(fd, ATRI_DRM_MODE_CREATE_DUMB, &creq) < 0) return -errno;

    memset(&mreq, 0, sizeof(mreq));
    mreq.handle = creq.handle;
    if (ioctl(fd, ATRI_DRM_MODE_MAP_DUMB, &mreq) < 0) {
        int e = -errno;
        struct drm_mode_destroy_dumb dreq = { .handle = creq.handle };
        ioctl(fd, ATRI_DRM_MODE_DESTROY_DUMB, &dreq);
        return e;
    }

    map = mmap(NULL, (size_t)creq.size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, (off_t)mreq.offset);
    if (map == MAP_FAILED) {
        int e = -errno;
        struct drm_mode_destroy_dumb dreq = { .handle = creq.handle };
        ioctl(fd, ATRI_DRM_MODE_DESTROY_DUMB, &dreq);
        return e;
    }
    memset(map, 0, (size_t)creq.size);

    memset(&fb2, 0, sizeof(fb2));
    fb2.width = w;
    fb2.height = h;
    fb2.pixel_format = ATRI_DRM_FORMAT_XRGB8888;
    fb2.handles[0] = creq.handle;
    fb2.pitches[0] = creq.pitch;
    if (ioctl(fd, ATRI_DRM_MODE_ADDFB2, &fb2) < 0) {
        int e = -errno;
        struct drm_mode_destroy_dumb dreq = { .handle = creq.handle };
        munmap(map, (size_t)creq.size);
        ioctl(fd, ATRI_DRM_MODE_DESTROY_DUMB, &dreq);
        return e;
    }

    b->handle = creq.handle;
    b->fb_id = fb2.fb_id;
    b->pitch = creq.pitch;
    b->size = creq.size;
    b->map = (uint8_t *)map;
    return 0;
}

static void destroy_dumb_buf(int fd, atri_kms_buf_t *b) {
    if (b->fb_id) {
        unsigned int fb = b->fb_id;
        ioctl(fd, ATRI_DRM_MODE_RMFB, &fb);
        b->fb_id = 0;
    }
    if (b->map && b->size) {
        munmap(b->map, (size_t)b->size);
        b->map = NULL;
    }
    if (b->handle) {
        struct drm_mode_destroy_dumb dreq;
        memset(&dreq, 0, sizeof(dreq));
        dreq.handle = b->handle;
        ioctl(fd, ATRI_DRM_MODE_DESTROY_DUMB, &dreq);
        b->handle = 0;
    }
    b->pitch = 0;
    b->size = 0;
}

int atri_kms_open(atri_kms_t *k) {
    int i, rc;
    if (k->fd >= 0) return 0;

    k->fd = open("/dev/dri/card0", O_RDWR | O_CLOEXEC);
    if (k->fd < 0) {
        k->last_err = errno;
        return -errno;
    }

    for (i = 0; i < 2; i++) {
        rc = create_dumb_buf(k->fd, &k->buf[i], (uint32_t)k->dst_w, (uint32_t)k->dst_h);
        if (rc < 0) {
            k->last_err = -rc;
            atri_kms_close(k);
            return rc;
        }
    }
    k->front = 0;
    k->active = 0;
    k->last_err = 0;
    return 0;
}

int atri_kms_hide(atri_kms_t *k) {
    if (k->fd < 0) return 0;
    if (k->active || k->plane_id) {
        struct drm_mode_set_plane sp;
        memset(&sp, 0, sizeof(sp));
        sp.plane_id = k->plane_id;
        sp.crtc_id = 0;
        sp.fb_id = 0;
        if (ioctl(k->fd, ATRI_DRM_MODE_SETPLANE, &sp) < 0) {
            k->last_err = errno;
            k->active = 0;
            return -errno;
        }
    }
    k->active = 0;
    return 0;
}

void atri_kms_close(atri_kms_t *k) {
    if (k->fd >= 0) {
        atri_kms_hide(k);
        destroy_dumb_buf(k->fd, &k->buf[0]);
        destroy_dumb_buf(k->fd, &k->buf[1]);
        close(k->fd);
        k->fd = -1;
    }
    k->active = 0;
    k->front = 0;
}

/*
 * Rotate 270 deg (CCW 90):
 *   logical (lx, ly) in [0..472) x [0..266)
 *   panel   (fx, fy) in [0..266) x [0..472)
 *   fx = ly, fy = 471 - lx
 * Output format: XR24 little-endian = (0xFF << 24) | (R << 16) | (G << 8) | B
 */
static void blit_rot270_xr24(atri_kms_buf_t *dst, const uint8_t *rgba, int ox, int oy) {
    int fy;
    uint32_t pitch = dst->pitch;
    uint8_t *base = dst->map;

    if (ox == 0 && oy == 0) {
        for (fy = 0; fy < ATRI_PANEL_BUF_H; fy++) {
            int lx = ATRI_CANVAS_W - 1 - fy;
            uint32_t *drow = (uint32_t *)(base + (size_t)fy * pitch);
            int fx;
            for (fx = 0; fx < ATRI_PANEL_BUF_W; fx++) {
                const uint8_t *p = rgba + ((size_t)fx * ATRI_CANVAS_W + (size_t)lx) * 4u;
                drow[fx] = 0xFF000000U | ((uint32_t)p[0] << 16) | ((uint32_t)p[1] << 8) | p[2];
            }
        }
    } else {
        for (fy = 0; fy < ATRI_PANEL_BUF_H; fy++) {
            int lx = ATRI_CANVAS_W - 1 - fy - ox;
            uint32_t *drow = (uint32_t *)(base + (size_t)fy * pitch);
            int fx;
            if (lx < 0 || lx >= ATRI_CANVAS_W) {
                memset(drow, 0, (size_t)ATRI_PANEL_BUF_W * 4u);
                continue;
            }
            for (fx = 0; fx < ATRI_PANEL_BUF_W; fx++) {
                int ly = fx - oy;
                if (ly < 0 || ly >= ATRI_CANVAS_H) {
                    drow[fx] = 0xFF000000U;
                } else {
                    const uint8_t *p = rgba + ((size_t)ly * ATRI_CANVAS_W + (size_t)lx) * 4u;
                    drow[fx] = 0xFF000000U | ((uint32_t)p[0] << 16) | ((uint32_t)p[1] << 8) | p[2];
                }
            }
        }
    }
}

static int try_setplane(atri_kms_t *k, uint32_t plane_id, uint32_t fb_id) {
    struct drm_mode_set_plane sp;
    memset(&sp, 0, sizeof(sp));
    sp.plane_id = plane_id;
    sp.crtc_id = k->crtc_id;
    sp.fb_id = fb_id;
    sp.crtc_x = k->dst_x;
    sp.crtc_y = k->dst_y;
    sp.crtc_w = (uint32_t)k->dst_w;
    sp.crtc_h = (uint32_t)k->dst_h;
    sp.src_x = 0;
    sp.src_y = 0;
    sp.src_w = (uint32_t)k->dst_w << 16;
    sp.src_h = (uint32_t)k->dst_h << 16;
    return ioctl(k->fd, ATRI_DRM_MODE_SETPLANE, &sp);
}

int atri_kms_present(atri_kms_t *k, const uint8_t *rgba, int ox, int oy) {
    int back;
    static const uint32_t fallback_planes[] = {76, 90, 104};

    if (!rgba) return -EINVAL;
    if (k->fd < 0) {
        int rc = atri_kms_open(k);
        if (rc < 0) return rc;
    }

    back = k->active ? (k->front ^ 1) : 0;
    blit_rot270_xr24(&k->buf[back], rgba, ox, oy);

    if (try_setplane(k, k->plane_id, k->buf[back].fb_id) < 0) {
        int e = errno;
        size_t i;
        int ok = 0;
        if (!k->active) {
            for (i = 0; i < sizeof(fallback_planes) / sizeof(fallback_planes[0]); i++) {
                if (fallback_planes[i] == k->plane_id) continue;
                if (try_setplane(k, fallback_planes[i], k->buf[back].fb_id) == 0) {
                    k->plane_id = fallback_planes[i];
                    ok = 1;
                    break;
                }
            }
        }
        if (!ok) {
            k->last_err = e;
            return -e;
        }
    }

    k->front = back;
    k->active = 1;
    k->last_err = 0;
    k->frames_presented++;
    return 0;
}
