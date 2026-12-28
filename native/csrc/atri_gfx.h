#ifndef ATRI_GFX_H
#define ATRI_GFX_H

#include <stddef.h>
#include <stdint.h>
#include "atri_kms.h"

#define ATRI_MAX_FG              12
#define ATRI_MAX_EFFECTS         8
#define ATRI_PATH_MAX            256
#define ATRI_CACHE_SLOTS         24
#define ATRI_CACHE_MAX_BYTES     (40u * 1024u * 1024u)
#define ATRI_META_MAX            1024
#define ATRI_BG_META_MAX         1024
#define ATRI_MAX_ANIMS_PER_LAYER 10

#define ATRI_PC_W_DEFAULT 1280
#define ATRI_PC_H_DEFAULT 720

/* Transform property indices for atri_anim_t */
enum {
    ATRI_ANIM_PROP_X       = 0,
    ATRI_ANIM_PROP_Y       = 1,
    ATRI_ANIM_PROP_ZOOM_X  = 2,
    ATRI_ANIM_PROP_ZOOM_Y  = 3,
    ATRI_ANIM_PROP_OPACITY = 4,
    ATRI_ANIM_PROP_ROTATE  = 5
};

/* Animation waveform types for atri_anim_t */
enum {
    ATRI_ANIM_TYPE_MOVE   = 0,
    ATRI_ANIM_TYPE_SIN    = 1,
    ATRI_ANIM_TYPE_COS    = 2,
    ATRI_ANIM_TYPE_RANDOM = 3
};

/* Acceleration curve modes for atri_anim_t */
enum {
    ATRI_ACCEL_CONST  = 0, /* linear: t */
    ATRI_ACCEL_DEC    = 1, /* acdec: 1 - (1 - t)^2 */
    ATRI_ACCEL_ACC    = 2, /* acacc: t^2 */
    ATRI_ACCEL_ACCDEC = 3  /* acaccdec: t^2 * (3 - 2*t) */
};

/* Bitmask flags for set_*_transform */
enum {
    ATRI_XFORM_X       = (1 << 0),
    ATRI_XFORM_Y       = (1 << 1),
    ATRI_XFORM_ZOOM_X  = (1 << 2),
    ATRI_XFORM_ZOOM_Y  = (1 << 3),
    ATRI_XFORM_OPACITY = (1 << 4),
    ATRI_XFORM_ROTATE  = (1 << 5),
    ATRI_XFORM_ALL     = 0x3F
};

typedef struct {
    char key[ATRI_PATH_MAX];
    int w;
    int h;
    size_t bytes;   /* (size_t)w * h * 4 */
    uint8_t *rgba;  /* width * height * 4 */
    uint64_t last_use;
} atri_img_entry_t;

typedef struct {
    char key[128];
    float anchor_x;
    float anchor_y;
} atri_fg_meta_t;

typedef struct {
    char key[128];
    int orig_w;
    int orig_h;
    int w;
    int h;
} atri_bg_meta_t;

typedef struct {
    float x;       /* PC pixels offset from center, 0 = centered */
    float y;       /* PC pixels offset from center, 0 = centered */
    float zoom_x;  /* percentage, 100 = 1.0x */
    float zoom_y;  /* percentage, 100 = 1.0x */
    float rotate;  /* degrees, clockwise */
} atri_transform_t;

typedef struct {
    float dx;
    float dy;
    float dzoom_x;
    float dzoom_y;
    float dopacity;
    float drotate;
} atri_osc_offset_t;

typedef struct {
    int active;
    int prop;        /* ATRI_ANIM_PROP_* */
    int type;        /* ATRI_ANIM_TYPE_* */
    int has_start;   /* 1 = use start_val, 0 = latch current value on start */
    int started;     /* internal: 1 after start_val is latched */
    float start_val;
    float end_val;
    float amp;       /* for sin / cos / random */
    int cycle_ms;    /* period in ms (or sample step for random) */
    int64_t start_ms;
    int delay_ms;
    int dur_ms;
    int accel_mode;  /* ATRI_ACCEL_* */
} atri_anim_t;

