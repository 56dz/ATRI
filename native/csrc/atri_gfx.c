#include "atri_gfx.h"

#include <ctype.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define STB_IMAGE_IMPLEMENTATION
#define STBI_NO_HDR
#define STBI_NO_PSD
#define STBI_NO_TGA
#define STBI_NO_GIF
#define STBI_NO_PIC
#define STBI_NO_PNM
#define STBI_NO_BMP
#include "third_party/stb_image.h"

/* Single place to flip coordinate sign if KiriKiri uses inverted pan direction */
#ifndef ATRI_TRANSFORM_SIGN_X
#define ATRI_TRANSFORM_SIGN_X 1.0f
#endif
#ifndef ATRI_TRANSFORM_SIGN_Y
#define ATRI_TRANSFORM_SIGN_Y -1.0f
#endif

static void set_err(atri_gfx_t *g, int code, const char *msg) {
    g->last_err = code;
    snprintf(g->last_err_msg, sizeof(g->last_err_msg), "%s", msg ? msg : "");
}

static void reset_transform(atri_transform_t *xf) {
    xf->x = 0.0f;
    xf->y = 0.0f;
    xf->zoom_x = 100.0f;
    xf->zoom_y = 100.0f;
    xf->rotate = 0.0f;
}

static void reset_osc(atri_osc_offset_t *osc) {
    osc->dx = 0.0f;
    osc->dy = 0.0f;
    osc->dzoom_x = 0.0f;
    osc->dzoom_y = 0.0f;
    osc->dopacity = 0.0f;
    osc->drotate = 0.0f;
}

static void reset_filter(atri_filter_t *flt) {
    flt->blur = 0;
    flt->grayscale = 0;
    flt->gamma_r = 1.0f;
    flt->gamma_g = 1.0f;
    flt->gamma_b = 1.0f;
    flt->overcolor_a = 0;
    flt->overcolor_r = 0;
    flt->overcolor_g = 0;
    flt->overcolor_b = 0;
}

static void set_filter_values_ex(atri_filter_t *flt, int blur, int grayscale,
                                 float gr, float gg, float gb,
                                 int oc_a, int oc_r, int oc_g, int oc_b) {
    if (blur < 0) blur = 0;
    if (blur > 24) blur = 24;
    if (oc_a < 0) oc_a = 0;
    if (oc_a > 255) oc_a = 255;
    if (oc_r < 0) oc_r = 0;
    if (oc_r > 255) oc_r = 255;
    if (oc_g < 0) oc_g = 0;
    if (oc_g > 255) oc_g = 255;
    if (oc_b < 0) oc_b = 0;
    if (oc_b > 255) oc_b = 255;
    flt->blur = blur;
    flt->grayscale = grayscale ? 1 : 0;
    flt->gamma_r = (gr > 0.01f && gr < 10.0f) ? gr : 1.0f;
    flt->gamma_g = (gg > 0.01f && gg < 10.0f) ? gg : 1.0f;
    flt->gamma_b = (gb > 0.01f && gb < 10.0f) ? gb : 1.0f;
    flt->overcolor_a = oc_a;
    flt->overcolor_r = oc_r;
    flt->overcolor_g = oc_g;
    flt->overcolor_b = oc_b;
}

static void set_filter_values(atri_filter_t *flt, int blur, int grayscale,
                              float gr, float gg, float gb) {
    set_filter_values_ex(flt, blur, grayscale, gr, gg, gb, 0, 0, 0, 0);
}

static int is_identity_filter(const atri_filter_t *flt) {
    if (!flt) return 1;
    return (flt->blur <= 0 &&
            !flt->grayscale &&
            flt->overcolor_a <= 0 &&
            (flt->gamma_r <= 0.01f || (flt->gamma_r > 0.99f && flt->gamma_r < 1.01f)) &&
            (flt->gamma_g <= 0.01f || (flt->gamma_g > 0.99f && flt->gamma_g < 1.01f)) &&
            (flt->gamma_b <= 0.01f || (flt->gamma_b > 0.99f && flt->gamma_b < 1.01f)));
}

static void clear_anim_array(atri_anim_t *anims) {
    memset(anims, 0, sizeof(atri_anim_t) * ATRI_MAX_ANIMS_PER_LAYER);
}

static void clear_anim_prop(atri_anim_t *anims, int prop) {
    int i;
    for (i = 0; i < ATRI_MAX_ANIMS_PER_LAYER; i++) {
        if (anims[i].active && anims[i].prop == prop) {
            anims[i].active = 0;
        }
    }
}

static int is_default_xform(const atri_transform_t *xf) {
    return (xf->x > -0.001f && xf->x < 0.001f &&
            xf->y > -0.001f && xf->y < 0.001f &&
            xf->zoom_x > 99.999f && xf->zoom_x < 100.001f &&
            xf->zoom_y > 99.999f && xf->zoom_y < 100.001f &&
            xf->rotate > -0.05f && xf->rotate < 0.05f);
}

static float clamp_opacity(float op) {
    if (op < 0.0f) return 0.0f;
    if (op > 1.0f) return 1.0f;
    return op;
}

static int ceil_i(float v) {
    int i = (int)v;
    return (v > (float)i) ? (i + 1) : i;
}

static char *read_small_file(const char *path, size_t max_bytes) {
    FILE *fp;
    long sz;
    char *buf;
    fp = fopen(path, "rb");
    if (!fp) return NULL;
    if (fseek(fp, 0, SEEK_END) != 0) { fclose(fp); return NULL; }
    sz = ftell(fp);
    if (sz <= 0 || (size_t)sz > max_bytes) { fclose(fp); return NULL; }
    fseek(fp, 0, SEEK_SET);
    buf = (char *)malloc((size_t)sz + 1);
    if (!buf) { fclose(fp); return NULL; }
    if (fread(buf, 1, (size_t)sz, fp) != (size_t)sz) {
        free(buf);
        fclose(fp);
        return NULL;
    }
    buf[sz] = '\0';
    fclose(fp);
    return buf;
}

static const char *find_json_key_value(const char *start, const char *end, const char *key) {
    char pat[64];
    size_t plen;
    const char *p = start;
    plen = (size_t)snprintf(pat, sizeof(pat), "\"%s\"", key);
    if (plen == 0 || plen >= sizeof(pat)) return NULL;
    while (p < end) {
        const char *hit = strstr(p, pat);
        if (!hit || hit >= end) return NULL;
        const char *c = hit + plen;
        while (c < end && (*c == ' ' || *c == '\t' || *c == '\r' || *c == '\n')) c++;
        if (c < end && *c == ':') {
            return c + 1;
        }
        p = hit + 1;
    }
    return NULL;
}

void atri_gfx_init(atri_gfx_t *g) {
    int i;
    memset(g, 0, sizeof(*g));
    g->bg_opacity = 1.0f;
    reset_transform(&g->bg_xform);
    reset_filter(&g->bg_filter);
    g->bg_meta_pc_w = ATRI_PC_W_DEFAULT;
    g->bg_meta_pc_h = ATRI_PC_H_DEFAULT;
    for (i = 0; i < ATRI_MAX_EFFECTS; i++) {
        g->effects[i].opacity = 1.0f;
        reset_transform(&g->effects[i].xform);
        reset_filter(&g->effects[i].filter);
    }
    /* Default black opaque frame */
    {
        size_t k, n = (size_t)ATRI_CANVAS_W * ATRI_CANVAS_H;
        for (k = 0; k < n; k++) {
            g->fb[k * 4 + 3] = 255;
            g->prev_fb[k * 4 + 3] = 255;
        }
    }
}

void atri_gfx_destroy(atri_gfx_t *g) {
    int i;
    for (i = 0; i < ATRI_CACHE_SLOTS; i++) {
        if (g->cache[i].rgba) {
            stbi_image_free(g->cache[i].rgba);
            g->cache[i].rgba = NULL;
        }
        g->cache[i].key[0] = '\0';
        g->cache[i].w = 0;
        g->cache[i].h = 0;
        g->cache[i].bytes = 0;
        g->cache[i].last_use = 0;
    }
    g->cache_bytes = 0;
}

static int resolve_path(const atri_gfx_t *g, const char *rel, char *out, size_t cap) {
    size_t blen;
    if (!rel || !rel[0]) return -1;
    if (strstr(rel, "..") != NULL) return -1;
    if (rel[0] == '/') {
        if (strncmp(rel, "/userdisk/atri/", 15) != 0 &&
            strncmp(rel, "/tmp/", 5) != 0) {
            return -1;
        }
        snprintf(out, cap, "%s", rel);
        return 0;
    }
    if (!g->base_dir[0]) return -1;
    blen = strlen(g->base_dir);
    if (g->base_dir[blen - 1] == '/') {
        snprintf(out, cap, "%s%s", g->base_dir, rel);
    } else {
        snprintf(out, cap, "%s/%s", g->base_dir, rel);
    }
    return 0;
}

void atri_gfx_set_base_dir(atri_gfx_t *g, const char *base_dir) {
    if (!base_dir || !base_dir[0]) return;
    if (strcmp(g->base_dir, base_dir) != 0) {
        snprintf(g->base_dir, sizeof(g->base_dir), "%s", base_dir);
        /* Clear cache when switching sharedDir */
        atri_gfx_destroy(g);
        g->fg_meta_count = 0;
        g->bg_meta_count = 0;
        atri_gfx_load_fg_meta(g);
        atri_gfx_load_bg_meta(g);
    } else {
        if (g->fg_meta_count == 0) atri_gfx_load_fg_meta(g);
        if (g->bg_meta_count == 0) atri_gfx_load_bg_meta(g);
    }
}

/* Minimal parser for fg_meta.json: extract sprites["fg/xxx.png"].anchorX/anchorY */
void atri_gfx_load_fg_meta(atri_gfx_t *g) {
    char path[ATRI_PATH_MAX + 32];
    char *buf;
    const char *p;

    g->fg_meta_count = 0;
    if (resolve_path(g, "fg_meta.json", path, sizeof(path)) != 0) return;
    buf = read_small_file(path, 2 * 1024 * 1024);
    if (!buf) return;

    p = strstr(buf, "\"sprites\"");
    if (!p) { free(buf); return; }
    p = strchr(p, '{');
    if (!p) { free(buf); return; }
    p++;

    while (*p && g->fg_meta_count < ATRI_META_MAX) {
        const char *q1, *q2, *obj_start, *obj_end;
        const char *vp;
        char key[128];
        size_t klen;
        int depth;
        float ax = 0.5f, ay = 1.0f;

        while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n' || *p == ',')) p++;
        if (*p == '}') break;
        if (*p != '"') { p++; continue; }
        q1 = p + 1;
        q2 = strchr(q1, '"');
        if (!q2) break;
        klen = (size_t)(q2 - q1);
        if (klen >= sizeof(key)) klen = sizeof(key) - 1;
        memcpy(key, q1, klen);
        key[klen] = '\0';
        p = q2 + 1;
        obj_start = strchr(p, '{');
        if (!obj_start) break;
        depth = 1;
        obj_end = obj_start + 1;
        while (*obj_end && depth > 0) {
            if (*obj_end == '{') depth++;
            else if (*obj_end == '}') depth--;
            obj_end++;
        }
        vp = find_json_key_value(obj_start, obj_end, "anchorX");
        if (vp) ax = (float)strtod(vp, NULL);
        vp = find_json_key_value(obj_start, obj_end, "anchorY");
        if (vp) ay = (float)strtod(vp, NULL);

        if (strncmp(key, "fg/", 3) == 0) {
            atri_fg_meta_t *m = &g->fg_meta[g->fg_meta_count++];
            snprintf(m->key, sizeof(m->key), "%s", key);
            m->anchor_x = ax;
            m->anchor_y = ay;
        }
        p = obj_end;
    }
    free(buf);
}

/* Minimal parser for bg_meta.json: extract pcW/pcH and images[key].{origW,origH,w,h} */
void atri_gfx_load_bg_meta(atri_gfx_t *g) {
    char path[ATRI_PATH_MAX + 32];
    char *buf;
    const char *images_pos, *header_end, *p, *vp;

    g->bg_meta_count = 0;
    g->bg_meta_pc_w = ATRI_PC_W_DEFAULT;
    g->bg_meta_pc_h = ATRI_PC_H_DEFAULT;

    if (resolve_path(g, "bg_meta.json", path, sizeof(path)) != 0) return;
    buf = read_small_file(path, 2 * 1024 * 1024);
    if (!buf) return;

    images_pos = strstr(buf, "\"images\"");
    header_end = images_pos ? images_pos : (buf + strlen(buf));

    vp = find_json_key_value(buf, header_end, "pcW");
    if (vp) {
        int v = (int)strtol(vp, NULL, 10);
        if (v > 0) g->bg_meta_pc_w = v;
    }
    vp = find_json_key_value(buf, header_end, "pcH");
    if (vp) {
        int v = (int)strtol(vp, NULL, 10);
        if (v > 0) g->bg_meta_pc_h = v;
    }

    if (!images_pos) { free(buf); return; }
    p = strchr(images_pos, '{');
    if (!p) { free(buf); return; }
    p++;

    while (*p && g->bg_meta_count < ATRI_BG_META_MAX) {
        const char *q1, *q2, *obj_start, *obj_end;
        char key[128];
        size_t klen;
        int depth;
        int orig_w = 0, orig_h = 0, w = 0, h = 0;

        while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n' || *p == ',')) p++;
        if (*p == '}') break;
        if (*p != '"') { p++; continue; }
        q1 = p + 1;
        q2 = strchr(q1, '"');
        if (!q2) break;
        klen = (size_t)(q2 - q1);
        if (klen >= sizeof(key)) klen = sizeof(key) - 1;
        memcpy(key, q1, klen);
        key[klen] = '\0';
        p = q2 + 1;
        obj_start = strchr(p, '{');
        if (!obj_start) break;
        depth = 1;
        obj_end = obj_start + 1;
        while (*obj_end && depth > 0) {
            if (*obj_end == '{') depth++;
            else if (*obj_end == '}') depth--;
            obj_end++;
        }

        vp = find_json_key_value(obj_start, obj_end, "origW");
        if (vp) orig_w = (int)strtol(vp, NULL, 10);
        vp = find_json_key_value(obj_start, obj_end, "origH");
        if (vp) orig_h = (int)strtol(vp, NULL, 10);
        vp = find_json_key_value(obj_start, obj_end, "w");
        if (vp) w = (int)strtol(vp, NULL, 10);
        vp = find_json_key_value(obj_start, obj_end, "h");
        if (vp) h = (int)strtol(vp, NULL, 10);

        if (key[0] && orig_w > 0 && orig_h > 0) {
            atri_bg_meta_t *m = &g->bg_meta[g->bg_meta_count++];
            snprintf(m->key, sizeof(m->key), "%s", key);
            m->orig_w = orig_w;
            m->orig_h = orig_h;
            m->w = w > 0 ? w : orig_w;
            m->h = h > 0 ? h : orig_h;
        }
        p = obj_end;
    }
    free(buf);
}

static const atri_bg_meta_t *find_bg_meta(const atri_gfx_t *g, const char *rel_path) {
    int i;
    size_t rlen;
    if (!rel_path || !rel_path[0]) return NULL;
    for (i = 0; i < g->bg_meta_count; i++) {
        if (strcmp(g->bg_meta[i].key, rel_path) == 0) {
            return &g->bg_meta[i];
        }
    }
    /* Match suffix if caller passed an absolute path (e.g. /userdisk/atri/shared/bg/foo.jpg) */
    if (rel_path[0] == '/') {
        rlen = strlen(rel_path);
        for (i = 0; i < g->bg_meta_count; i++) {
            size_t klen = strlen(g->bg_meta[i].key);
            if (rlen > klen && rel_path[rlen - klen - 1] == '/' &&
                strcmp(rel_path + rlen - klen, g->bg_meta[i].key) == 0) {
                return &g->bg_meta[i];
            }
        }
    }
    return NULL;
}

static void get_fg_anchor(const atri_gfx_t *g, const char *rel_path, float *ax, float *ay) {
    int i;
    *ax = 0.5f;
    *ay = 1.0f;
    if (!rel_path || !rel_path[0]) return;
    for (i = 0; i < g->fg_meta_count; i++) {
        if (strcmp(g->fg_meta[i].key, rel_path) == 0) {
            *ax = g->fg_meta[i].anchor_x;
            *ay = g->fg_meta[i].anchor_y;
            return;
        }
    }
    /* Match basename if caller passed absolute path */
    {
        const char *slash = strrchr(rel_path, '/');
        if (slash) {
            char probe[128];
            snprintf(probe, sizeof(probe), "fg/%s", slash + 1);
            for (i = 0; i < g->fg_meta_count; i++) {
                if (strcmp(g->fg_meta[i].key, probe) == 0) {
                    *ax = g->fg_meta[i].anchor_x;
                    *ay = g->fg_meta[i].anchor_y;
                    return;
                }
            }
        }
    }
}

/* ---------------- Byte-budgeted LRU image cache ---------------- */
static int key_matches_base(const char *cache_key, const char *base_key) {
    size_t blen;
    if (!base_key || !base_key[0]) return 0;
    if (strcmp(cache_key, base_key) == 0) return 1;
    blen = strlen(base_key);
    return (strncmp(cache_key, base_key, blen) == 0 && cache_key[blen] == '#');
}

static int is_cache_entry_pinned(const atri_gfx_t *g, const char *key) {
    int i;
    if (g->has_bg && g->bg_file[0] && key_matches_base(key, g->bg_file)) return 1;
    for (i = 0; i < ATRI_MAX_FG; i++) {
        if (g->fg[i].active && g->fg[i].file[0] && key_matches_base(key, g->fg[i].file)) return 1;
    }
    for (i = 0; i < ATRI_MAX_EFFECTS; i++) {
        if (g->effects[i].active && g->effects[i].file[0] && key_matches_base(key, g->effects[i].file)) return 1;
        if (g->effects[i].active && g->effects[i].clip_file[0] && key_matches_base(key, g->effects[i].clip_file)) return 1;
    }
    for (i = 0; i < ATRI_MAX_FG; i++) {
        if (g->fg[i].active && g->fg[i].clip_file[0] && key_matches_base(key, g->fg[i].clip_file)) return 1;
    }
    return 0;
}

static int evict_one_lru(atri_gfx_t *g, int avoid_pinned) {
    int i, evict = -1;
    uint64_t oldest = UINT64_MAX;
    for (i = 0; i < ATRI_CACHE_SLOTS; i++) {
        if (!g->cache[i].rgba) continue;
        if (avoid_pinned && is_cache_entry_pinned(g, g->cache[i].key)) continue;
        if (g->cache[i].last_use < oldest) {
            oldest = g->cache[i].last_use;
            evict = i;
        }
    }
    if (evict < 0) return 0;
    stbi_image_free(g->cache[evict].rgba);
    g->cache[evict].rgba = NULL;
    if (g->cache_bytes >= g->cache[evict].bytes) {
        g->cache_bytes -= g->cache[evict].bytes;
    } else {
        g->cache_bytes = 0;
    }
    g->cache[evict].bytes = 0;
    g->cache[evict].w = 0;
    g->cache[evict].h = 0;
    g->cache[evict].key[0] = '\0';
    g->cache[evict].last_use = 0;
    return 1;
}

static atri_img_entry_t *load_image_cached(atri_gfx_t *g, const char *rel_path) {
    int i, slot = -1;
    char full[ATRI_PATH_MAX * 2];
    int w = 0, h = 0, comp = 0;
    size_t new_bytes;
    uint8_t *rgba;

    if (!rel_path || !rel_path[0]) return NULL;
    g->cache_tick++;

    for (i = 0; i < ATRI_CACHE_SLOTS; i++) {
        if (g->cache[i].rgba && strcmp(g->cache[i].key, rel_path) == 0) {
            g->cache[i].last_use = g->cache_tick;
            return &g->cache[i];
        }
    }

    if (resolve_path(g, rel_path, full, sizeof(full)) != 0) {
        set_err(g, -2, "invalid image path");
        return NULL;
    }

    rgba = stbi_load(full, &w, &h, &comp, 4);
    if (!rgba || w <= 0 || h <= 0) {
        if (rgba) stbi_image_free(rgba);
        set_err(g, -3, stbi_failure_reason() ? stbi_failure_reason() : "image decode failed");
        return NULL;
    }

    new_bytes = (size_t)w * (size_t)h * 4u;

    /* Evict unpinned LRU entries until within byte budget */
    while (g->cache_bytes + new_bytes > ATRI_CACHE_MAX_BYTES) {
        if (!evict_one_lru(g, 1)) break;
    }

    /* Find a free slot */
    for (i = 0; i < ATRI_CACHE_SLOTS; i++) {
        if (!g->cache[i].rgba) {
            slot = i;
            break;
        }
    }
    if (slot < 0) {
        if (!evict_one_lru(g, 1)) {
            /* All slots pinned — evict oldest pinned as last resort */
            evict_one_lru(g, 0);
        }
        for (i = 0; i < ATRI_CACHE_SLOTS; i++) {
            if (!g->cache[i].rgba) {
                slot = i;
                break;
            }
        }
    }
    if (slot < 0) {
        stbi_image_free(rgba);
        set_err(g, -4, "cache full");
        return NULL;
    }

    snprintf(g->cache[slot].key, sizeof(g->cache[slot].key), "%s", rel_path);
    g->cache[slot].w = w;
    g->cache[slot].h = h;
    g->cache[slot].bytes = new_bytes;
    g->cache[slot].rgba = rgba;
    g->cache[slot].last_use = g->cache_tick;
    g->cache_bytes += new_bytes;
    return &g->cache[slot];
}

/* Fast O(W*H) 1-pass separable box blur with edge clamping (RGB + A). */
static void box_blur_pass_rgba(uint8_t *dst, const uint8_t *src, uint8_t *tmp,
                               int w, int h, int radius) {
    int x, y, c;
    int win = radius * 2 + 1;
    if (radius <= 0 || w <= 0 || h <= 0) {
        if (dst != src) memcpy(dst, src, (size_t)w * (size_t)h * 4u);
        return;
    }

    /* Horizontal pass: src -> tmp */
    for (y = 0; y < h; y++) {
        const uint8_t *srow = src + (size_t)y * (size_t)w * 4u;
        uint8_t *trow = tmp + (size_t)y * (size_t)w * 4u;
        uint32_t sum[4] = {0, 0, 0, 0};
        for (x = -radius; x <= radius; x++) {
            int cx = x < 0 ? 0 : (x >= w ? w - 1 : x);
            const uint8_t *p = srow + (size_t)cx * 4u;
            for (c = 0; c < 4; c++) sum[c] += p[c];
        }
        for (x = 0; x < w; x++) {
            uint8_t *op = trow + (size_t)x * 4u;
            int xl = x - radius;
            int xr = x + radius + 1;
            const uint8_t *pl, *pr;
            for (c = 0; c < 4; c++) op[c] = (uint8_t)((sum[c] + (uint32_t)(win >> 1)) / (uint32_t)win);
            if (xl < 0) xl = 0;
            if (xr >= w) xr = w - 1;
            pl = srow + (size_t)xl * 4u;
            pr = srow + (size_t)xr * 4u;
            for (c = 0; c < 4; c++) sum[c] = sum[c] + pr[c] - pl[c];
        }
    }

    /* Vertical pass: tmp -> dst */
    for (x = 0; x < w; x++) {
        uint32_t sum[4] = {0, 0, 0, 0};
        for (y = -radius; y <= radius; y++) {
            int cy = y < 0 ? 0 : (y >= h ? h - 1 : y);
            const uint8_t *p = tmp + ((size_t)cy * (size_t)w + (size_t)x) * 4u;
            for (c = 0; c < 4; c++) sum[c] += p[c];
        }
        for (y = 0; y < h; y++) {
            uint8_t *op = dst + ((size_t)y * (size_t)w + (size_t)x) * 4u;
            int yt = y - radius;
            int yb = y + radius + 1;
            const uint8_t *pt, *pb;
            for (c = 0; c < 4; c++) op[c] = (uint8_t)((sum[c] + (uint32_t)(win >> 1)) / (uint32_t)win);
            if (yt < 0) yt = 0;
            if (yb >= h) yb = h - 1;
            pt = tmp + ((size_t)yt * (size_t)w + (size_t)x) * 4u;
            pb = tmp + ((size_t)yb * (size_t)w + (size_t)x) * 4u;
            for (c = 0; c < 4; c++) sum[c] = sum[c] + pb[c] - pt[c];
        }
    }
}

static void apply_grayscale_rgba(uint8_t *rgba, size_t pixels) {
    size_t i;
    for (i = 0; i < pixels; i++) {
        uint8_t *p = rgba + i * 4u;
        uint8_t y = (uint8_t)((77u * p[0] + 150u * p[1] + 29u * p[2] + 128u) >> 8);
        p[0] = y;
        p[1] = y;
        p[2] = y;
    }
}

static void apply_gamma_rgba(uint8_t *rgba, size_t pixels, float gr, float gg, float gb) {
    uint8_t lut_r[256], lut_g[256], lut_b[256];
    float inv_r = (gr > 0.01f) ? (1.0f / gr) : 1.0f;
    float inv_g = (gg > 0.01f) ? (1.0f / gg) : 1.0f;
    float inv_b = (gb > 0.01f) ? (1.0f / gb) : 1.0f;
    int v;
    size_t i;

    for (v = 0; v < 256; v++) {
        float t = (float)v / 255.0f;
        int rr = (int)(powf(t, inv_r) * 255.0f + 0.5f);
        int rg = (int)(powf(t, inv_g) * 255.0f + 0.5f);
        int rb = (int)(powf(t, inv_b) * 255.0f + 0.5f);
        lut_r[v] = (uint8_t)(rr < 0 ? 0 : (rr > 255 ? 255 : rr));
        lut_g[v] = (uint8_t)(rg < 0 ? 0 : (rg > 255 ? 255 : rg));
        lut_b[v] = (uint8_t)(rb < 0 ? 0 : (rb > 255 ? 255 : rb));
    }
    for (i = 0; i < pixels; i++) {
        uint8_t *p = rgba + i * 4u;
        p[0] = lut_r[p[0]];
        p[1] = lut_g[p[1]];
        p[2] = lut_b[p[2]];
    }
}

static void apply_overcolor_rgba(uint8_t *rgba, size_t pixels, int oa, int or_, int og, int ob) {
    uint32_t a = (uint32_t)(oa < 0 ? 0 : (oa > 255 ? 255 : oa));
    uint32_t inv = 255u - a;
    size_t i;
    if (a == 0) return;
    for (i = 0; i < pixels; i++) {
        uint8_t *p = rgba + i * 4u;
        if (p[3] == 0) continue;
        p[0] = (uint8_t)((or_ * a + p[0] * inv + 127u) / 255u);
        p[1] = (uint8_t)((og  * a + p[1] * inv + 127u) / 255u);
        p[2] = (uint8_t)((ob  * a + p[2] * inv + 127u) / 255u);
    }
}