typedef struct {
    int blur;          /* 0 = off, 1..12 = box blur radius */
    int grayscale;     /* 0 = off, 1 = luminance grayscale */
    float gamma_r;     /* <=0 or 1.0 = identity; >0 = out = pow(in/255, 1/g)*255 */
    float gamma_g;
    float gamma_b;
    int overcolor_a;   /* 0 = off, 1..255 = silhouette/tint alpha */
    int overcolor_r;
    int overcolor_g;
    int overcolor_b;
} atri_filter_t;

typedef struct {
    int active;
    char slot[32];
    char file[ATRI_PATH_MAX];
    char link[32];
    char clip_file[ATRI_PATH_MAX];
    int clip_mode;
    float x;
    float y;
    float zoom;    /* percentage, 100 = 1.0x */
    float opacity; /* [0.0, 1.0] */
    float rotate;  /* degrees */
    int z;
    uint64_t order;
    atri_filter_t filter;
    atri_osc_offset_t osc;
    atri_anim_t anims[ATRI_MAX_ANIMS_PER_LAYER];
} atri_fg_slot_t;

typedef struct {
    int active;
    char layer[32];
    char file[ATRI_PATH_MAX];
    char link[32];
    char clip_file[ATRI_PATH_MAX];
    int clip_mode;
    int order;
    float opacity; /* [0.0, 1.0] */
    atri_transform_t xform;
    atri_osc_offset_t osc;
    atri_filter_t filter;
    atri_anim_t anims[ATRI_MAX_ANIMS_PER_LAYER];
} atri_effect_slot_t;

typedef struct {
    char base_dir[ATRI_PATH_MAX];
    int has_bg;
    char bg_file[ATRI_PATH_MAX];
    float bg_opacity; /* [0.0, 1.0] */
    atri_transform_t bg_xform;
    atri_osc_offset_t bg_osc;
    atri_filter_t bg_filter;
    atri_anim_t bg_anims[ATRI_MAX_ANIMS_PER_LAYER];

    atri_fg_slot_t fg[ATRI_MAX_FG];
    uint64_t fg_seq;
    atri_effect_slot_t effects[ATRI_MAX_EFFECTS];

    uint8_t fb[ATRI_CANVAS_W * ATRI_CANVAS_H * 4];
    uint8_t prev_fb[ATRI_CANVAS_W * ATRI_CANVAS_H * 4];
    uint8_t blend_fb[ATRI_CANVAS_W * ATRI_CANVAS_H * 4];

    atri_img_entry_t cache[ATRI_CACHE_SLOTS];
    size_t cache_bytes;
    uint64_t cache_tick;

    atri_fg_meta_t fg_meta[ATRI_META_MAX];
    int fg_meta_count;

    int bg_meta_pc_w;
    int bg_meta_pc_h;
    atri_bg_meta_t bg_meta[ATRI_BG_META_MAX];
    int bg_meta_count;

    int last_err;
    char last_err_msg[128];
    int dirty;
} atri_gfx_t;

void atri_gfx_init(atri_gfx_t *g);
void atri_gfx_destroy(atri_gfx_t *g);
void atri_gfx_set_base_dir(atri_gfx_t *g, const char *base_dir);
void atri_gfx_load_fg_meta(atri_gfx_t *g);
void atri_gfx_load_bg_meta(atri_gfx_t *g);

int atri_gfx_set_bg(atri_gfx_t *g, const char *rel_path);
int atri_gfx_set_bg_ex(atri_gfx_t *g, const char *rel_path, float opacity);
void atri_gfx_set_bg_transform(atri_gfx_t *g, float x, float y, float zoom_x, float zoom_y,
                               float opacity, unsigned int mask);
void atri_gfx_set_bg_rotate(atri_gfx_t *g, float rotate_deg);
void atri_gfx_set_bg_filter(atri_gfx_t *g, int blur, int grayscale,
                            float gamma_r, float gamma_g, float gamma_b);