static atri_img_entry_t *load_image_filtered_cached(atri_gfx_t *g, const char *rel_path,
                                                    const atri_filter_t *flt) {
    char key[ATRI_PATH_MAX];
    int i, slot = -1;
    int gr_q, gg_q, gb_q, has_gamma;
    atri_img_entry_t *base;
    int w, h;
    size_t nbytes, pixels;
    uint8_t *buf;

    if (!rel_path || !rel_path[0]) return NULL;
    if (is_identity_filter(flt)) {
        return load_image_cached(g, rel_path);
    }

    gr_q = (int)((flt->gamma_r > 0.01f ? flt->gamma_r : 1.0f) * 10.0f + 0.5f);
    gg_q = (int)((flt->gamma_g > 0.01f ? flt->gamma_g : 1.0f) * 10.0f + 0.5f);
    gb_q = (int)((flt->gamma_b > 0.01f ? flt->gamma_b : 1.0f) * 10.0f + 0.5f);
    has_gamma = (gr_q != 10 || gg_q != 10 || gb_q != 10);

    snprintf(key, sizeof(key), "%s#b%d_g%d_r%d_G%d_B%d_oc%02x%02x%02x%02x",
             rel_path, flt->blur, flt->grayscale ? 1 : 0, gr_q, gg_q, gb_q,
             flt->overcolor_a & 0xFF, flt->overcolor_r & 0xFF,
             flt->overcolor_g & 0xFF, flt->overcolor_b & 0xFF);

    g->cache_tick++;
    for (i = 0; i < ATRI_CACHE_SLOTS; i++) {
        if (g->cache[i].rgba && strcmp(g->cache[i].key, key) == 0) {
            g->cache[i].last_use = g->cache_tick;
            return &g->cache[i];
        }
    }

    base = load_image_cached(g, rel_path);
    if (!base || !base->rgba || base->w <= 0 || base->h <= 0) return base;

    w = base->w;
    h = base->h;
    pixels = (size_t)w * (size_t)h;
    nbytes = pixels * 4u;
    buf = (uint8_t *)malloc(nbytes);
    if (!buf) {
        return base;
    }
    memcpy(buf, base->rgba, nbytes);

    /* 1. Fast 2-pass separable box blur */
    if (flt->blur > 0) {
        uint8_t *tmp = (uint8_t *)malloc(nbytes);
        if (tmp) {
            int rad = (int)((float)flt->blur * 0.7f + 0.5f);
            if (rad < 1) rad = 1;
            if (rad > 16) rad = 16;
            box_blur_pass_rgba(buf, buf, tmp, w, h, rad);
            box_blur_pass_rgba(buf, buf, tmp, w, h, rad);
            free(tmp);
        }
    }
    /* 2. Grayscale */
    if (flt->grayscale) {
        apply_grayscale_rgba(buf, pixels);
    }
    /* 3. Per-channel gamma lift (e.g. KiriKiri adjustGamma 2.0 mono / sepia) */
    if (has_gamma) {
        apply_gamma_rgba(buf, pixels,
                         (float)gr_q * 0.1f, (float)gg_q * 0.1f, (float)gb_q * 0.1f);
    }
    /* 4. Overcolor silhouette / tint (e.g. KiriKiri overcolor 0xFF000000) */
    if (flt->overcolor_a > 0) {
        apply_overcolor_rgba(buf, pixels,
                             flt->overcolor_a, flt->overcolor_r, flt->overcolor_g, flt->overcolor_b);
    }

    /* Re-pin base in case eviction runs */
    while (g->cache_bytes + nbytes > ATRI_CACHE_MAX_BYTES) {
        if (!evict_one_lru(g, 1)) break;
    }
    for (i = 0; i < ATRI_CACHE_SLOTS; i++) {
        if (!g->cache[i].rgba) { slot = i; break; }
    }
    if (slot < 0) {
        if (!evict_one_lru(g, 1)) evict_one_lru(g, 0);
        for (i = 0; i < ATRI_CACHE_SLOTS; i++) {
            if (!g->cache[i].rgba) { slot = i; break; }
        }
    }
    if (slot < 0) {
        free(buf);
        return load_image_cached(g, rel_path);
    }

    snprintf(g->cache[slot].key, sizeof(g->cache[slot].key), "%s", key);
    g->cache[slot].w = w;
    g->cache[slot].h = h;
    g->cache[slot].bytes = nbytes;
    g->cache[slot].rgba = buf;
    g->cache[slot].last_use = g->cache_tick;
    g->cache_bytes += nbytes;
    return &g->cache[slot];
}

/* ---------------- Layer setters ---------------- */
int atri_gfx_set_bg_ex(atri_gfx_t *g, const char *rel_path, float opacity) {
    if (!rel_path || !rel_path[0]) {
        atri_gfx_clear_bg(g);
        return 0;
    }
    if (!load_image_cached(g, rel_path)) return g->last_err ? g->last_err : -3;
    snprintf(g->bg_file, sizeof(g->bg_file), "%s", rel_path);
    g->bg_opacity = clamp_opacity(opacity);
    reset_transform(&g->bg_xform);
    reset_osc(&g->bg_osc);
    reset_filter(&g->bg_filter);
    clear_anim_array(g->bg_anims);
    g->has_bg = 1;
    g->dirty = 1;
    return 0;
}

int atri_gfx_set_bg(atri_gfx_t *g, const char *rel_path) {
    return atri_gfx_set_bg_ex(g, rel_path, 1.0f);
}

static void apply_transform_masked(atri_transform_t *xf, float *opacity, atri_anim_t *anims,
                                   float x, float y, float zoom_x, float zoom_y,
                                   float op, unsigned int mask) {
    if (mask & ATRI_XFORM_X) {
        xf->x = x;
        clear_anim_prop(anims, ATRI_ANIM_PROP_X);
    }
    if (mask & ATRI_XFORM_Y) {
        xf->y = y;
        clear_anim_prop(anims, ATRI_ANIM_PROP_Y);
    }
    if (mask & ATRI_XFORM_ZOOM_X) {
        xf->zoom_x = zoom_x;
        clear_anim_prop(anims, ATRI_ANIM_PROP_ZOOM_X);
    }
    if (mask & ATRI_XFORM_ZOOM_Y) {
        xf->zoom_y = zoom_y;
        clear_anim_prop(anims, ATRI_ANIM_PROP_ZOOM_Y);
    }
    if (mask & ATRI_XFORM_OPACITY) {
        *opacity = clamp_opacity(op);
        clear_anim_prop(anims, ATRI_ANIM_PROP_OPACITY);
    }
}

void atri_gfx_set_bg_transform(atri_gfx_t *g, float x, float y, float zoom_x, float zoom_y,
                               float opacity, unsigned int mask) {
    apply_transform_masked(&g->bg_xform, &g->bg_opacity, g->bg_anims,
                           x, y, zoom_x, zoom_y, opacity, mask);
    g->dirty = 1;
}

void atri_gfx_set_bg_rotate(atri_gfx_t *g, float rotate_deg) {
    g->bg_xform.rotate = rotate_deg;
    clear_anim_prop(g->bg_anims, ATRI_ANIM_PROP_ROTATE);
    g->dirty = 1;
}

void atri_gfx_set_bg_filter_ex(atri_gfx_t *g, int blur, int grayscale,
                               float gamma_r, float gamma_g, float gamma_b,
                               int oc_a, int oc_r, int oc_g, int oc_b) {
    set_filter_values_ex(&g->bg_filter, blur, grayscale, gamma_r, gamma_g, gamma_b,
                         oc_a, oc_r, oc_g, oc_b);
    g->dirty = 1;
}

void atri_gfx_set_bg_filter(atri_gfx_t *g, int blur, int grayscale,
                            float gamma_r, float gamma_g, float gamma_b) {
    set_filter_values(&g->bg_filter, blur, grayscale, gamma_r, gamma_g, gamma_b);
    g->dirty = 1;
}

void atri_gfx_clear_bg(atri_gfx_t *g) {
    g->has_bg = 0;
    g->bg_file[0] = '\0';
    g->bg_opacity = 1.0f;
    reset_transform(&g->bg_xform);
    reset_osc(&g->bg_osc);
    reset_filter(&g->bg_filter);
    clear_anim_array(g->bg_anims);
    g->dirty = 1;
}

static int effect_order_for_name(const char *name, int idx) {
    if (name && name[0]) {
        if (strcmp(name, "bg") == 0) return 0;
        if (strcmp(name, "bg2") == 0) return 1;
        if (strcmp(name, "bg3") == 0) return 2;
        if (strcmp(name, "ev") == 0) return 3;
        if (strcmp(name, "ev1") == 0) return 4;
        if (strcmp(name, "ev2") == 0) return 5;
        if (strcmp(name, "ev3") == 0) return 6;
        if (strcmp(name, "ev4") == 0) return 7;
        if (strcmp(name, "ev5") == 0) return 8;
        if (strcmp(name, "cutin") == 0) return 9;
    }
    return 10 + idx;
}

static int find_effect_slot(atri_gfx_t *g, const char *layer_name, int layer_idx, int alloc) {
    int i;
    char norm[32];
    if (layer_name && layer_name[0]) {
        snprintf(norm, sizeof(norm), "%s", layer_name);
    } else {
        snprintf(norm, sizeof(norm), "layer%d", layer_idx);
    }
    for (i = 0; i < ATRI_MAX_EFFECTS; i++) {
        if (g->effects[i].active && strcmp(g->effects[i].layer, norm) == 0) return i;
    }
    if (!alloc) return -1;
    if (layer_idx >= 0 && layer_idx < ATRI_MAX_EFFECTS && !g->effects[layer_idx].active) {
        return layer_idx;
    }
    for (i = 0; i < ATRI_MAX_EFFECTS; i++) {
        if (!g->effects[i].active) return i;
    }
    return 0; /* overwrite slot 0 if full */
}

int atri_gfx_set_effect_ex(atri_gfx_t *g, const char *layer_name, int layer_idx,
                           const char *rel_path, float opacity) {
    int idx;
    if (!rel_path || !rel_path[0]) {
        idx = find_effect_slot(g, layer_name, layer_idx, 0);
        if (idx >= 0) {
            g->effects[idx].active = 0;
            g->effects[idx].file[0] = '\0';
            g->effects[idx].link[0] = '\0';
            g->effects[idx].clip_file[0] = '\0';
            g->effects[idx].clip_mode = 0;
            g->effects[idx].opacity = 1.0f;
            reset_transform(&g->effects[idx].xform);
            reset_osc(&g->effects[idx].osc);
            reset_filter(&g->effects[idx].filter);
            clear_anim_array(g->effects[idx].anims);
            g->dirty = 1;
        }
        return 0;
    }
    if (!load_image_cached(g, rel_path)) return g->last_err ? g->last_err : -3;
    idx = find_effect_slot(g, layer_name, layer_idx, 1);
    g->effects[idx].active = 1;
    if (layer_name && layer_name[0]) {
        snprintf(g->effects[idx].layer, sizeof(g->effects[idx].layer), "%s", layer_name);
    } else {
        snprintf(g->effects[idx].layer, sizeof(g->effects[idx].layer), "layer%d", layer_idx);
    }
    snprintf(g->effects[idx].file, sizeof(g->effects[idx].file), "%s", rel_path);
    g->effects[idx].link[0] = '\0';
    g->effects[idx].clip_file[0] = '\0';
    g->effects[idx].clip_mode = 0;
    g->effects[idx].order = effect_order_for_name(g->effects[idx].layer, idx);
    g->effects[idx].opacity = clamp_opacity(opacity);
    reset_transform(&g->effects[idx].xform);
    reset_osc(&g->effects[idx].osc);
    reset_filter(&g->effects[idx].filter);
    clear_anim_array(g->effects[idx].anims);
    g->dirty = 1;
    return 0;
}

int atri_gfx_set_effect(atri_gfx_t *g, const char *layer_name, int layer_idx, const char *rel_path) {
    return atri_gfx_set_effect_ex(g, layer_name, layer_idx, rel_path, 1.0f);
}

int atri_gfx_set_effect_transform(atri_gfx_t *g, const char *layer_name, float x, float y,
                                  float zoom_x, float zoom_y, float opacity, unsigned int mask) {
    int idx = find_effect_slot(g, layer_name, -1, 0);
    if (idx < 0) return -1;
    apply_transform_masked(&g->effects[idx].xform, &g->effects[idx].opacity, g->effects[idx].anims,
                           x, y, zoom_x, zoom_y, opacity, mask);
    g->dirty = 1;
    return 0;
}

int atri_gfx_set_effect_rotate(atri_gfx_t *g, const char *layer_name, float rotate_deg) {
    int idx = find_effect_slot(g, layer_name, -1, 0);
    if (idx < 0) return -1;
    g->effects[idx].xform.rotate = rotate_deg;
    clear_anim_prop(g->effects[idx].anims, ATRI_ANIM_PROP_ROTATE);
    g->dirty = 1;
    return 0;
}

int atri_gfx_set_effect_filter_ex(atri_gfx_t *g, const char *layer_name, int blur, int grayscale,
                                  float gamma_r, float gamma_g, float gamma_b,
                                  int oc_a, int oc_r, int oc_g, int oc_b) {
    int idx = find_effect_slot(g, layer_name, -1, 0);
    if (idx < 0) return -1;
    set_filter_values_ex(&g->effects[idx].filter, blur, grayscale, gamma_r, gamma_g, gamma_b,
                         oc_a, oc_r, oc_g, oc_b);
    g->dirty = 1;
    return 0;
}

int atri_gfx_set_effect_filter(atri_gfx_t *g, const char *layer_name, int blur, int grayscale,
                               float gamma_r, float gamma_g, float gamma_b) {
    return atri_gfx_set_effect_filter_ex(g, layer_name, blur, grayscale,
                                         gamma_r, gamma_g, gamma_b, 0, 0, 0, 0);
}

int atri_gfx_set_effect_clip(atri_gfx_t *g, const char *layer_name,
                             const char *link, const char *clip_file, int clip_mode) {
    int idx = find_effect_slot(g, layer_name, -1, 0);
    if (idx < 0) return -1;
    if (clip_file && clip_file[0]) {
        if (!load_image_cached(g, clip_file)) return g->last_err ? g->last_err : -3;
        snprintf(g->effects[idx].clip_file, sizeof(g->effects[idx].clip_file), "%s", clip_file);
        g->effects[idx].clip_mode = clip_mode;
    } else {
        g->effects[idx].clip_file[0] = '\0';
        g->effects[idx].clip_mode = 0;
    }
    if (link && link[0]) {
        snprintf(g->effects[idx].link, sizeof(g->effects[idx].link), "%s", link);
    } else {
        g->effects[idx].link[0] = '\0';
    }
    g->dirty = 1;
    return 0;
}

void atri_gfx_clear_effects(atri_gfx_t *g) {
    int i;
    for (i = 0; i < ATRI_MAX_EFFECTS; i++) {
        g->effects[i].active = 0;
        g->effects[i].file[0] = '\0';
        g->effects[i].link[0] = '\0';
        g->effects[i].clip_file[0] = '\0';
        g->effects[i].clip_mode = 0;
        g->effects[i].opacity = 1.0f;
        reset_transform(&g->effects[i].xform);
        reset_osc(&g->effects[i].osc);
        reset_filter(&g->effects[i].filter);
        clear_anim_array(g->effects[i].anims);
    }
    g->dirty = 1;
}

static int find_fg_slot(atri_gfx_t *g, const char *slot_name, int slot_idx, int alloc) {
    int i;
    char norm[32];
    if (slot_name && slot_name[0]) {
        snprintf(norm, sizeof(norm), "%s", slot_name);
    } else {
        snprintf(norm, sizeof(norm), "%d", slot_idx);
    }
    for (i = 0; i < ATRI_MAX_FG; i++) {
        if (g->fg[i].active && strcmp(g->fg[i].slot, norm) == 0) return i;
    }
    if (!alloc) return -1;
    if (slot_idx >= 0 && slot_idx < ATRI_MAX_FG && !g->fg[slot_idx].active) {
        return slot_idx;
    }
    for (i = 0; i < ATRI_MAX_FG; i++) {
        if (!g->fg[i].active) return i;
    }
    return 0;
}

int atri_gfx_set_fg_ex(atri_gfx_t *g, const char *slot_name, int slot_idx, const char *rel_path,
                       float x, float y, float zoom, int z, float opacity, float rotate_deg) {
    int idx;
    if (!rel_path || !rel_path[0]) {
        atri_gfx_clear_fg(g, slot_name, slot_idx);
        return 0;
    }
    if (zoom <= 0.0f) zoom = 100.0f;
    if (!load_image_cached(g, rel_path)) return g->last_err ? g->last_err : -3;
    idx = find_fg_slot(g, slot_name, slot_idx, 1);
    g->fg[idx].active = 1;
    if (slot_name && slot_name[0]) {
        snprintf(g->fg[idx].slot, sizeof(g->fg[idx].slot), "%s", slot_name);
    } else {
        snprintf(g->fg[idx].slot, sizeof(g->fg[idx].slot), "%d", slot_idx);
    }
    snprintf(g->fg[idx].file, sizeof(g->fg[idx].file), "%s", rel_path);
    g->fg[idx].x = x;
    g->fg[idx].y = y;
    g->fg[idx].zoom = zoom;
    g->fg[idx].opacity = clamp_opacity(opacity);
    g->fg[idx].rotate = rotate_deg;
    g->fg[idx].z = z;
    g->fg[idx].order = ++g->fg_seq;
    reset_filter(&g->fg[idx].filter);
    reset_osc(&g->fg[idx].osc);
    clear_anim_array(g->fg[idx].anims);
    g->dirty = 1;
    return 0;
}

int atri_gfx_set_fg(atri_gfx_t *g, const char *slot_name, int slot_idx, const char *rel_path,
                    int x, int y, int zoom, int z) {
    return atri_gfx_set_fg_ex(g, slot_name, slot_idx, rel_path,
                              (float)x, (float)y, (float)zoom, z, 1.0f, 0.0f);
}

int atri_gfx_set_fg_transform(atri_gfx_t *g, const char *slot_name, int slot_idx,
                              float x, float y, float zoom, float opacity, float rotate_deg,
                              unsigned int mask) {
    int idx = find_fg_slot(g, slot_name, slot_idx, 0);
    if (idx < 0) return -1;
    if (mask & ATRI_XFORM_X) {
        g->fg[idx].x = x;
        clear_anim_prop(g->fg[idx].anims, ATRI_ANIM_PROP_X);
    }
    if (mask & ATRI_XFORM_Y) {
        g->fg[idx].y = y;
        clear_anim_prop(g->fg[idx].anims, ATRI_ANIM_PROP_Y);
    }
    if (mask & (ATRI_XFORM_ZOOM_X | ATRI_XFORM_ZOOM_Y)) {
        g->fg[idx].zoom = zoom > 1.0f ? zoom : 1.0f;
        clear_anim_prop(g->fg[idx].anims, ATRI_ANIM_PROP_ZOOM_X);
        clear_anim_prop(g->fg[idx].anims, ATRI_ANIM_PROP_ZOOM_Y);
    }
    if (mask & ATRI_XFORM_OPACITY) {
        g->fg[idx].opacity = clamp_opacity(opacity);
        clear_anim_prop(g->fg[idx].anims, ATRI_ANIM_PROP_OPACITY);
    }
    if (mask & ATRI_XFORM_ROTATE) {
        g->fg[idx].rotate = rotate_deg;
        clear_anim_prop(g->fg[idx].anims, ATRI_ANIM_PROP_ROTATE);
    }
    g->dirty = 1;
    return 0;
}

int atri_gfx_set_fg_filter(atri_gfx_t *g, const char *slot_name, int slot_idx,
                           int blur, int grayscale, float gamma_r, float gamma_g, float gamma_b,
                           int oc_a, int oc_r, int oc_g, int oc_b) {
    int idx = find_fg_slot(g, slot_name, slot_idx, 0);
    if (idx < 0) return -1;
    set_filter_values_ex(&g->fg[idx].filter, blur, grayscale, gamma_r, gamma_g, gamma_b,
                         oc_a, oc_r, oc_g, oc_b);
    g->dirty = 1;
    return 0;
}

int atri_gfx_set_fg_clip(atri_gfx_t *g, const char *slot_name, int slot_idx,
                         const char *link, const char *clip_file, int clip_mode) {
    int idx = find_fg_slot(g, slot_name, slot_idx, 0);
    if (idx < 0) return -1;
    if (clip_file && clip_file[0]) {
        if (!load_image_cached(g, clip_file)) return g->last_err ? g->last_err : -3;
        snprintf(g->fg[idx].clip_file, sizeof(g->fg[idx].clip_file), "%s", clip_file);
        g->fg[idx].clip_mode = clip_mode;
    } else {
        g->fg[idx].clip_file[0] = '\0';
        g->fg[idx].clip_mode = 0;
    }
    if (link && link[0]) {
        snprintf(g->fg[idx].link, sizeof(g->fg[idx].link), "%s", link);
    } else {
        g->fg[idx].link[0] = '\0';
    }
    g->dirty = 1;
    return 0;
}

void atri_gfx_clear_fg(atri_gfx_t *g, const char *slot_name, int slot_idx) {
    int idx = find_fg_slot(g, slot_name, slot_idx, 0);
    if (idx >= 0) {
        g->fg[idx].active = 0;
        g->fg[idx].file[0] = '\0';
        g->fg[idx].link[0] = '\0';
        g->fg[idx].clip_file[0] = '\0';
        g->fg[idx].clip_mode = 0;
        g->fg[idx].opacity = 1.0f;
        g->fg[idx].rotate = 0.0f;
        reset_filter(&g->fg[idx].filter);
        reset_osc(&g->fg[idx].osc);
        clear_anim_array(g->fg[idx].anims);
        g->dirty = 1;
    }
}

void atri_gfx_clear_all_fg(atri_gfx_t *g) {
    int i;
    for (i = 0; i < ATRI_MAX_FG; i++) {
        g->fg[i].active = 0;
        g->fg[i].file[0] = '\0';
        g->fg[i].link[0] = '\0';
        g->fg[i].clip_file[0] = '\0';
        g->fg[i].clip_mode = 0;
        g->fg[i].opacity = 1.0f;
        g->fg[i].rotate = 0.0f;
        reset_filter(&g->fg[i].filter);
        reset_osc(&g->fg[i].osc);
        clear_anim_array(g->fg[i].anims);
    }
    g->dirty = 1;
}

/* ---------------- Full-layer animation engine (Move / Sin / Cos / Random) ---------------- */
static float get_layer_prop(const atri_transform_t *xf, float opacity, int prop) {
    switch (prop) {
        case ATRI_ANIM_PROP_X:       return xf->x;
        case ATRI_ANIM_PROP_Y:       return xf->y;
        case ATRI_ANIM_PROP_ZOOM_X:  return xf->zoom_x;
        case ATRI_ANIM_PROP_ZOOM_Y:  return xf->zoom_y;
        case ATRI_ANIM_PROP_OPACITY: return opacity;
        case ATRI_ANIM_PROP_ROTATE:  return xf->rotate;
        default:                     return 0.0f;
    }
}

static void set_layer_prop(atri_transform_t *xf, float *opacity, int prop, float val) {
    switch (prop) {
        case ATRI_ANIM_PROP_X:       xf->x = val; break;
        case ATRI_ANIM_PROP_Y:       xf->y = val; break;
        case ATRI_ANIM_PROP_ZOOM_X:  xf->zoom_x = val; break;
        case ATRI_ANIM_PROP_ZOOM_Y:  xf->zoom_y = val; break;
        case ATRI_ANIM_PROP_OPACITY: *opacity = clamp_opacity(val); break;
        case ATRI_ANIM_PROP_ROTATE:  xf->rotate = val; break;
        default: break;
    }
}

static float get_fg_prop(const atri_fg_slot_t *fg, int prop) {
    switch (prop) {
        case ATRI_ANIM_PROP_X:       return fg->x;
        case ATRI_ANIM_PROP_Y:       return fg->y;
        case ATRI_ANIM_PROP_ZOOM_X:
        case ATRI_ANIM_PROP_ZOOM_Y:  return fg->zoom;
        case ATRI_ANIM_PROP_OPACITY: return fg->opacity;
        case ATRI_ANIM_PROP_ROTATE:  return fg->rotate;
        default:                     return 0.0f;
    }
}

static void set_fg_prop(atri_fg_slot_t *fg, int prop, float val) {
    switch (prop) {
        case ATRI_ANIM_PROP_X:       fg->x = val; break;
        case ATRI_ANIM_PROP_Y:       fg->y = val; break;
        case ATRI_ANIM_PROP_ZOOM_X:
        case ATRI_ANIM_PROP_ZOOM_Y:  fg->zoom = val > 1.0f ? val : 1.0f; break;
        case ATRI_ANIM_PROP_OPACITY: fg->opacity = clamp_opacity(val); break;
        case ATRI_ANIM_PROP_ROTATE:  fg->rotate = val; break;
        default: break;
    }
}

static void add_osc_prop(atri_osc_offset_t *osc, int prop, float delta) {
    switch (prop) {
        case ATRI_ANIM_PROP_X:       osc->dx += delta; break;
        case ATRI_ANIM_PROP_Y:       osc->dy += delta; break;
        case ATRI_ANIM_PROP_ZOOM_X:  osc->dzoom_x += delta; break;
        case ATRI_ANIM_PROP_ZOOM_Y:  osc->dzoom_y += delta; break;
        case ATRI_ANIM_PROP_OPACITY: osc->dopacity += delta; break;
        case ATRI_ANIM_PROP_ROTATE:  osc->drotate += delta; break;
        default: break;
    }
}

static float eval_accel(float t, int mode) {
    if (t <= 0.0f) return 0.0f;
    if (t >= 1.0f) return 1.0f;
    switch (mode) {
        case ATRI_ACCEL_DEC: {
            float u = 1.0f - t;
            return 1.0f - u * u;
        }
        case ATRI_ACCEL_ACC:
            return t * t;
        case ATRI_ACCEL_ACCDEC:
            return t * t * (3.0f - 2.0f * t);
        case ATRI_ACCEL_CONST:
        default:
            return t;
    }
}

static float eval_rand_det(uint32_t seed) {
    seed ^= seed << 13;
    seed ^= seed >> 17;
    seed ^= seed << 5;
    return ((float)(seed & 0xFFFFu) / 32767.5f) - 1.0f;
}

static float eval_osc_wave(const atri_anim_t *a, int64_t elapsed) {
    int cycle = a->cycle_ms > 10 ? a->cycle_ms : 100;
    float amp = a->amp;
    if (a->type == ATRI_ANIM_TYPE_SIN) {
        float phase = (float)elapsed * (6.2831853f / (float)cycle);
        return amp * sinf(phase);
    } else if (a->type == ATRI_ANIM_TYPE_COS) {
        float phase = (float)elapsed * (6.2831853f / (float)cycle);
        return amp * cosf(phase);
    } else if (a->type == ATRI_ANIM_TYPE_RANDOM) {
        uint32_t bucket = (uint32_t)(elapsed / (int64_t)cycle);
        uint32_t seed = bucket * 2654435761u + (uint32_t)(a->prop * 97 + 131);
        return amp * eval_rand_det(seed);
    }
    return 0.0f;
}

static int resolve_layer_target(atri_gfx_t *g, const char *layer_name,
                                int *out_is_fg, int *out_idx) {
    if (!layer_name || !layer_name[0] || strcmp(layer_name, "bg") == 0) {
        *out_is_fg = 0;
        *out_idx = -1; /* bg */
        return 0;
    }
    if (strncmp(layer_name, "fg:", 3) == 0) {
        int idx = find_fg_slot(g, layer_name + 3, -1, 0);
        if (idx < 0) return -1;
        *out_is_fg = 1;
        *out_idx = idx;
        return 0;
    }
    {
        int idx = find_effect_slot(g, layer_name, -1, 0);
        if (idx >= 0) {
            *out_is_fg = 0;
            *out_idx = idx;
            return 0;
        }
        idx = find_fg_slot(g, layer_name, -1, 0);
        if (idx >= 0) {
            *out_is_fg = 1;
            *out_idx = idx;
            return 0;
        }
    }
    return -1;
}