void atri_gfx_set_bg_filter_ex(atri_gfx_t *g, int blur, int grayscale,
                               float gamma_r, float gamma_g, float gamma_b,
                               int oc_a, int oc_r, int oc_g, int oc_b);
void atri_gfx_clear_bg(atri_gfx_t *g);

int atri_gfx_set_effect(atri_gfx_t *g, const char *layer_name, int layer_idx, const char *rel_path);
int atri_gfx_set_effect_ex(atri_gfx_t *g, const char *layer_name, int layer_idx, const char *rel_path, float opacity);
int atri_gfx_set_effect_transform(atri_gfx_t *g, const char *layer_name, float x, float y,
                                  float zoom_x, float zoom_y, float opacity, unsigned int mask);
int atri_gfx_set_effect_rotate(atri_gfx_t *g, const char *layer_name, float rotate_deg);
int atri_gfx_set_effect_filter(atri_gfx_t *g, const char *layer_name, int blur, int grayscale,
                               float gamma_r, float gamma_g, float gamma_b);
int atri_gfx_set_effect_filter_ex(atri_gfx_t *g, const char *layer_name, int blur, int grayscale,
                                  float gamma_r, float gamma_g, float gamma_b,
                                  int oc_a, int oc_r, int oc_g, int oc_b);
int atri_gfx_set_effect_clip(atri_gfx_t *g, const char *layer_name,
                             const char *link, const char *clip_file, int clip_mode);
void atri_gfx_clear_effects(atri_gfx_t *g);

int atri_gfx_set_fg(atri_gfx_t *g, const char *slot_name, int slot_idx, const char *rel_path,
                    int x, int y, int zoom, int z);
int atri_gfx_set_fg_ex(atri_gfx_t *g, const char *slot_name, int slot_idx, const char *rel_path,
                       float x, float y, float zoom, int z, float opacity, float rotate_deg);
int atri_gfx_set_fg_transform(atri_gfx_t *g, const char *slot_name, int slot_idx,
                              float x, float y, float zoom, float opacity, float rotate_deg,
                              unsigned int mask);
int atri_gfx_set_fg_filter(atri_gfx_t *g, const char *slot_name, int slot_idx,
                           int blur, int grayscale, float gamma_r, float gamma_g, float gamma_b,
                           int oc_a, int oc_r, int oc_g, int oc_b);
int atri_gfx_set_fg_clip(atri_gfx_t *g, const char *slot_name, int slot_idx,
                         const char *link, const char *clip_file, int clip_mode);
void atri_gfx_clear_fg(atri_gfx_t *g, const char *slot_name, int slot_idx);
void atri_gfx_clear_all_fg(atri_gfx_t *g);

/* Animation helpers (MoveAction / SinAction / CosAction / RandomAction on bg, effect, or fg) */
int atri_gfx_add_anim(atri_gfx_t *g, const char *layer_name, int prop,
                      int has_start, float start_val, float end_val,
                      int64_t now_ms, int dur_ms, int delay_ms, int accel_mode);
int atri_gfx_add_anim_ex(atri_gfx_t *g, const char *layer_name, int prop, int type,
                         int has_start, float start_val, float end_val,
                         float amp, int cycle_ms,
                         int64_t now_ms, int dur_ms, int delay_ms, int accel_mode);
void atri_gfx_clear_anims(atri_gfx_t *g, const char *layer_name);
int atri_gfx_has_active_anims(const atri_gfx_t *g);
/* Returns 1 if any layer property changed (needs re-compose) */
int atri_gfx_step_anims(atri_gfx_t *g, int64_t now_ms);

/* Compose bg -> fg (sorted by z) -> effects into g->fb */
void atri_gfx_compose(atri_gfx_t *g);

/* Linear alpha blend from prev_fb to fb into blend_fb (alpha in [0, 255]) */
void atri_gfx_blend_fade(atri_gfx_t *g, int alpha);

int atri_gfx_fg_count(const atri_gfx_t *g);
int atri_gfx_effect_count(const atri_gfx_t *g);
int atri_gfx_cache_count(const atri_gfx_t *g);

#endif /* ATRI_GFX_H */