int atri_gfx_add_anim_ex(atri_gfx_t *g, const char *layer_name, int prop, int type,
                         int has_start, float start_val, float end_val,
                         float amp, int cycle_ms,
                         int64_t now_ms, int dur_ms, int delay_ms, int accel_mode) {
    int is_fg = 0, idx = -1;
    atri_anim_t *anims = NULL;
    float cur_val = 0.0f;
    int i, slot = -1;

    if (prop < ATRI_ANIM_PROP_X || prop > ATRI_ANIM_PROP_ROTATE) return -1;
    if (type < ATRI_ANIM_TYPE_MOVE || type > ATRI_ANIM_TYPE_RANDOM) type = ATRI_ANIM_TYPE_MOVE;
    if (resolve_layer_target(g, layer_name, &is_fg, &idx) != 0) return -1;

    if (is_fg) {
        anims = g->fg[idx].anims;
        cur_val = get_fg_prop(&g->fg[idx], prop);
    } else if (idx < 0) {
        anims = g->bg_anims;
        cur_val = get_layer_prop(&g->bg_xform, g->bg_opacity, prop);
    } else {
        anims = g->effects[idx].anims;
        cur_val = get_layer_prop(&g->effects[idx].xform, g->effects[idx].opacity, prop);
    }

    if (dur_ms < 0) dur_ms = 0;
    if (delay_ms < 0) delay_ms = 0;
    if (accel_mode < ATRI_ACCEL_CONST || accel_mode > ATRI_ACCEL_ACCDEC) {
        accel_mode = ATRI_ACCEL_CONST;
    }

    /* Instant snap for MoveAction with zero duration and zero delay */
    if (type == ATRI_ANIM_TYPE_MOVE && dur_ms == 0 && delay_ms == 0) {
        clear_anim_prop(anims, prop);
        if (is_fg) set_fg_prop(&g->fg[idx], prop, end_val);
        else if (idx < 0) set_layer_prop(&g->bg_xform, &g->bg_opacity, prop, end_val);
        else set_layer_prop(&g->effects[idx].xform, &g->effects[idx].opacity, prop, end_val);
        g->dirty = 1;
        return 0;
    }

    /* Find free slot first (allows chained wait+MoveAction segments on same prop!) */
    for (i = 0; i < ATRI_MAX_ANIMS_PER_LAYER; i++) {
        if (anims[i].active && anims[i].prop == prop && anims[i].type == type &&
            anims[i].delay_ms == delay_ms) {
            slot = i;
            break;
        }
    }
    if (slot < 0) {
        for (i = 0; i < ATRI_MAX_ANIMS_PER_LAYER; i++) {
            if (!anims[i].active) {
                slot = i;
                break;
            }
        }
    }
    if (slot < 0) slot = 0;

    anims[slot].active = 1;
    anims[slot].prop = prop;
    anims[slot].type = type;
    anims[slot].has_start = has_start ? 1 : 0;
    anims[slot].started = 0;
    anims[slot].start_val = has_start ? start_val : cur_val;
    anims[slot].end_val = end_val;
    anims[slot].amp = amp;
    anims[slot].cycle_ms = cycle_ms > 0 ? cycle_ms : 100;
    anims[slot].start_ms = now_ms;
    anims[slot].delay_ms = delay_ms;
    anims[slot].dur_ms = dur_ms;
    anims[slot].accel_mode = accel_mode;
    return 0;
}

int atri_gfx_add_anim(atri_gfx_t *g, const char *layer_name, int prop,
                      int has_start, float start_val, float end_val,
                      int64_t now_ms, int dur_ms, int delay_ms, int accel_mode) {
    return atri_gfx_add_anim_ex(g, layer_name, prop, ATRI_ANIM_TYPE_MOVE,
                                has_start, start_val, end_val, 0.0f, 0,
                                now_ms, dur_ms, delay_ms, accel_mode);
}

void atri_gfx_clear_anims(atri_gfx_t *g, const char *layer_name) {
    int i, is_fg = 0, idx = -1;
    if (!layer_name || !layer_name[0]) {
        clear_anim_array(g->bg_anims);
        reset_osc(&g->bg_osc);
        for (i = 0; i < ATRI_MAX_EFFECTS; i++) {
            clear_anim_array(g->effects[i].anims);
            reset_osc(&g->effects[i].osc);
        }
        for (i = 0; i < ATRI_MAX_FG; i++) {
            clear_anim_array(g->fg[i].anims);
            reset_osc(&g->fg[i].osc);
        }
        return;
    }
    if (resolve_layer_target(g, layer_name, &is_fg, &idx) != 0) return;
    if (is_fg) {
        clear_anim_array(g->fg[idx].anims);
        reset_osc(&g->fg[idx].osc);
    } else if (idx < 0) {
        clear_anim_array(g->bg_anims);
        reset_osc(&g->bg_osc);
    } else {
        clear_anim_array(g->effects[idx].anims);
        reset_osc(&g->effects[idx].osc);
    }
}

int atri_gfx_has_active_anims(const atri_gfx_t *g) {
    int i, j;
    for (j = 0; j < ATRI_MAX_ANIMS_PER_LAYER; j++) {
        if (g->bg_anims[j].active) return 1;
    }
    for (i = 0; i < ATRI_MAX_EFFECTS; i++) {
        if (!g->effects[i].active) continue;
        for (j = 0; j < ATRI_MAX_ANIMS_PER_LAYER; j++) {
            if (g->effects[i].anims[j].active) return 1;
        }
    }
    for (i = 0; i < ATRI_MAX_FG; i++) {
        if (!g->fg[i].active) continue;
        for (j = 0; j < ATRI_MAX_ANIMS_PER_LAYER; j++) {
            if (g->fg[i].anims[j].active) return 1;
        }
    }
    return 0;
}

static int step_anim_array_common(int is_fg, atri_fg_slot_t *fg,
                                  atri_transform_t *xf, float *op,
                                  atri_osc_offset_t *osc,
                                  atri_anim_t *anims, int64_t now_ms) {
    int i, changed = 0;
    atri_osc_offset_t prev_osc = *osc;
    reset_osc(osc);
    for (i = 0; i < ATRI_MAX_ANIMS_PER_LAYER; i++) {
        atri_anim_t *a = &anims[i];
        int64_t elapsed;
        if (!a->active) continue;
        elapsed = now_ms - a->start_ms - (int64_t)a->delay_ms;
        if (elapsed < 0) continue;

        if (a->type == ATRI_ANIM_TYPE_MOVE) {
            if (!a->started) {
                a->started = 1;
                if (!a->has_start) {
                    a->start_val = is_fg ? get_fg_prop(fg, a->prop) : get_layer_prop(xf, *op, a->prop);
                }
            }
            if (a->dur_ms <= 0 || elapsed >= (int64_t)a->dur_ms) {
                if (is_fg) set_fg_prop(fg, a->prop, a->end_val);
                else set_layer_prop(xf, op, a->prop, a->end_val);
                a->active = 0;
                changed = 1;
            } else {
                float t = (float)elapsed / (float)a->dur_ms;
                float k = eval_accel(t, a->accel_mode);
                float val = a->start_val + (a->end_val - a->start_val) * k;
                if (is_fg) set_fg_prop(fg, a->prop, val);
                else set_layer_prop(xf, op, a->prop, val);
                changed = 1;
            }
        } else {
            /* Sin / Cos / Random oscillation */
            if (a->dur_ms > 0 && elapsed >= (int64_t)a->dur_ms) {
                a->active = 0;
                changed = 1;
            } else {
                float delta = eval_osc_wave(a, elapsed);
                add_osc_prop(osc, a->prop, delta);
                changed = 1;
            }
        }
    }
    if (!changed && memcmp(&prev_osc, osc, sizeof(prev_osc)) != 0) {
        changed = 1;
    }
    return changed;
}

int atri_gfx_step_anims(atri_gfx_t *g, int64_t now_ms) {
    int i, changed = 0;
    changed |= step_anim_array_common(0, NULL, &g->bg_xform, &g->bg_opacity,
                                      &g->bg_osc, g->bg_anims, now_ms);
    for (i = 0; i < ATRI_MAX_EFFECTS; i++) {
        if (!g->effects[i].active) continue;
        changed |= step_anim_array_common(0, NULL, &g->effects[i].xform, &g->effects[i].opacity,
                                          &g->effects[i].osc, g->effects[i].anims, now_ms);
    }
    for (i = 0; i < ATRI_MAX_FG; i++) {
        if (!g->fg[i].active) continue;
        changed |= step_anim_array_common(1, &g->fg[i], NULL, NULL,
                                          &g->fg[i].osc, g->fg[i].anims, now_ms);
    }
    if (changed) g->dirty = 1;
    return changed;
}

/* ---------------- Blitting primitives ---------------- */
static void blit_stretch_opaque(uint8_t *dst, const atri_img_entry_t *img) {
    if (img->w == ATRI_CANVAS_W && img->h == ATRI_CANVAS_H) {
        memcpy(dst, img->rgba, (size_t)ATRI_CANVAS_W * ATRI_CANVAS_H * 4u);
        return;
    }
    int y, x;
    for (y = 0; y < ATRI_CANVAS_H; y++) {
        int sy = (int)((int64_t)y * img->h / ATRI_CANVAS_H);
        const uint8_t *srow = img->rgba + (size_t)sy * img->w * 4u;
        uint8_t *drow = dst + (size_t)y * ATRI_CANVAS_W * 4u;
        for (x = 0; x < ATRI_CANVAS_W; x++) {
            int sx = (int)((int64_t)x * img->w / ATRI_CANVAS_W);
            const uint8_t *sp = srow + (size_t)sx * 4u;
            uint8_t *dp = drow + (size_t)x * 4u;
            dp[0] = sp[0];
            dp[1] = sp[1];
            dp[2] = sp[2];
            dp[3] = 255;
        }
    }
}

static void blend_pixel(uint8_t *dp, const uint8_t *sp) {
    uint32_t sa = sp[3];
    if (sa == 0) return;
    if (sa == 255) {
        dp[0] = sp[0];
        dp[1] = sp[1];
        dp[2] = sp[2];
        dp[3] = 255;
        return;
    }
    {
        uint32_t inv = 255 - sa;
        dp[0] = (uint8_t)((sp[0] * sa + dp[0] * inv + 127) / 255);
        dp[1] = (uint8_t)((sp[1] * sa + dp[1] * inv + 127) / 255);
        dp[2] = (uint8_t)((sp[2] * sa + dp[2] * inv + 127) / 255);
        dp[3] = 255;
    }
}

static void blit_stretch_alpha(uint8_t *dst, const atri_img_entry_t *img) {
    if (img->w == ATRI_CANVAS_W && img->h == ATRI_CANVAS_H) {
        size_t i, n = (size_t)ATRI_CANVAS_W * ATRI_CANVAS_H;
        for (i = 0; i < n; i++) {
            blend_pixel(dst + i * 4u, img->rgba + i * 4u);
        }
        return;
    }
    int y, x;
    for (y = 0; y < ATRI_CANVAS_H; y++) {
        int sy = (int)((int64_t)y * img->h / ATRI_CANVAS_H);
        const uint8_t *srow = img->rgba + (size_t)sy * img->w * 4u;
        uint8_t *drow = dst + (size_t)y * ATRI_CANVAS_W * 4u;
        for (x = 0; x < ATRI_CANVAS_W; x++) {
            int sx = (int)((int64_t)x * img->w / ATRI_CANVAS_W);
            blend_pixel(drow + (size_t)x * 4u, srow + (size_t)sx * 4u);
        }
    }
}

static void blend_pixel_op(uint8_t *dp, const uint8_t *sp, uint32_t op) {
    uint32_t sa = (sp[3] * op + 127) / 255;
    if (sa == 0) return;
    if (sa == 255) {
        dp[0] = sp[0];
        dp[1] = sp[1];
        dp[2] = sp[2];
        dp[3] = 255;
        return;
    }
    {
        uint32_t inv = 255 - sa;
        dp[0] = (uint8_t)((sp[0] * sa + dp[0] * inv + 127) / 255);
        dp[1] = (uint8_t)((sp[1] * sa + dp[1] * inv + 127) / 255);
        dp[2] = (uint8_t)((sp[2] * sa + dp[2] * inv + 127) / 255);
        dp[3] = 255;
    }
}

static void blit_stretch_alpha_op(uint8_t *dst, const atri_img_entry_t *img, uint32_t op) {
    if (op == 0) return;
    if (op >= 255) {
        blit_stretch_alpha(dst, img);
        return;
    }
    if (img->w == ATRI_CANVAS_W && img->h == ATRI_CANVAS_H) {
        size_t i, n = (size_t)ATRI_CANVAS_W * ATRI_CANVAS_H;
        for (i = 0; i < n; i++) {
            blend_pixel_op(dst + i * 4u, img->rgba + i * 4u, op);
        }
        return;
    }
    int y, x;
    for (y = 0; y < ATRI_CANVAS_H; y++) {
        int sy = (int)((int64_t)y * img->h / ATRI_CANVAS_H);
        const uint8_t *srow = img->rgba + (size_t)sy * img->w * 4u;
        uint8_t *drow = dst + (size_t)y * ATRI_CANVAS_W * 4u;
        for (x = 0; x < ATRI_CANVAS_W; x++) {
            int sx = (int)((int64_t)x * img->w / ATRI_CANVAS_W);
            blend_pixel_op(drow + (size_t)x * 4u, srow + (size_t)sx * 4u, op);
        }
    }
}

/*
 * Blit a layer with 2D PC-space camera/crop transform using 16.16 fixed-point
 * scanline stepping and bilinear filtering.
 *
 * Coordinate model:
 *   SCALE = ATRI_CANVAS_W / pc_w  (472.0f / 1280.0f)
 *   disp_w = orig_w * (zoom_x / 100.0f) * SCALE
 *   disp_h = orig_h * (zoom_y / 100.0f) * SCALE
 *   cx = ATRI_CANVAS_W * 0.5f + (ATRI_TRANSFORM_SIGN_X * xf->x) * SCALE
 *   cy = ATRI_CANVAS_H * 0.5f + (ATRI_TRANSFORM_SIGN_Y * xf->y) * SCALE
 *   dst_x0 = cx - disp_w * 0.5f, dst_y0 = cy - disp_h * 0.5f
 *   u = (dx + 0.5f - dst_x0) / disp_w, v = (dy + 0.5f - dst_y0) / disp_h
 *   sx = u * img->w - 0.5f, sy = v * img->h - 0.5f
 */
typedef struct {
    int active;
    const atri_img_entry_t *img;
    float dst_x0;
    float dst_y0;
    float disp_w;
    float disp_h;
    float dsx;
    float dsy;
} atri_mask_ctx_t;

static const atri_effect_slot_t *find_active_effect_by_name(const atri_gfx_t *g, const char *name) {
    int i;
    if (!name || !name[0]) return NULL;
    for (i = 0; i < ATRI_MAX_EFFECTS; i++) {
        if (g->effects[i].active && strcmp(g->effects[i].layer, name) == 0) {
            return &g->effects[i];
        }
    }
    return NULL;
}

static void setup_mask_ctx(atri_gfx_t *g, const char *clip_file, int clip_mode,
                           const atri_effect_slot_t *link_ef, atri_mask_ctx_t *m) {
    const atri_img_entry_t *img;
    const atri_bg_meta_t *meta;
    float fpc_w, fpc_h, scale, ow, oh, zx, zy, cx, cy;

    memset(m, 0, sizeof(*m));
    if (!clip_file || !clip_file[0]) return;
    img = load_image_cached(g, clip_file);
    if (!img || img->w <= 0 || img->h <= 0) return;

    fpc_w = g->bg_meta_pc_w > 0 ? (float)g->bg_meta_pc_w : (float)ATRI_PC_W_DEFAULT;
    fpc_h = g->bg_meta_pc_h > 0 ? (float)g->bg_meta_pc_h : (float)ATRI_PC_H_DEFAULT;
    scale = (float)ATRI_CANVAS_W / fpc_w;
    meta = find_bg_meta(g, clip_file);
    ow = meta ? (float)meta->orig_w : fpc_w;
    oh = meta ? (float)meta->orig_h : fpc_h;

    if (link_ef && (clip_mode == 2 || ow < fpc_w - 1.0f || oh < fpc_h - 1.0f)) {
        zx = link_ef->xform.zoom_x * 0.01f;
        zy = link_ef->xform.zoom_y * 0.01f;
        if (zx < 0.001f) zx = 0.001f;
        if (zy < 0.001f) zy = 0.001f;
        cx = (float)ATRI_CANVAS_W * 0.5f + (ATRI_TRANSFORM_SIGN_X * link_ef->xform.x) * scale;
        cy = (float)ATRI_CANVAS_H * 0.5f + (ATRI_TRANSFORM_SIGN_Y * link_ef->xform.y) * scale;
    } else {
        zx = 1.0f;
        zy = 1.0f;
        cx = (float)ATRI_CANVAS_W * 0.5f;
        cy = (float)ATRI_CANVAS_H * 0.5f;
        (void)fpc_h;
    }

    m->disp_w = ow * zx * scale;
    m->disp_h = oh * zy * scale;
    if (m->disp_w < 1.0f || m->disp_h < 1.0f) return;

    m->dst_x0 = cx - m->disp_w * 0.5f;
    m->dst_y0 = cy - m->disp_h * 0.5f;
    m->dsx = (float)img->w / m->disp_w;
    m->dsy = (float)img->h / m->disp_h;
    m->img = img;
    m->active = 1;
}

static uint32_t sample_mask_alpha(const atri_mask_ctx_t *m, int dx, int dy) {
    float sx = ((float)dx + 0.5f - m->dst_x0) * m->dsx - 0.5f;
    float sy = ((float)dy + 0.5f - m->dst_y0) * m->dsy - 0.5f;
    int mw = m->img->w;
    int mh = m->img->h;
    int x0, y0, x1, y1;
    float fx, fy, ifx, ify;
    uint32_t a00, a10, a01, a11;
    const uint8_t *r0, *r1;
    float res;

    if (sx < -0.5f || sy < -0.5f || sx > (float)mw - 0.5f || sy > (float)mh - 0.5f) {
        return 0;
    }
    if (sx < 0.0f) sx = 0.0f;
    else if (sx > (float)(mw - 1)) sx = (float)(mw - 1);
    if (sy < 0.0f) sy = 0.0f;
    else if (sy > (float)(mh - 1)) sy = (float)(mh - 1);

    x0 = (int)sx;
    y0 = (int)sy;
    x1 = (x0 + 1 < mw) ? (x0 + 1) : x0;
    y1 = (y0 + 1 < mh) ? (y0 + 1) : y0;
    fx = sx - (float)x0;
    fy = sy - (float)y0;
    ifx = 1.0f - fx;
    ify = 1.0f - fy;

    r0 = m->img->rgba + (size_t)y0 * mw * 4u;
    r1 = m->img->rgba + (size_t)y1 * mw * 4u;
    a00 = r0[(size_t)x0 * 4u + 3];
    a10 = r0[(size_t)x1 * 4u + 3];
    a01 = r1[(size_t)x0 * 4u + 3];
    a11 = r1[(size_t)x1 * 4u + 3];
    if ((a00 | a10 | a01 | a11) == 0) return 0;
    if ((a00 & a10 & a01 & a11) == 255) return 255;

    res = (float)a00 * ifx * ify + (float)a10 * fx * ify +
          (float)a01 * ifx * fy  + (float)a11 * fx * fy;
    if (res <= 0.0f) return 0;
    if (res >= 255.0f) return 255;
    return (uint32_t)(res + 0.5f);
}

static void blit_layer_transformed_rotated(uint8_t *dst, const atri_img_entry_t *img,
                                         int orig_w, int orig_h,
                                         int pc_w, int pc_h,
                                         const atri_transform_t *xf,
                                         uint32_t op, int force_opaque,
                                         const atri_mask_ctx_t *mask) {
    float fpc_w = pc_w > 0 ? (float)pc_w : (float)ATRI_PC_W_DEFAULT;
    float fpc_h = pc_h > 0 ? (float)pc_h : (float)ATRI_PC_H_DEFAULT;
    float forig_w = orig_w > 0 ? (float)orig_w : fpc_w;
    float forig_h = orig_h > 0 ? (float)orig_h : fpc_h;
    float scale = (float)ATRI_CANVAS_W / fpc_w;
    float zx = xf->zoom_x * 0.01f;
    float zy = xf->zoom_y * 0.01f;
    if (op == 0 || img->w <= 0 || img->h <= 0) return;
    if (zx < 0.001f) zx = 0.001f;
    if (zy < 0.001f) zy = 0.001f;

    float disp_w = forig_w * zx * scale;
    float disp_h = forig_h * zy * scale;
    if (disp_w < 1.0f || disp_h < 1.0f) return;

    float cx = (float)ATRI_CANVAS_W * 0.5f + (ATRI_TRANSFORM_SIGN_X * xf->x) * scale;
    float cy = (float)ATRI_CANVAS_H * 0.5f + (ATRI_TRANSFORM_SIGN_Y * xf->y) * scale;
    float rad = xf->rotate * (3.14159265358979f / 180.0f);
    float cs = cosf(-rad);
    float sn = sinf(-rad);
    float inv_sx = (float)img->w / disp_w;
    float inv_sy = (float)img->h / disp_h;
    float hw = disp_w * 0.5f;
    float hh = disp_h * 0.5f;
    float ext_x = fabsf(hw * cs) + fabsf(hh * sn) + 2.0f;
    float ext_y = fabsf(hw * sn) + fabsf(hh * cs) + 2.0f;
    int ix0 = (int)(cx - ext_x);
    int iy0 = (int)(cy - ext_y);
    int ix1 = (int)(cx + ext_x + 1.0f);
    int iy1 = (int)(cy + ext_y + 1.0f);
    if (ix0 < 0) ix0 = 0;
    if (iy0 < 0) iy0 = 0;
    if (ix1 > ATRI_CANVAS_W) ix1 = ATRI_CANVAS_W;
    if (iy1 > ATRI_CANVAS_H) iy1 = ATRI_CANVAS_H;
    int max_x = img->w - 1, max_y = img->h - 1;
    size_t row_stride = (size_t)img->w * 4u;
    int dy, dx;

    for (dy = iy0; dy < iy1; dy++) {
        float ry = (float)dy + 0.5f - cy;
        uint8_t *dp = dst + ((size_t)dy * ATRI_CANVAS_W + (size_t)ix0) * 4u;
        for (dx = ix0; dx < ix1; dx++, dp += 4) {
            float rx = (float)dx + 0.5f - cx;
            float lx = rx * cs - ry * sn;
            float ly = rx * sn + ry * cs;
            if (lx < -hw || lx > hw || ly < -hh || ly > hh) continue;
            float sx = (lx + hw) * inv_sx - 0.5f;
            float sy = (ly + hh) * inv_sy - 0.5f;
            if (sx < 0.0f) sx = 0.0f; else if (sx > (float)max_x) sx = (float)max_x;
            if (sy < 0.0f) sy = 0.0f; else if (sy > (float)max_y) sy = (float)max_y;
            int x0 = (int)sx, y0 = (int)sy;
            int x1 = x0 < max_x ? x0 + 1 : x0;
            int y1 = y0 < max_y ? y0 + 1 : y0;
            uint32_t fx8 = (uint32_t)((sx - (float)x0) * 256.0f + 0.5f);
            uint32_t fy8 = (uint32_t)((sy - (float)y0) * 256.0f + 0.5f);
            uint32_t ifx8 = 256u - fx8, ify8 = 256u - fy8;
            uint32_t w00 = ifx8 * ify8, w10 = fx8 * ify8, w01 = ifx8 * fy8, w11 = fx8 * fy8;
            const uint8_t *p00 = img->rgba + (size_t)y0 * row_stride + (size_t)x0 * 4u;
            const uint8_t *p10 = img->rgba + (size_t)y0 * row_stride + (size_t)x1 * 4u;
            const uint8_t *p01 = img->rgba + (size_t)y1 * row_stride + (size_t)x0 * 4u;
            const uint8_t *p11 = img->rgba + (size_t)y1 * row_stride + (size_t)x1 * 4u;
            uint8_t sp[4];
            sp[3] = force_opaque ? 255 : (uint8_t)((p00[3]*w00 + p10[3]*w10 + p01[3]*w01 + p11[3]*w11 + 32768u) >> 16);
            if (sp[3] == 0) continue;
            sp[0] = (uint8_t)((p00[0]*w00 + p10[0]*w10 + p01[0]*w01 + p11[0]*w11 + 32768u) >> 16);
            sp[1] = (uint8_t)((p00[1]*w00 + p10[1]*w10 + p01[1]*w01 + p11[1]*w11 + 32768u) >> 16);
            sp[2] = (uint8_t)((p00[2]*w00 + p10[2]*w10 + p01[2]*w01 + p11[2]*w11 + 32768u) >> 16);
            uint32_t mop = op;
            if (mask && mask->active) {
                uint32_t ma = sample_mask_alpha(mask, dx, dy);
                if (ma == 0) continue;
                mop = (mop * ma + 127u) / 255u;
                if (mop == 0) continue;
            }
            if (mop >= 255) blend_pixel(dp, sp);
            else blend_pixel_op(dp, sp, mop);
        }
    }
}

static void blit_layer_transformed_masked(uint8_t *dst, const atri_img_entry_t *img,
                                          int orig_w, int orig_h,
                                          int pc_w, int pc_h,
                                          const atri_transform_t *xf,
                                          uint32_t op, int force_opaque,
                                          const atri_mask_ctx_t *mask) {
    if (xf->rotate < -0.05f || xf->rotate > 0.05f) {
        blit_layer_transformed_rotated(dst, img, orig_w, orig_h, pc_w, pc_h, xf, op, force_opaque, mask);
        return;
    }
    float fpc_w = pc_w > 0 ? (float)pc_w : (float)ATRI_PC_W_DEFAULT;
    float fpc_h = pc_h > 0 ? (float)pc_h : (float)ATRI_PC_H_DEFAULT;
    float forig_w = orig_w > 0 ? (float)orig_w : fpc_w;
    float forig_h = orig_h > 0 ? (float)orig_h : fpc_h;
    float scale = (float)ATRI_CANVAS_W / fpc_w;
    float zx = xf->zoom_x * 0.01f;
    float zy = xf->zoom_y * 0.01f;
    float disp_w, disp_h, cx, cy, dst_x0, dst_y0, dst_x1, dst_y1;
    int ix0, iy0, ix1, iy1;
    float dsx, dsy, sx_start, sy_start;
    int32_t sx_start_fp, dsx_fp, sy_fp, dsy_fp;
    int max_x, max_y;
    int32_t max_x_fp, max_y_fp;
    int dy, dx;
    size_t row_stride;

    if (op == 0 || img->w <= 0 || img->h <= 0) return;
    if (zx < 0.001f) zx = 0.001f;
    if (zy < 0.001f) zy = 0.001f;

    disp_w = forig_w * zx * scale;
    disp_h = forig_h * zy * scale;
    if (disp_w < 1.0f || disp_h < 1.0f) return;

    cx = (float)ATRI_CANVAS_W * 0.5f + (ATRI_TRANSFORM_SIGN_X * xf->x) * scale;
    cy = (float)ATRI_CANVAS_H * 0.5f + (ATRI_TRANSFORM_SIGN_Y * xf->y) * scale;
    dst_x0 = cx - disp_w * 0.5f;
    dst_y0 = cy - disp_h * 0.5f;
    dst_x1 = dst_x0 + disp_w;
    dst_y1 = dst_y0 + disp_h;

    /* Exact pixel centers inside [dst_x0, dst_x1) x [dst_y0, dst_y1) */
    ix0 = ceil_i(dst_x0 - 0.5f);
    ix1 = ceil_i(dst_x1 - 0.5f);
    iy0 = ceil_i(dst_y0 - 0.5f);
    iy1 = ceil_i(dst_y1 - 0.5f);
    if (ix0 < 0) ix0 = 0;
    if (iy0 < 0) iy0 = 0;
    if (ix1 > ATRI_CANVAS_W) ix1 = ATRI_CANVAS_W;
    if (iy1 > ATRI_CANVAS_H) iy1 = ATRI_CANVAS_H;
    if (ix0 >= ix1 || iy0 >= iy1) return;

    dsx = (float)img->w / disp_w;
    dsy = (float)img->h / disp_h;
    sx_start = ((float)ix0 + 0.5f - dst_x0) * dsx - 0.5f;
    sy_start = ((float)iy0 + 0.5f - dst_y0) * dsy - 0.5f;

    sx_start_fp = (int32_t)(sx_start * 65536.0f);
    dsx_fp      = (int32_t)(dsx * 65536.0f);
    sy_fp       = (int32_t)(sy_start * 65536.0f);
    dsy_fp      = (int32_t)(dsy * 65536.0f);

    max_x = img->w - 1;
    max_y = img->h - 1;
    max_x_fp = max_x << 16;
    max_y_fp = max_y << 16;
    row_stride = (size_t)img->w * 4u;

    for (dy = iy0; dy < iy1; dy++, sy_fp += dsy_fp) {
        int32_t sy_c = sy_fp;
        int y0, y1;
        uint32_t fy8, ify8;
        const uint8_t *srow0, *srow1;
        uint8_t *dp;
        int32_t sx_fp = sx_start_fp;

        if (sy_c < 0) sy_c = 0;
        else if (sy_c > max_y_fp) sy_c = max_y_fp;
        y0 = sy_c >> 16;
        y1 = (y0 < max_y) ? (y0 + 1) : y0;
        fy8 = (uint32_t)((sy_c >> 8) & 0xFF);
        ify8 = 256u - fy8;

        srow0 = img->rgba + (size_t)y0 * row_stride;
        srow1 = img->rgba + (size_t)y1 * row_stride;
        dp = dst + ((size_t)dy * ATRI_CANVAS_W + (size_t)ix0) * 4u;

        if (force_opaque && op >= 255 && (!mask || !mask->active)) {
            for (dx = ix0; dx < ix1; dx++, sx_fp += dsx_fp, dp += 4) {
                int32_t sx_c = sx_fp;
                int x0, x1;
                uint32_t fx8, ifx8, w00, w10, w01, w11;
                const uint8_t *p00, *p10, *p01, *p11;

                if (sx_c < 0) sx_c = 0;
                else if (sx_c > max_x_fp) sx_c = max_x_fp;
                x0 = sx_c >> 16;
                x1 = (x0 < max_x) ? (x0 + 1) : x0;
                fx8 = (uint32_t)((sx_c >> 8) & 0xFF);
                ifx8 = 256u - fx8;

                w00 = ifx8 * ify8;
                w10 = fx8  * ify8;
                w01 = ifx8 * fy8;
                w11 = fx8  * fy8;

                p00 = srow0 + (size_t)x0 * 4u;
                p10 = srow0 + (size_t)x1 * 4u;
                p01 = srow1 + (size_t)x0 * 4u;
                p11 = srow1 + (size_t)x1 * 4u;

                dp[0] = (uint8_t)((p00[0] * w00 + p10[0] * w10 + p01[0] * w01 + p11[0] * w11 + 32768u) >> 16);
                dp[1] = (uint8_t)((p00[1] * w00 + p10[1] * w10 + p01[1] * w01 + p11[1] * w11 + 32768u) >> 16);
                dp[2] = (uint8_t)((p00[2] * w00 + p10[2] * w10 + p01[2] * w01 + p11[2] * w11 + 32768u) >> 16);
                dp[3] = 255;
            }
        } else {
            for (dx = ix0; dx < ix1; dx++, sx_fp += dsx_fp, dp += 4) {
                int32_t sx_c = sx_fp;
                int x0, x1;
                uint32_t fx8, ifx8, w00, w10, w01, w11;
                const uint8_t *p00, *p10, *p01, *p11;
                uint8_t sp[4];

                if (sx_c < 0) sx_c = 0;
                else if (sx_c > max_x_fp) sx_c = max_x_fp;
                x0 = sx_c >> 16;
                x1 = (x0 < max_x) ? (x0 + 1) : x0;
                fx8 = (uint32_t)((sx_c >> 8) & 0xFF);
                ifx8 = 256u - fx8;

                w00 = ifx8 * ify8;
                w10 = fx8  * ify8;
                w01 = ifx8 * fy8;
                w11 = fx8  * fy8;

                p00 = srow0 + (size_t)x0 * 4u;
                p10 = srow0 + (size_t)x1 * 4u;
                p01 = srow1 + (size_t)x0 * 4u;
                p11 = srow1 + (size_t)x1 * 4u;

                sp[3] = (uint8_t)((p00[3] * w00 + p10[3] * w10 + p01[3] * w01 + p11[3] * w11 + 32768u) >> 16);
                if (sp[3] == 0) continue;
                sp[0] = (uint8_t)((p00[0] * w00 + p10[0] * w10 + p01[0] * w01 + p11[0] * w11 + 32768u) >> 16);
                sp[1] = (uint8_t)((p00[1] * w00 + p10[1] * w10 + p01[1] * w01 + p11[1] * w11 + 32768u) >> 16);
                sp[2] = (uint8_t)((p00[2] * w00 + p10[2] * w10 + p01[2] * w01 + p11[2] * w11 + 32768u) >> 16);
                if (op >= 255 && (!mask || !mask->active)) {
                    blend_pixel(dp, sp);
                } else {
                    uint32_t mop = op;
                    if (mask && mask->active) {
                        uint32_t ma = sample_mask_alpha(mask, dx, dy);
                        if (ma == 0) continue;
                        mop = (mop * ma + 127u) / 255u;
                        if (mop == 0) continue;
                    }
                    blend_pixel_op(dp, sp, mop);
                }
            }
        }
    }
}

static void blit_layer_transformed(uint8_t *dst, const atri_img_entry_t *img,
                                   int orig_w, int orig_h,
                                   int pc_w, int pc_h,
                                   const atri_transform_t *xf,
                                   uint32_t op, int force_opaque) {
    blit_layer_transformed_masked(dst, img, orig_w, orig_h, pc_w, pc_h, xf, op, force_opaque, NULL);
}

static void blit_fg_sprite_masked_ex(uint8_t *dst, const atri_img_entry_t *img,
                                     float anchor_px, float anchor_py, float ax, float ay,
                                     float zoom, uint32_t op, float rotate_deg,
                                     const atri_mask_ctx_t *mask) {
    float scale = zoom / 100.0f;
    if (op == 0 || !img || img->w <= 0 || img->h <= 0) return;
    if (scale < 0.05f) scale = 0.05f;
    if (scale > 20.0f) scale = 20.0f;

    float fdw = (float)img->w * scale;
    float fdh = (float)img->h * scale;
    if (fdw < 1.0f || fdh < 1.0f) return;

    if (rotate_deg < -0.05f || rotate_deg > 0.05f) {
        float rad = rotate_deg * (3.14159265358979f / 180.0f);
        float cs = cosf(-rad);
        float sn = sinf(-rad);
        float inv_scale = 1.0f / scale;
        float lx_min = -fdw * ax, lx_max = fdw * (1.0f - ax);
        float ly_min = -fdh * ay, ly_max = fdh * (1.0f - ay);
        float max_rx = fmaxf(fabsf(lx_min), fabsf(lx_max));
        float max_ry = fmaxf(fabsf(ly_min), fabsf(ly_max));
        float ext_x = fabsf(max_rx * cs) + fabsf(max_ry * sn) + 2.0f;
        float ext_y = fabsf(max_rx * sn) + fabsf(max_ry * cs) + 2.0f;
        int cx0 = (int)(anchor_px - ext_x), cy0 = (int)(anchor_py - ext_y);
        int cx1 = (int)(anchor_px + ext_x + 1.0f), cy1 = (int)(anchor_py + ext_y + 1.0f);
        if (cx0 < 0) cx0 = 0; if (cy0 < 0) cy0 = 0;
        if (cx1 > ATRI_CANVAS_W) cx1 = ATRI_CANVAS_W;
        if (cy1 > ATRI_CANVAS_H) cy1 = ATRI_CANVAS_H;
        int sw_max = img->w - 1, sh_max = img->h - 1;
        int cy, cx;
        for (cy = cy0; cy < cy1; cy++) {
            float ry = (float)cy + 0.5f - anchor_py;
            uint8_t *drow = dst + (size_t)cy * ATRI_CANVAS_W * 4u;
            for (cx = cx0; cx < cx1; cx++) {
                float rx = (float)cx + 0.5f - anchor_px;
                float lx = rx * cs - ry * sn;
                float ly = rx * sn + ry * cs;
                if (lx < lx_min || lx > lx_max || ly < ly_min || ly > ly_max) continue;
                float sx = (lx - lx_min) * inv_scale - 0.5f;
                float sy = (ly - ly_min) * inv_scale - 0.5f;
                if (sx < 0.0f) sx = 0.0f; else if (sx > (float)sw_max) sx = (float)sw_max;
                if (sy < 0.0f) sy = 0.0f; else if (sy > (float)sh_max) sy = (float)sh_max;
                int x0 = (int)sx, y0 = (int)sy;
                int x1 = x0 < sw_max ? x0 + 1 : x0;
                int y1 = y0 < sh_max ? y0 + 1 : y0;
                uint32_t fx = (uint32_t)((sx - (float)x0) * 256.0f + 0.5f);
                uint32_t fy = (uint32_t)((sy - (float)y0) * 256.0f + 0.5f);
                uint32_t ifx = 256u - fx, ify = 256u - fy;
                const uint8_t *p00 = img->rgba + ((size_t)y0 * img->w + (size_t)x0) * 4u;
                const uint8_t *p01 = img->rgba + ((size_t)y0 * img->w + (size_t)x1) * 4u;
                const uint8_t *p10 = img->rgba + ((size_t)y1 * img->w + (size_t)x0) * 4u;
                const uint8_t *p11 = img->rgba + ((size_t)y1 * img->w + (size_t)x1) * 4u;
                uint32_t wa00 = ifx*ify*p00[3], wa01 = fx*ify*p01[3], wa10 = ifx*fy*p10[3], wa11 = fx*fy*p11[3];
                uint32_t a_sum = wa00 + wa01 + wa10 + wa11;
                if (a_sum < 65536u) continue;
                uint32_t sa = (a_sum + 32768u) >> 16;
                if (sa > 255) sa = 255;
                uint32_t sr = (wa00*p00[0] + wa01*p01[0] + wa10*p10[0] + wa11*p11[0] + (a_sum >> 1)) / a_sum;
                uint32_t sg = (wa00*p00[1] + wa01*p01[1] + wa10*p10[1] + wa11*p11[1] + (a_sum >> 1)) / a_sum;
                uint32_t sb = (wa00*p00[2] + wa01*p01[2] + wa10*p10[2] + wa11*p11[2] + (a_sum >> 1)) / a_sum;
                uint8_t spx[4] = { (uint8_t)sr, (uint8_t)sg, (uint8_t)sb, (uint8_t)sa };
                uint32_t mop = op;
                if (mask && mask->active) {
                    uint32_t ma = sample_mask_alpha(mask, cx, cy);
                    if (ma == 0) continue;
                    mop = (mop * ma + 127u) / 255u;
                    if (mop == 0) continue;
                }
                if (mop >= 255) blend_pixel(drow + (size_t)cx * 4u, spx);
                else blend_pixel_op(drow + (size_t)cx * 4u, spx, mop);
            }
        }
        return;
    }

    float x0f = anchor_px - fdw * ax;
    float y0f = anchor_py - fdh * ay;
    int cx0 = (int)x0f;
    int cy0 = (int)y0f;
    int cx1 = (int)(x0f + fdw + 1.0f);
    int cy1 = (int)(y0f + fdh + 1.0f);
    if (cx0 < 0) cx0 = 0;
    if (cy0 < 0) cy0 = 0;
    if (cx1 > ATRI_CANVAS_W) cx1 = ATRI_CANVAS_W;
    if (cy1 > ATRI_CANVAS_H) cy1 = ATRI_CANVAS_H;
    if (cx0 >= cx1 || cy0 >= cy1) return;

    float inv_scale = 1.0f / scale;
    int dsx_fp = (int)(inv_scale * 65536.0f);
    int sw_max = img->w - 1;
    int sh_max = img->h - 1;

    int cy, cx;
    for (cy = cy0; cy < cy1; cy++) {
        float syf = ((float)cy + 0.5f - y0f) * inv_scale - 0.5f;
        if (syf < -0.5f || syf > (float)img->h - 0.5f) continue;
        if (syf < 0.0f) syf = 0.0f;
        if (syf > (float)sh_max) syf = (float)sh_max;
        int y_i = (int)syf;
        int y_next = (y_i < sh_max) ? (y_i + 1) : y_i;
        int fy = (int)((syf - (float)y_i) * 256.0f + 0.5f);
        int ify = 256 - fy;

        const uint8_t *row0 = img->rgba + (size_t)y_i * img->w * 4u;
        const uint8_t *row1 = img->rgba + (size_t)y_next * img->w * 4u;
        uint8_t *drow = dst + (size_t)cy * ATRI_CANVAS_W * 4u;

        float sx_start = ((float)cx0 + 0.5f - x0f) * inv_scale - 0.5f;
        int sx_fp = (int)(sx_start * 65536.0f);
        for (cx = cx0; cx < cx1; cx++, sx_fp += dsx_fp) {
            int x_i = sx_fp >> 16;
            if (x_i < -1 || x_i >= img->w) continue;
            int fx;
            int x_next;
            if (x_i < 0) {
                x_i = 0;
                x_next = 0;
                fx = 0;
            } else if (x_i >= sw_max) {
                x_i = sw_max;
                x_next = sw_max;
                fx = 0;
            } else {
                x_next = x_i + 1;
                fx = (sx_fp >> 8) & 0xFF;
            }
            int ifx = 256 - fx;

            const uint8_t *p00 = row0 + (size_t)x_i * 4u;
            const uint8_t *p01 = row0 + (size_t)x_next * 4u;
            const uint8_t *p10 = row1 + (size_t)x_i * 4u;
            const uint8_t *p11 = row1 + (size_t)x_next * 4u;

            uint32_t a00 = p00[3], a01 = p01[3], a10 = p10[3], a11 = p11[3];
            uint32_t w00 = (uint32_t)(ifx * ify);
            uint32_t w01 = (uint32_t)(fx * ify);
            uint32_t w10 = (uint32_t)(ifx * fy);
            uint32_t w11 = (uint32_t)(fx * fy);

            uint32_t wa00 = w00 * a00, wa01 = w01 * a01, wa10 = w10 * a10, wa11 = w11 * a11;
            uint32_t a_sum = wa00 + wa01 + wa10 + wa11;
            if (a_sum < 65536u) continue;
            uint32_t sa = (a_sum + 32768u) >> 16;
            if (sa == 0) continue;
            if (sa > 255) sa = 255;

            uint32_t sr = (wa00 * p00[0] + wa01 * p01[0] + wa10 * p10[0] + wa11 * p11[0] + (a_sum >> 1)) / a_sum;
            uint32_t sg = (wa00 * p00[1] + wa01 * p01[1] + wa10 * p10[1] + wa11 * p11[1] + (a_sum >> 1)) / a_sum;
            uint32_t sb = (wa00 * p00[2] + wa01 * p01[2] + wa10 * p10[2] + wa11 * p11[2] + (a_sum >> 1)) / a_sum;
            uint8_t spx[4] = { (uint8_t)sr, (uint8_t)sg, (uint8_t)sb, (uint8_t)sa };
            uint32_t mop = op;
            if (mask && mask->active) {
                uint32_t ma = sample_mask_alpha(mask, cx, cy);
                if (ma == 0) continue;
                mop = (mop * ma + 127u) / 255u;
                if (mop == 0) continue;
            }
            if (mop >= 255) blend_pixel(drow + (size_t)cx * 4u, spx);
            else blend_pixel_op(drow + (size_t)cx * 4u, spx, mop);
        }
    }
}

static void draw_effect_slot(atri_gfx_t *g, const atri_effect_slot_t *e) {
    atri_img_entry_t *img = load_image_filtered_cached(g, e->file, &e->filter);
    if (!img) return;
    {
        float eff_op = clamp_opacity(e->opacity + e->osc.dopacity);
        uint32_t op = (uint32_t)(eff_op * 255.0f + 0.5f);
        const atri_bg_meta_t *meta = find_bg_meta(g, e->file);
        const atri_effect_slot_t *link_ef = find_active_effect_by_name(g, e->link);
        atri_mask_ctx_t mctx;
        atri_transform_t xf = e->xform;
        xf.x += e->osc.dx;
        xf.y += e->osc.dy;
        xf.zoom_x += e->osc.dzoom_x;
        xf.zoom_y += e->osc.dzoom_y;
        xf.rotate += e->osc.drotate;
        if (link_ef) {
            xf.x += link_ef->xform.x + link_ef->osc.dx;
            xf.y += link_ef->xform.y + link_ef->osc.dy;
        }
        setup_mask_ctx(g, e->clip_file, e->clip_mode, link_ef, &mctx);
        if (op > 0) {
            if (!meta && is_default_xform(&xf) && !mctx.active) {
                blit_stretch_alpha_op(g->fb, img, op);
            } else {
                int ow = meta ? meta->orig_w : g->bg_meta_pc_w;
                int oh = meta ? meta->orig_h : g->bg_meta_pc_h;
                blit_layer_transformed_masked(g->fb, img, ow, oh,
                                              g->bg_meta_pc_w, g->bg_meta_pc_h,
                                              &xf, op, 0, mctx.active ? &mctx : NULL);
            }
        }
    }
}

void atri_gfx_compose(atri_gfx_t *g) {
    int i, j;
    int fg_idx[ATRI_MAX_FG], fg_n = 0;
    int linked_fg_idx[ATRI_MAX_FG], linked_fg_n = 0;
    int bg_ef_idx[ATRI_MAX_EFFECTS], bg_ef_n = 0;
    int ef_idx[ATRI_MAX_EFFECTS], ef_n = 0;
    float fpc_w = g->bg_meta_pc_w > 0 ? (float)g->bg_meta_pc_w : (float)ATRI_PC_W_DEFAULT;
    float fpc_h = g->bg_meta_pc_h > 0 ? (float)g->bg_meta_pc_h : (float)ATRI_PC_H_DEFAULT;
    float scale_x = (float)ATRI_CANVAS_W / fpc_w;
    float scale_y = (float)ATRI_CANVAS_H / fpc_h;

    /* 1. Clear to opaque black */
    {
        size_t n = (size_t)ATRI_CANVAS_W * ATRI_CANVAS_H;
        uint32_t *p = (uint32_t *)g->fb;
        for (size_t k = 0; k < n; k++) p[k] = 0xFF000000U;
    }

    /* 2. Background */
    if (g->has_bg && g->bg_file[0]) {
        atri_img_entry_t *bg = load_image_filtered_cached(g, g->bg_file, &g->bg_filter);
        if (bg) {
            float eff_op = clamp_opacity(g->bg_opacity + g->bg_osc.dopacity);
            uint32_t op = (uint32_t)(eff_op * 255.0f + 0.5f);
            atri_transform_t bxf = g->bg_xform;
            bxf.x += g->bg_osc.dx;
            bxf.y += g->bg_osc.dy;
            bxf.zoom_x += g->bg_osc.dzoom_x;
            bxf.zoom_y += g->bg_osc.dzoom_y;
            bxf.rotate += g->bg_osc.drotate;
            const atri_bg_meta_t *meta = find_bg_meta(g, g->bg_file);
            if (op > 0) {
                if (!meta && is_default_xform(&bxf)) {
                    if (op >= 255) {
                        blit_stretch_opaque(g->fb, bg);
                    } else {
                        blit_stretch_alpha_op(g->fb, bg, op);
                    }
                } else {
                    int ow = meta ? meta->orig_w : g->bg_meta_pc_w;
                    int oh = meta ? meta->orig_h : g->bg_meta_pc_h;
                    blit_layer_transformed(g->fb, bg, ow, oh,
                                           g->bg_meta_pc_w, g->bg_meta_pc_h,
                                           &bxf, op, op >= 255 ? 1 : 0);
                }
            }
        }
    }

    /* Partition active effect layers into stage layers (bg2/bg3/bg4 -> drawn BEFORE fg) and overlays (ev* -> drawn AFTER fg) */
    for (i = 0; i < ATRI_MAX_EFFECTS; i++) {
        if (!g->effects[i].active || !g->effects[i].file[0]) continue;
        if (strncmp(g->effects[i].layer, "bg", 2) == 0) {
            bg_ef_idx[bg_ef_n++] = i;
        } else {
            ef_idx[ef_n++] = i;
        }
    }
    for (i = 0; i < bg_ef_n - 1; i++) {
        for (j = i + 1; j < bg_ef_n; j++) {
            if (g->effects[bg_ef_idx[j]].order < g->effects[bg_ef_idx[i]].order) {
                int tmp = bg_ef_idx[i];
                bg_ef_idx[i] = bg_ef_idx[j];
                bg_ef_idx[j] = tmp;
            }
        }
    }
    for (i = 0; i < ef_n - 1; i++) {
        for (j = i + 1; j < ef_n; j++) {
            if (g->effects[ef_idx[j]].order < g->effects[ef_idx[i]].order) {
                int tmp = ef_idx[i];
                ef_idx[i] = ef_idx[j];
                ef_idx[j] = tmp;
            }
        }
    }

    /* 2b. Stage effect layers (bg2, bg3, bg4) behind foreground sprites */
    for (i = 0; i < bg_ef_n; i++) {
        draw_effect_slot(g, &g->effects[bg_ef_idx[i]]);
    }

    /* Partition active FG sprites into unlinked (drawn before overlay effects) and linked (drawn after overlay effects, e.g. waku) */
    for (i = 0; i < ATRI_MAX_FG; i++) {
        if (!g->fg[i].active || !g->fg[i].file[0]) continue;
        if (g->fg[i].link[0]) {
            linked_fg_idx[linked_fg_n++] = i;
        } else {
            fg_idx[fg_n++] = i;
        }
    }
    for (i = 0; i < fg_n - 1; i++) {
        for (j = i + 1; j < fg_n; j++) {
            const atri_fg_slot_t *a = &g->fg[fg_idx[i]];
            const atri_fg_slot_t *b = &g->fg[fg_idx[j]];
            if (b->z > a->z || (b->z == a->z && b->order < a->order)) {
                int tmp = fg_idx[i];
                fg_idx[i] = fg_idx[j];
                fg_idx[j] = tmp;
            }
        }
    }
    /* 3a. Unlinked foreground sprites */
    for (i = 0; i < fg_n; i++) {
        const atri_fg_slot_t *s = &g->fg[fg_idx[i]];
        float eff_op = clamp_opacity(s->opacity + s->osc.dopacity);
        uint32_t op = (uint32_t)(eff_op * 255.0f + 0.5f);
        if (op == 0) continue;
        atri_img_entry_t *img = load_image_filtered_cached(g, s->file, &s->filter);
        if (img) {
            float ax = 0.5f, ay = 1.0f;
            atri_mask_ctx_t mctx;
            get_fg_anchor(g, s->file, &ax, &ay);
            setup_mask_ctx(g, s->clip_file, s->clip_mode, NULL, &mctx);
            blit_fg_sprite_masked_ex(g->fb, img,
                                     s->x + s->osc.dx, s->y + s->osc.dy, ax, ay,
                                     s->zoom + s->osc.dzoom_x, op,
                                     s->rotate + s->osc.drotate,
                                     mctx.active ? &mctx : NULL);
        }
    }

    /* 4. Overlay effect layers (ev, ev1..ev5, cutin, etc.) sorted by order ascending */
    for (i = 0; i < ef_n; i++) {
        draw_effect_slot(g, &g->effects[ef_idx[i]]);
    }

    /* 3b. Linked foreground sprites (drawn AFTER effect pass so e.g. Minamo sits on top of waku.png) */
    for (i = 0; i < linked_fg_n - 1; i++) {
        for (j = i + 1; j < linked_fg_n; j++) {
            const atri_fg_slot_t *a = &g->fg[linked_fg_idx[i]];
            const atri_fg_slot_t *b = &g->fg[linked_fg_idx[j]];
            if (b->z > a->z || (b->z == a->z && b->order < a->order)) {
                int tmp = linked_fg_idx[i];
                linked_fg_idx[i] = linked_fg_idx[j];
                linked_fg_idx[j] = tmp;
            }
        }
    }
    for (i = 0; i < linked_fg_n; i++) {
        const atri_fg_slot_t *s = &g->fg[linked_fg_idx[i]];
        const atri_effect_slot_t *link_ef = find_active_effect_by_name(g, s->link);
        float eff_op = clamp_opacity(s->opacity + s->osc.dopacity);
        uint32_t op = (uint32_t)(eff_op * 255.0f + 0.5f);
        atri_img_entry_t *img;
        if (!link_ef || op == 0) continue; /* skip orphaned linked sprite when frame is absent */
        img = load_image_filtered_cached(g, s->file, &s->filter);
        if (img) {
            float ax = 0.5f, ay = 1.0f;
            atri_mask_ctx_t mctx;
            float lfx = link_ef->xform.x + link_ef->osc.dx;
            float lfy = link_ef->xform.y + link_ef->osc.dy;
            float ox = ATRI_TRANSFORM_SIGN_X * lfx * scale_x;
            float oy = ATRI_TRANSFORM_SIGN_Y * lfy * scale_y;
            get_fg_anchor(g, s->file, &ax, &ay);
            setup_mask_ctx(g, s->clip_file, s->clip_mode, link_ef, &mctx);
            blit_fg_sprite_masked_ex(g->fb, img,
                                     s->x + s->osc.dx + ox, s->y + s->osc.dy + oy, ax, ay,
                                     s->zoom + s->osc.dzoom_x, op,
                                     s->rotate + s->osc.drotate,
                                     mctx.active ? &mctx : NULL);
        }
    }

    g->dirty = 0;
}

void atri_gfx_blend_fade(atri_gfx_t *g, int alpha) {
    size_t i, n = (size_t)ATRI_CANVAS_W * ATRI_CANVAS_H * 4u;
    if (alpha <= 0) {
        memcpy(g->blend_fb, g->prev_fb, n);
        return;
    }
    if (alpha >= 255) {
        memcpy(g->blend_fb, g->fb, n);
        return;
    }
    {
        uint32_t a = (uint32_t)alpha;
        uint32_t inv = 255 - a;
        for (i = 0; i < n; i += 4) {
            g->blend_fb[i + 0] = (uint8_t)((g->prev_fb[i + 0] * inv + g->fb[i + 0] * a + 127) / 255);
            g->blend_fb[i + 1] = (uint8_t)((g->prev_fb[i + 1] * inv + g->fb[i + 1] * a + 127) / 255);
            g->blend_fb[i + 2] = (uint8_t)((g->prev_fb[i + 2] * inv + g->fb[i + 2] * a + 127) / 255);
            g->blend_fb[i + 3] = 255;
        }
    }
}

int atri_gfx_fg_count(const atri_gfx_t *g) {
    int i, c = 0;
    for (i = 0; i < ATRI_MAX_FG; i++) if (g->fg[i].active) c++;
    return c;
}

int atri_gfx_effect_count(const atri_gfx_t *g) {
    int i, c = 0;
    for (i = 0; i < ATRI_MAX_EFFECTS; i++) if (g->effects[i].active) c++;
    return c;
}

int atri_gfx_cache_count(const atri_gfx_t *g) {
    int i, c = 0;
    for (i = 0; i < ATRI_CACHE_SLOTS; i++) if (g->cache[i].rgba) c++;
    return c;
}
