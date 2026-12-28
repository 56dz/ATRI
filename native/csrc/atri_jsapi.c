#define _GNU_SOURCE 1

#include <jquick_config.h>
#include <jsmodules/JSCModuleExtension.h>
#include <quickjs/quickjs.h>

#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;

#include "atri_audio.h"
#include "atri_gfx.h"
#include "atri_kms.h"

#define ATRI_VERSION    "1.4.0"
#define ATRI_BUILD_DATE "2026-12-27"
#define ATRI_CMD_CAP    64

static char *g_movie_min_env[] = {
    (char *)"PATH=/usr/bin:/bin:/sbin:/usr/sbin",
    (char *)"LD_LIBRARY_PATH=/usr/lib:/lib",
    (char *)"HOME=/tmp",
    NULL
};

/* ---------------- Time helper ---------------- */
static int64_t now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000LL);
}

/* ---------------- Render Worker Command Queue ---------------- */
typedef enum {
    CMD_NONE = 0,
    CMD_SET_BASE,
    CMD_SET_BG,
    CMD_SET_BG_XFORM,
    CMD_SET_BG_FILTER,
    CMD_CLEAR_BG,
    CMD_SET_EFFECT,
    CMD_SET_EFFECT_XFORM,
    CMD_SET_EFFECT_FILTER,
    CMD_SET_EFFECT_CLIP,
    CMD_CLEAR_EFFECTS,
    CMD_SET_FG,
    CMD_SET_FG_XFORM,
    CMD_SET_FG_FILTER,
    CMD_SET_FG_CLIP,
    CMD_CLEAR_FG,
    CMD_CLEAR_ALL_FG,
    CMD_ADD_ANIM,
    CMD_CLEAR_ANIMS,
    CMD_RENDER,
    CMD_QUAKE,
    CMD_HIDE_PLANE,
    CMD_SHOW_PLANE,
    CMD_CLOSE_PLANE
} cmd_type_t;

typedef struct {
    cmd_type_t type;
    char s1[ATRI_PATH_MAX];
    char s2[32];
    char s3[32];
    int i1, i2, i3, i4, i5, i6, i7, i8, i9;
    float f1, f2, f3, f4, f5, f6, f7;
} render_cmd_t;

typedef struct {
    int inited;
    int running;
    pthread_t render_thread;
    pthread_mutex_t lock;
    pthread_cond_t cond;

    render_cmd_t q[ATRI_CMD_CAP];
    int q_head;
    int q_tail;
    int q_count;

    char base_dir[ATRI_PATH_MAX];    /* sharedDir */
    char chapter_dir[ATRI_PATH_MAX]; /* chapterDir (voice/) */
    atri_gfx_t gfx;
    atri_kms_t kms;
    atri_audio_t audio;

    /* Synchronous KMS close handshake (for movie handoff) */
    uint32_t plane_close_req_seq;
    uint32_t plane_close_done_seq;

    /* Hardware video playback state (gst-launch-1.0 subprocess) */
    pthread_mutex_t movie_lock;
    pid_t movie_pid;
    int movie_playing;
    char movie_path[ATRI_PATH_MAX * 2];

    /* Snapshot for status() (updated under lock) */
    int plane_active;
    uint32_t plane_id;
    int dst_x, dst_y, dst_w, dst_h;
    uint64_t frames_presented;
    int bg_active;
    int fg_count;
    int effect_count;
    int last_gfx_err;
    char last_gfx_err_msg[128];
    int last_kms_err;
    int fg_meta_count;
    int bg_meta_count;
    int cache_count;
    size_t cache_bytes;
    int anim_active;
} atri_engine_t;

static atri_engine_t g_eng;
static pthread_mutex_t g_init_lock = PTHREAD_MUTEX_INITIALIZER;

static void sync_status_locked(atri_engine_t *e) {
    e->plane_active = e->kms.active;
    e->plane_id = e->kms.plane_id;
    e->dst_x = e->kms.dst_x;
    e->dst_y = e->kms.dst_y;
    e->dst_w = e->kms.dst_w;
    e->dst_h = e->kms.dst_h;
    e->frames_presented = e->kms.frames_presented;
    e->bg_active = e->gfx.has_bg;
    e->fg_count = atri_gfx_fg_count(&e->gfx);
    e->effect_count = atri_gfx_effect_count(&e->gfx);
    e->last_gfx_err = e->gfx.last_err;
    snprintf(e->last_gfx_err_msg, sizeof(e->last_gfx_err_msg), "%s", e->gfx.last_err_msg);
    e->last_kms_err = e->kms.last_err;
    e->fg_meta_count = e->gfx.fg_meta_count;
    e->bg_meta_count = e->gfx.bg_meta_count;
    e->cache_count = atri_gfx_cache_count(&e->gfx);
    e->cache_bytes = e->gfx.cache_bytes;
    e->anim_active = atri_gfx_has_active_anims(&e->gfx);
}

static int enqueue_cmd(atri_engine_t *e, const render_cmd_t *cmd) {
    pthread_mutex_lock(&e->lock);
    if (!e->running) {
        pthread_mutex_unlock(&e->lock);
        return -1;
    }
    if (e->q_count >= ATRI_CMD_CAP) {
        /* Drop oldest non-essential render command */
        e->q_head = (e->q_head + 1) % ATRI_CMD_CAP;
        e->q_count--;
    }
    e->q[e->q_tail] = *cmd;
    e->q_tail = (e->q_tail + 1) % ATRI_CMD_CAP;
    e->q_count++;
    pthread_cond_signal(&e->cond);
    pthread_mutex_unlock(&e->lock);
    return 0;
}

static void *render_worker_main(void *arg) {
    atri_engine_t *e = (atri_engine_t *)arg;
    int fading = 0;
    int64_t fade_start = 0;
    int fade_dur = 200;

    int quaking = 0;
    int64_t quake_start = 0;
    int quake_dur = 0;

    int plane_hidden = 1; /* Lazy open on first render */
    int anim_running = 0;

    for (;;) {
        render_cmd_t cmd;
        int got_cmd = 0;
        int64_t wait_ms = -1;
        int64_t now;

        pthread_mutex_lock(&e->lock);
        while (e->running && e->q_count == 0) {
            if (!plane_hidden && (fading || quaking || anim_running)) {
                struct timespec ts;
                clock_gettime(CLOCK_REALTIME, &ts);
                ts.tv_nsec += 16 * 1000000L;
                if (ts.tv_nsec >= 1000000000L) {
                    ts.tv_sec += 1;
                    ts.tv_nsec -= 1000000000L;
                }
                pthread_cond_timedwait(&e->cond, &e->lock, &ts);
                break;
            }
            pthread_cond_wait(&e->cond, &e->lock);
        }

        if (!e->running && e->q_count == 0) {
            pthread_mutex_unlock(&e->lock);
            break;
        }

        if (e->q_count > 0) {
            cmd = e->q[e->q_head];
            e->q_head = (e->q_head + 1) % ATRI_CMD_CAP;
            e->q_count--;
            got_cmd = 1;
        }
        pthread_mutex_unlock(&e->lock);

        now = now_ms();
        (void)wait_ms;

        if (got_cmd) {
            switch (cmd.type) {
                case CMD_SET_BASE:
                    atri_gfx_set_base_dir(&e->gfx, cmd.s1);
                    break;
                case CMD_SET_BG: {
                    int want_fade = cmd.i1 > 0;
                    if (want_fade && !plane_hidden) {
                        memcpy(e->gfx.prev_fb, e->gfx.fb, sizeof(e->gfx.fb));
                    }
                    atri_gfx_set_bg_ex(&e->gfx, cmd.s1, cmd.f1);
                    if (want_fade && !plane_hidden) {
                        atri_gfx_compose(&e->gfx);
                        fading = 1;
                        fade_start = now_ms();
                        fade_dur = cmd.i1;
                        if (fade_dur > 2000) fade_dur = 2000;
                    } else {
                        fading = 0;
                        atri_gfx_compose(&e->gfx);
                        if (plane_hidden) plane_hidden = 0;
                        atri_kms_present(&e->kms, e->gfx.fb, 0, 0);
                    }
                    break;
                }
                case CMD_SET_BG_XFORM:
                    atri_gfx_set_bg_transform(&e->gfx, cmd.f1, cmd.f2, cmd.f3, cmd.f4,
                                              cmd.f5, (unsigned int)cmd.i1 & ~ATRI_XFORM_ROTATE);
                    if ((unsigned int)cmd.i1 & ATRI_XFORM_ROTATE) {
                        atri_gfx_set_bg_rotate(&e->gfx, cmd.f6);
                    }
                    break;
                case CMD_SET_BG_FILTER:
                    atri_gfx_set_bg_filter_ex(&e->gfx, cmd.i1, cmd.i2, cmd.f1, cmd.f2, cmd.f3,
                                              cmd.i6, cmd.i7, cmd.i8, cmd.i9);
                    break;
                case CMD_CLEAR_BG:
                    atri_gfx_clear_bg(&e->gfx);
                    break;
                case CMD_SET_EFFECT:
                    atri_gfx_set_effect_ex(&e->gfx, cmd.s2, cmd.i1, cmd.s1, cmd.f1);
                    break;
                case CMD_SET_EFFECT_XFORM:
                    atri_gfx_set_effect_transform(&e->gfx, cmd.s2, cmd.f1, cmd.f2, cmd.f3, cmd.f4,
                                                  cmd.f5, (unsigned int)cmd.i1 & ~ATRI_XFORM_ROTATE);
                    if ((unsigned int)cmd.i1 & ATRI_XFORM_ROTATE) {
                        atri_gfx_set_effect_rotate(&e->gfx, cmd.s2, cmd.f6);
                    }
                    break;
                case CMD_SET_EFFECT_FILTER:
                    atri_gfx_set_effect_filter_ex(&e->gfx, cmd.s2, cmd.i1, cmd.i2, cmd.f1, cmd.f2, cmd.f3,
                                                  cmd.i6, cmd.i7, cmd.i8, cmd.i9);
                    break;
                case CMD_SET_EFFECT_CLIP:
                    atri_gfx_set_effect_clip(&e->gfx, cmd.s2, cmd.s3, cmd.s1, cmd.i1);
                    break;
                case CMD_CLEAR_EFFECTS:
                    atri_gfx_clear_effects(&e->gfx);
                    break;
                case CMD_SET_FG:
                    atri_gfx_set_fg_ex(&e->gfx, cmd.s2, cmd.i5, cmd.s1,
                                       (float)cmd.i1, (float)cmd.i2, (float)cmd.i3, cmd.i4,
                                       cmd.i6 ? cmd.f1 : 1.0f, cmd.f2);
                    break;
                case CMD_SET_FG_XFORM:
                    atri_gfx_set_fg_transform(&e->gfx, cmd.s2, cmd.i2,
                                              cmd.f1, cmd.f2, cmd.f3, cmd.f5, cmd.f6,
                                              (unsigned int)cmd.i1);
                    break;
                case CMD_SET_FG_FILTER:
                    atri_gfx_set_fg_filter(&e->gfx, cmd.s2, cmd.i5,
                                           cmd.i1, cmd.i2, cmd.f1, cmd.f2, cmd.f3,
                                           cmd.i6, cmd.i7, cmd.i8, cmd.i9);
                    break;
                case CMD_SET_FG_CLIP:
                    atri_gfx_set_fg_clip(&e->gfx, cmd.s2, cmd.i2, cmd.s3, cmd.s1, cmd.i1);
                    break;
                case CMD_CLEAR_FG:
                    atri_gfx_clear_fg(&e->gfx, cmd.s2, cmd.i1);
                    break;
                case CMD_CLEAR_ALL_FG:
                    atri_gfx_clear_all_fg(&e->gfx);
                    break;
                case CMD_ADD_ANIM:
                    atri_gfx_add_anim_ex(&e->gfx, cmd.s2, cmd.i1, cmd.i6,
                                         cmd.i2, cmd.f1, cmd.f2,
                                         cmd.f6, cmd.i7,
                                         now_ms(), cmd.i3, cmd.i4, cmd.i5);
                    break;
                case CMD_CLEAR_ANIMS:
                    atri_gfx_clear_anims(&e->gfx, cmd.s2);
                    break;
                case CMD_RENDER:
                    fading = 0;
                    plane_hidden = 0;
                    atri_gfx_compose(&e->gfx);
                    atri_kms_present(&e->kms, e->gfx.fb, 0, 0);
                    break;
                case CMD_QUAKE:
                    if (cmd.i1 > 0 && !plane_hidden) {
                        quaking = 1;
                        quake_start = now_ms();
                        quake_dur = cmd.i1 > 3000 ? 3000 : cmd.i1;
                    }
                    break;
                case CMD_HIDE_PLANE:
                    fading = 0;
                    quaking = 0;
                    plane_hidden = 1;
                    atri_kms_hide(&e->kms);
                    break;
                case CMD_SHOW_PLANE:
                    plane_hidden = 0;
                    if (e->gfx.dirty) atri_gfx_compose(&e->gfx);
                    atri_kms_present(&e->kms, e->gfx.fb, 0, 0);
                    break;
                case CMD_CLOSE_PLANE:
                    fading = 0;
                    quaking = 0;
                    plane_hidden = 1;
                    atri_kms_close(&e->kms);
                    pthread_mutex_lock(&e->lock);
                    e->plane_close_done_seq = e->plane_close_req_seq;
                    pthread_cond_broadcast(&e->cond);
                    pthread_mutex_unlock(&e->lock);
                    break;
                default:
                    break;
            }
        }

        /* Step active MoveAction / fade / quake animations */
        anim_running = atri_gfx_has_active_anims(&e->gfx);
        if (!plane_hidden && (fading || quaking || anim_running)) {
            const uint8_t *src = e->gfx.fb;
            int ox = 0, oy = 0;
            int anim_changed = 0;
            now = now_ms();

            if (anim_running) {
                anim_changed = atri_gfx_step_anims(&e->gfx, now);
                if (anim_changed) {
                    atri_gfx_compose(&e->gfx);
                }
                anim_running = atri_gfx_has_active_anims(&e->gfx);
            }

            if (fading) {
                int elapsed = (int)(now - fade_start);
                if (elapsed >= fade_dur) {
                    fading = 0;
                    src = e->gfx.fb;
                } else {
                    int alpha = (elapsed * 255) / (fade_dur > 0 ? fade_dur : 1);
                    atri_gfx_blend_fade(&e->gfx, alpha);
                    src = e->gfx.blend_fb;
                }
            }

            if (quaking) {
                int elapsed = (int)(now - quake_start);
                if (elapsed >= quake_dur) {
                    quaking = 0;
                    ox = 0;
                    oy = 0;
                } else {
                    /* Deterministic damped pseudo-shake without libm sin */
                    int phase = (elapsed / 25) & 7;
                    static const int dx_tbl[8] = { 6, -5, 4, -6, 3, -3, 5, -4 };
                    static const int dy_tbl[8] = { -4, 3, -2, 4, -3, 2, -2, 3 };
                    int scale = 256 - (elapsed * 200) / (quake_dur > 0 ? quake_dur : 1);
                    if (scale < 32) scale = 32;
                    ox = (dx_tbl[phase] * scale) / 256;
                    oy = (dy_tbl[phase] * scale) / 256;
                }
            }

            if (anim_changed || fading || quaking) {
                atri_kms_present(&e->kms, src, ox, oy);
            }
        }

        pthread_mutex_lock(&e->lock);
        sync_status_locked(e);
        pthread_mutex_unlock(&e->lock);
    }

    atri_kms_close(&e->kms);
    atri_gfx_destroy(&e->gfx);
    pthread_mutex_lock(&e->lock);
    sync_status_locked(e);
    pthread_mutex_unlock(&e->lock);
    return NULL;
}

static void engine_ensure_init(void) {
    pthread_mutex_lock(&g_init_lock);
    if (!g_eng.inited) {
        memset(&g_eng, 0, sizeof(g_eng));
        pthread_mutex_init(&g_eng.lock, NULL);
        pthread_mutex_init(&g_eng.movie_lock, NULL);
        pthread_cond_init(&g_eng.cond, NULL);
        atri_kms_init_state(&g_eng.kms);
        atri_gfx_init(&g_eng.gfx);
        atri_audio_init(&g_eng.audio);
        g_eng.inited = 1;
    }
    pthread_mutex_unlock(&g_init_lock);
}

/* Check child process liveness without relying on waitpid (host sets SIGCHLD=SIG_IGN). */
static int pid_is_alive(pid_t pid) {
    char proc_path[64];
    struct stat st;
    if (pid <= 0) return 0;
    snprintf(proc_path, sizeof(proc_path), "/proc/%d", (int)pid);
    if (stat(proc_path, &st) != 0) return 0;
    {
        char spath[80], buf[256];
        FILE *fp;
        snprintf(spath, sizeof(spath), "/proc/%d/stat", (int)pid);
        fp = fopen(spath, "r");
        if (fp) {
            size_t n = fread(buf, 1, sizeof(buf) - 1, fp);
            fclose(fp);
            if (n > 0) {
                char *rp;
                buf[n] = '\0';
                rp = strrchr(buf, ')');
                if (rp && rp[1] == ' ' && (rp[2] == 'Z' || rp[2] == 'X')) return 0;
            }
        }
    }
    if (kill(pid, 0) != 0 && errno == ESRCH) return 0;
    return 1;
}

static void stop_movie_internal(void) {
    pid_t pid;
    int i;
    engine_ensure_init();
    pthread_mutex_lock(&g_eng.movie_lock);
    pid = g_eng.movie_pid;
    if (pid > 0) {
        if (pid_is_alive(pid)) {
            kill(pid, SIGTERM);
            for (i = 0; i < 15; i++) { /* 15 * 20ms = 300ms */
                usleep(20000);
                (void)waitpid(pid, NULL, WNOHANG);
                if (!pid_is_alive(pid)) break;
            }
            if (pid_is_alive(pid)) {
                kill(pid, SIGKILL);
                for (i = 0; i < 10; i++) { /* up to 200ms */
                    usleep(20000);
                    (void)waitpid(pid, NULL, WNOHANG);
                    if (!pid_is_alive(pid)) break;
                }
            }
        } else {
            (void)waitpid(pid, NULL, WNOHANG);
        }
    }
    g_eng.movie_pid = 0;
    g_eng.movie_playing = 0;
    g_eng.movie_path[0] = '\0';
    pthread_mutex_unlock(&g_eng.movie_lock);
}

static int movie_refresh_state(pid_t *out_pid) {
    int playing = 0;
    pid_t pid = 0;
    engine_ensure_init();
    pthread_mutex_lock(&g_eng.movie_lock);
    pid = g_eng.movie_pid;
    if (pid > 0) {
        if (pid_is_alive(pid)) {
            playing = 1;
        } else {
            (void)waitpid(pid, NULL, WNOHANG);
            g_eng.movie_pid = 0;
            g_eng.movie_playing = 0;
            g_eng.movie_path[0] = '\0';
            pid = 0;
        }
    } else {
        g_eng.movie_playing = 0;
    }
    pthread_mutex_unlock(&g_eng.movie_lock);
    if (out_pid) *out_pid = pid;
    return playing;
}

static void close_plane_sync(atri_engine_t *e) {
    uint32_t target;
    struct timespec ts;
    render_cmd_t cmd;

    pthread_mutex_lock(&e->lock);
    if (!e->running) {
        pthread_mutex_unlock(&e->lock);
        atri_kms_close(&e->kms);
        return;
    }
    target = ++e->plane_close_req_seq;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_CLOSE_PLANE;
    if (e->q_count >= ATRI_CMD_CAP) {
        e->q_head = (e->q_head + 1) % ATRI_CMD_CAP;
        e->q_count--;
    }
    e->q[e->q_tail] = cmd;
    e->q_tail = (e->q_tail + 1) % ATRI_CMD_CAP;
    e->q_count++;
    pthread_cond_broadcast(&e->cond);

    clock_gettime(CLOCK_REALTIME, &ts);
    ts.tv_nsec += 500 * 1000000L;
    if (ts.tv_nsec >= 1000000000L) {
        ts.tv_sec += 1;
        ts.tv_nsec -= 1000000000L;
    }
    while (e->running && e->plane_close_done_seq < target) {
        if (pthread_cond_timedwait(&e->cond, &e->lock, &ts) == ETIMEDOUT) break;
    }
    pthread_mutex_unlock(&e->lock);
}

static int engine_start(const char *shared_dir, const char *chapter_dir) {
    engine_ensure_init();
    pthread_mutex_lock(&g_eng.lock);
    if (shared_dir && shared_dir[0]) {
        snprintf(g_eng.base_dir, sizeof(g_eng.base_dir), "%s", shared_dir);
    }
    if (chapter_dir && chapter_dir[0]) {
        snprintf(g_eng.chapter_dir, sizeof(g_eng.chapter_dir), "%s", chapter_dir);
    } else if (g_eng.base_dir[0]) {
        snprintf(g_eng.chapter_dir, sizeof(g_eng.chapter_dir), "%s", g_eng.base_dir);
    }
    if (!g_eng.running) {
        g_eng.q_head = g_eng.q_tail = g_eng.q_count = 0;
        g_eng.running = 1;
        if (pthread_create(&g_eng.render_thread, NULL, render_worker_main, &g_eng) != 0) {
            g_eng.running = 0;
            pthread_mutex_unlock(&g_eng.lock);
            return -errno;
        }
    }
    pthread_mutex_unlock(&g_eng.lock);

    if (shared_dir && shared_dir[0]) {
        render_cmd_t cmd;
        memset(&cmd, 0, sizeof(cmd));
        cmd.type = CMD_SET_BASE;
        snprintf(cmd.s1, sizeof(cmd.s1), "%s", shared_dir);
        enqueue_cmd(&g_eng, &cmd);
    }
    atri_audio_start(&g_eng.audio, g_eng.base_dir);
    atri_audio_set_dirs(&g_eng.audio, g_eng.base_dir, g_eng.chapter_dir);
    return 0;
}

static void engine_stop(void) {
    int join_render = 0;
    engine_ensure_init();

    /* Stop any running OP/ED movie process FIRST so KMS plane is freed immediately */
    stop_movie_internal();

    /* Stop audio so it releases ALSA immediately */
    atri_audio_stop(&g_eng.audio);

    pthread_mutex_lock(&g_eng.lock);
    if (g_eng.running) {
        g_eng.running = 0;
        pthread_cond_broadcast(&g_eng.cond);
        join_render = 1;
    }
    pthread_mutex_unlock(&g_eng.lock);

    if (join_render) {
        pthread_join(g_eng.render_thread, NULL);
    } else {
        /* Defensive teardown if KMS was somehow opened */
        atri_kms_close(&g_eng.kms);
    }
}

/* ---------------- JSON helpers ---------------- */
static void json_append_escaped(char **buf, size_t *len, size_t *cap, const char *s, size_t slen) {
    size_t i;
    for (i = 0; i < slen; i++) {
        unsigned char c = (unsigned char)s[i];
        char esc[8];
        const char *out = NULL;
        size_t olen = 0;
        if (c == '"') { out = "\\\""; olen = 2; }
        else if (c == '\\') { out = "\\\\"; olen = 2; }
        else if (c == '\b') { out = "\\b"; olen = 2; }
        else if (c == '\f') { out = "\\f"; olen = 2; }
        else if (c == '\n') { out = "\\n"; olen = 2; }
        else if (c == '\r') { out = "\\r"; olen = 2; }
        else if (c == '\t') { out = "\\t"; olen = 2; }
        else if (c < 0x20) {
            snprintf(esc, sizeof(esc), "\\u%04x", (unsigned int)c);
            out = esc;
            olen = 6;
        } else {
            esc[0] = (char)c;
            out = esc;
            olen = 1;
        }
        if (*len + olen + 16 > *cap) {
            size_t ncap = (*cap) * 2;
            if (ncap < *len + olen + 256) ncap = *len + olen + 256;
            char *nb = (char *)realloc(*buf, ncap);
            if (!nb) return;
            *buf = nb;
            *cap = ncap;
        }
        memcpy(*buf + *len, out, olen);
        *len += olen;
    }
}

static JSValue js_ok(JSContext *ctx) {
    return JS_NewString(ctx, "{\"ok\":true}");
}

static JSValue js_err(JSContext *ctx, const char *msg) {
    char out[256];
    snprintf(out, sizeof(out), "{\"ok\":false,\"error\":\"%s\"}", msg ? msg : "error");
    return JS_NewString(ctx, out);
}

static int is_allowed_abs_path(const char *p) {
    if (!p || p[0] != '/') return 0;
    if (strstr(p, "..") != NULL) return 0;
    return (strncmp(p, "/userdisk/atri/", 15) == 0 ||
            strcmp(p, "/userdisk/atri") == 0 ||
            strncmp(p, "/tmp/", 5) == 0);
}

static int join_dir_rel(const char *dir, const char *rel, char *out, size_t cap) {
    size_t blen;
    if (!dir || !dir[0] || !rel || !rel[0]) return -1;
    blen = strlen(dir);
    if (dir[blen - 1] == '/') {
        snprintf(out, cap, "%s%s", dir, rel);
    } else {
        snprintf(out, cap, "%s/%s", dir, rel);
    }
    return 0;
}

static int resolve_rw_path(const char *rel, char *out, size_t cap) {
    char shared[ATRI_PATH_MAX], ch[ATRI_PATH_MAX];
    if (!rel || !rel[0]) return -1;
    if (strstr(rel, "..") != NULL) return -1;
    if (rel[0] == '/') {
        if (!is_allowed_abs_path(rel)) return -1;
        snprintf(out, cap, "%s", rel);
        return 0;
    }
    pthread_mutex_lock(&g_eng.lock);
    snprintf(shared, sizeof(shared), "%s", g_eng.base_dir);
    snprintf(ch, sizeof(ch), "%s", g_eng.chapter_dir);
    pthread_mutex_unlock(&g_eng.lock);
    (void)ch;
    return join_dir_rel(shared, rel, out, cap);
}

static int resolve_read_path(const char *rel, char *out, size_t cap) {
    char shared[ATRI_PATH_MAX], ch[ATRI_PATH_MAX];
    char cand[ATRI_PATH_MAX * 2];
    if (!rel || !rel[0]) return -1;
    if (strstr(rel, "..") != NULL) return -1;
    if (rel[0] == '/') {
        if (!is_allowed_abs_path(rel)) return -1;
        snprintf(out, cap, "%s", rel);
        return 0;
    }
    pthread_mutex_lock(&g_eng.lock);
    snprintf(shared, sizeof(shared), "%s", g_eng.base_dir);
    snprintf(ch, sizeof(ch), "%s", g_eng.chapter_dir);
    pthread_mutex_unlock(&g_eng.lock);

    if (shared[0] && join_dir_rel(shared, rel, cand, sizeof(cand)) == 0 && access(cand, R_OK) == 0) {
        snprintf(out, cap, "%s", cand);
        return 0;
    }
    if (ch[0] && strcmp(ch, shared) != 0 &&
        join_dir_rel(ch, rel, cand, sizeof(cand)) == 0 && access(cand, R_OK) == 0) {
        snprintf(out, cap, "%s", cand);
        return 0;
    }
    if (join_dir_rel("/userdisk/atri", rel, cand, sizeof(cand)) == 0 && access(cand, R_OK) == 0) {
        snprintf(out, cap, "%s", cand);
        return 0;
    }
    /* Fallback to sharedDir so error behavior matches original */
    return join_dir_rel(shared, rel, out, cap);
}

static void mkdir_p_parent(const char *full_path) {
    char dir[ATRI_PATH_MAX * 2];
    char *slash, *p;
    snprintf(dir, sizeof(dir), "%s", full_path);
    slash = strrchr(dir, '/');
    if (!slash || slash <= dir) return;
    *slash = '\0';
    for (p = dir + 1; *p; p++) {
        if (*p == '/') {
            *p = '\0';
            mkdir(dir, 0755);
            *p = '/';
        }
    }
    mkdir(dir, 0755);
}

static double get_double_arg(JSContext *ctx, JSValueConst v, double def) {
    double out = def;
    if (JS_IsUndefined(v) || JS_IsNull(v)) return def;
    if (JS_ToFloat64(ctx, &out, v) != 0) return def;
    return out;
}

static void get_str_arg(JSContext *ctx, JSValueConst v, char *out, size_t cap) {
    out[0] = '\0';
    if (JS_IsUndefined(v) || JS_IsNull(v)) return;
    const char *s = JS_ToCString(ctx, v);
    if (s) {
        snprintf(out, cap, "%s", s);
        JS_FreeCString(ctx, s);
    }
}

static int get_int_arg(JSContext *ctx, JSValueConst v, int def) {
    int32_t out = def;
    if (JS_IsUndefined(v) || JS_IsNull(v)) return def;
    if (JS_ToInt32(ctx, &out, v) != 0) return def;
    return (int)out;
}

static int get_bool_arg(JSContext *ctx, JSValueConst v, int def) {
    if (JS_IsUndefined(v) || JS_IsNull(v)) return def;
    int r = JS_ToBool(ctx, v);
    return r < 0 ? def : r;
}

/* ---------------- JSAPI methods ---------------- */
static JSValue js_init(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    char shared[ATRI_PATH_MAX] = "/userdisk/atri/shared";
    char chapter[ATRI_PATH_MAX] = "";
    int rc;
    (void)this_val;
    if (argc >= 1 && !JS_IsUndefined(argv[0]) && !JS_IsNull(argv[0])) {
        get_str_arg(ctx, argv[0], shared, sizeof(shared));
    }
    if (argc >= 2 && !JS_IsUndefined(argv[1]) && !JS_IsNull(argv[1])) {
        get_str_arg(ctx, argv[1], chapter, sizeof(chapter));
    } else {
        /* 1-arg backward compat: chapterDir = sharedDir */
        snprintf(chapter, sizeof(chapter), "%s", shared);
    }
    if (!shared[0] || !is_allowed_abs_path(shared)) return js_err(ctx, "invalid sharedDir");
    if (!chapter[0] || !is_allowed_abs_path(chapter)) return js_err(ctx, "invalid chapterDir");

    rc = engine_start(shared, chapter);
    if (rc != 0) return js_err(ctx, "thread start failed");
    {
        char out[1024];
        snprintf(out, sizeof(out),
                 "{\"ok\":true,\"version\":\"%s\",\"baseDir\":\"%s\",\"sharedDir\":\"%s\","
                 "\"chapterDir\":\"%s\",\"canvasW\":%d,\"canvasH\":%d}",
                 ATRI_VERSION, shared, shared, chapter, ATRI_CANVAS_W, ATRI_CANVAS_H);
        return JS_NewString(ctx, out);
    }
}

static JSValue js_set_chapter_dir(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    char chapter[ATRI_PATH_MAX] = "";
    char out[ATRI_PATH_MAX + 64];
    (void)this_val;
    engine_ensure_init();
    if (argc < 1) return js_err(ctx, "missing chapterDir");
    get_str_arg(ctx, argv[0], chapter, sizeof(chapter));
    if (!is_allowed_abs_path(chapter)) return js_err(ctx, "invalid chapterDir");

    pthread_mutex_lock(&g_eng.lock);
    snprintf(g_eng.chapter_dir, sizeof(g_eng.chapter_dir), "%s", chapter);
    pthread_mutex_unlock(&g_eng.lock);
    atri_audio_set_chapter_dir(&g_eng.audio, chapter);

    snprintf(out, sizeof(out), "{\"ok\":true,\"chapterDir\":\"%s\"}", chapter);
    return JS_NewString(ctx, out);
}

static JSValue js_stop(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    engine_stop();
    return js_ok(ctx);
}

static JSValue js_status(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    char out[1792];
    int running, plane_active, dst_x, dst_y, dst_w, dst_h, bg_active, fg_cnt, ef_cnt;
    int gfx_err, kms_err, fg_meta_cnt, bg_meta_cnt, cache_cnt, anim_active;
    size_t cache_bytes;
    uint32_t plane_id;
    uint64_t frames;
    char base[ATRI_PATH_MAX], chapter[ATRI_PATH_MAX], gfx_msg[128];

    int bgm_playing, voice_playing, se_cnt, bt_active, bgm_vol, voice_vol, se_vol, aud_err;
    uint64_t aud_frames;
    char aud_dev[96], aud_msg[128];

    int movie_playing;
    pid_t movie_pid = 0;

    (void)this_val; (void)argc; (void)argv;
    engine_ensure_init();
    movie_playing = movie_refresh_state(&movie_pid);

    pthread_mutex_lock(&g_eng.lock);
    running = g_eng.running;
    plane_active = g_eng.plane_active;
    plane_id = g_eng.plane_id;
    dst_x = g_eng.dst_x; dst_y = g_eng.dst_y; dst_w = g_eng.dst_w; dst_h = g_eng.dst_h;
    frames = g_eng.frames_presented;
    bg_active = g_eng.bg_active;
    fg_cnt = g_eng.fg_count;
    ef_cnt = g_eng.effect_count;
    gfx_err = g_eng.last_gfx_err;
    kms_err = g_eng.last_kms_err;
    fg_meta_cnt = g_eng.fg_meta_count;
    bg_meta_cnt = g_eng.bg_meta_count;
    cache_cnt = g_eng.cache_count;
    cache_bytes = g_eng.cache_bytes;
    anim_active = g_eng.anim_active;
    snprintf(base, sizeof(base), "%s", g_eng.base_dir);
    snprintf(chapter, sizeof(chapter), "%s", g_eng.chapter_dir);
    snprintf(gfx_msg, sizeof(gfx_msg), "%s", g_eng.last_gfx_err_msg);
    pthread_mutex_unlock(&g_eng.lock);

    pthread_mutex_lock(&g_eng.audio.lock);
    bgm_playing = g_eng.audio.bgm_playing;
    voice_playing = g_eng.audio.voice_playing;
    se_cnt = g_eng.audio.se_active_count;
    bt_active = g_eng.audio.bt_active;
    bgm_vol = g_eng.audio.bgm_vol;
    voice_vol = g_eng.audio.voice_vol;
    se_vol = g_eng.audio.se_vol;
    aud_frames = g_eng.audio.frames_written;
    aud_err = g_eng.audio.last_err;
    snprintf(aud_dev, sizeof(aud_dev), "%s", g_eng.audio.audio_dev);
    snprintf(aud_msg, sizeof(aud_msg), "%s", g_eng.audio.last_err_msg);
    pthread_mutex_unlock(&g_eng.audio.lock);

    snprintf(out, sizeof(out),
             "{\"ok\":true,\"version\":\"%s\",\"buildDate\":\"%s\",\"running\":%s,"
             "\"baseDir\":\"%s\",\"sharedDir\":\"%s\",\"chapterDir\":\"%s\","
             "\"planeActive\":%s,\"planeId\":%u,"
             "\"dst\":[%d,%d,%d,%d],\"frames\":%llu,"
             "\"bgActive\":%s,\"fgCount\":%d,\"effectCount\":%d,"
             "\"fgMetaCount\":%d,\"bgMetaCount\":%d,"
             "\"cacheCount\":%d,\"cacheBytes\":%zu,\"animActive\":%s,"
             "\"gfxErr\":%d,\"kmsErr\":%d,\"gfxErrMsg\":\"%s\","
             "\"bgmPlaying\":%s,\"voicePlaying\":%s,\"seCount\":%d,"
             "\"btActive\":%s,\"audioDev\":\"%s\",\"audioFrames\":%llu,"
             "\"bgmVol\":%d,\"voiceVol\":%d,\"seVol\":%d,"
             "\"audioErr\":%d,\"audioErrMsg\":\"%s\","
             "\"moviePlaying\":%s,\"moviePid\":%d}",
             ATRI_VERSION, ATRI_BUILD_DATE, running ? "true" : "false",
             base, base, chapter,
             plane_active ? "true" : "false", plane_id,
             dst_x, dst_y, dst_w, dst_h, (unsigned long long)frames,
             bg_active ? "true" : "false", fg_cnt, ef_cnt,
             fg_meta_cnt, bg_meta_cnt,
             cache_cnt, cache_bytes, anim_active ? "true" : "false",
             gfx_err, kms_err, gfx_msg,
             bgm_playing ? "true" : "false", voice_playing ? "true" : "false", se_cnt,
             bt_active ? "true" : "false", aud_dev, (unsigned long long)aud_frames,
             bgm_vol, voice_vol, se_vol,
             aud_err, aud_msg,
             movie_playing ? "true" : "false", (int)movie_pid);
    return JS_NewString(ctx, out);
}

static JSValue js_read_text(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    char rel[ATRI_PATH_MAX], full[ATRI_PATH_MAX * 2];
    FILE *fp;
    long sz;
    char *raw, *json;
    size_t jlen = 0, jcap;
    JSValue ret;

    (void)this_val;
    engine_ensure_init();
    if (argc < 1) return js_err(ctx, "missing relPath");
    get_str_arg(ctx, argv[0], rel, sizeof(rel));
    if (resolve_read_path(rel, full, sizeof(full)) != 0) return js_err(ctx, "invalid path");

    fp = fopen(full, "rb");
    if (!fp) return js_err(ctx, "open failed");
    if (fseek(fp, 0, SEEK_END) != 0) { fclose(fp); return js_err(ctx, "seek failed"); }
    sz = ftell(fp);
    if (sz < 0 || sz > 4 * 1024 * 1024) { fclose(fp); return js_err(ctx, "file too large"); }
    fseek(fp, 0, SEEK_SET);

    raw = (char *)malloc((size_t)sz + 1);
    if (!raw) { fclose(fp); return js_err(ctx, "oom"); }
    if (sz > 0 && fread(raw, 1, (size_t)sz, fp) != (size_t)sz) {
        free(raw);
        fclose(fp);
        return js_err(ctx, "read failed");
    }
    raw[sz] = '\0';
    fclose(fp);

    jcap = (size_t)sz + 128;
    json = (char *)malloc(jcap);
    if (!json) { free(raw); return js_err(ctx, "oom"); }

    jlen = (size_t)snprintf(json, jcap, "{\"ok\":true,\"size\":%ld,\"text\":\"", sz);
    json_append_escaped(&json, &jlen, &jcap, raw, (size_t)sz);
    if (jlen + 4 > jcap) {
        char *nb = (char *)realloc(json, jlen + 16);
        if (!nb) { free(raw); free(json); return js_err(ctx, "oom"); }
        json = nb;
    }
    memcpy(json + jlen, "\"}", 3);
    jlen += 2;

    ret = JS_NewStringLen(ctx, json, jlen);
    free(raw);
    free(json);
    return ret;
}

static JSValue js_write_text(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    char rel[ATRI_PATH_MAX], full[ATRI_PATH_MAX * 2], tmp[ATRI_PATH_MAX * 2 + 8];
    const char *content;
    size_t clen = 0;
    FILE *fp;
    (void)this_val;

    engine_ensure_init();
    if (argc < 2) return js_err(ctx, "missing args");
    get_str_arg(ctx, argv[0], rel, sizeof(rel));
    if (resolve_read_path(rel, full, sizeof(full)) != 0) return js_err(ctx, "invalid path");

    /* Ensure parent directories exist */
    mkdir_p_parent(full);

    content = JS_ToCStringLen(ctx, &clen, argv[1]);
    if (!content) return js_err(ctx, "invalid content");

    snprintf(tmp, sizeof(tmp), "%s.tmp", full);
    fp = fopen(tmp, "wb");
    if (!fp) {
        JS_FreeCString(ctx, content);
        return js_err(ctx, "open tmp failed");
    }
    if (clen > 0 && fwrite(content, 1, clen, fp) != clen) {
        fclose(fp);
        unlink(tmp);
        JS_FreeCString(ctx, content);
        return js_err(ctx, "write failed");
    }
    fflush(fp);
    fsync(fileno(fp));
    fclose(fp);
    JS_FreeCString(ctx, content);

    if (rename(tmp, full) != 0) {
        unlink(tmp);
        return js_err(ctx, "rename failed");
    }
    {
        char out[96];
        snprintf(out, sizeof(out), "{\"ok\":true,\"size\":%zu}", clen);
        return JS_NewString(ctx, out);
    }
}

static JSValue js_set_bg(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    int fade_ms = 0;
    (void)this_val;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_SET_BG;
    if (argc >= 1) get_str_arg(ctx, argv[0], cmd.s1, sizeof(cmd.s1));
    if (argc >= 2 && !JS_IsUndefined(argv[1]) && !JS_IsNull(argv[1])) {
        if (JS_IsNumber(argv[1])) {
            fade_ms = get_int_arg(ctx, argv[1], 0);
        } else if (JS_IsBool(argv[1])) {
            fade_ms = get_bool_arg(ctx, argv[1], 0) ? 200 : 0;
        } else {
            char t[32];
            get_str_arg(ctx, argv[1], t, sizeof(t));
            if (t[0] && strcmp(t, "cut") != 0 && strcmp(t, "none") != 0) {
                fade_ms = 200;
            }
        }
    }
    if (argc >= 3 && JS_IsNumber(argv[2])) {
        fade_ms = get_int_arg(ctx, argv[2], fade_ms);
    }
    cmd.i1 = fade_ms > 0 ? fade_ms : 0;
    cmd.f1 = (argc >= 4) ? (float)get_double_arg(ctx, argv[3], 1.0) : 1.0f;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

static JSValue js_clear_bg(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val; (void)argc; (void)argv;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_CLEAR_BG;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

static JSValue js_set_effect(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_SET_EFFECT;
    if (argc >= 1) {
        if (JS_IsNumber(argv[0])) {
            cmd.i1 = get_int_arg(ctx, argv[0], 0);
            snprintf(cmd.s2, sizeof(cmd.s2), "ev%d", cmd.i1);
        } else {
            get_str_arg(ctx, argv[0], cmd.s2, sizeof(cmd.s2));
            cmd.i1 = 0;
        }
    }
    if (argc >= 2) get_str_arg(ctx, argv[1], cmd.s1, sizeof(cmd.s1));
    cmd.f1 = (argc >= 3) ? (float)get_double_arg(ctx, argv[2], 1.0) : 1.0f;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

static JSValue js_clear_effects(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val; (void)argc; (void)argv;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_CLEAR_EFFECTS;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

static JSValue js_set_fg(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_SET_FG;
    cmd.i1 = ATRI_CANVAS_W / 2;
    cmd.i2 = ATRI_CANVAS_H;
    cmd.i3 = 100;
    cmd.i4 = 0;
    cmd.i5 = -1;
    if (argc >= 1) {
        if (JS_IsNumber(argv[0])) {
            cmd.i5 = get_int_arg(ctx, argv[0], 0);
            snprintf(cmd.s2, sizeof(cmd.s2), "%d", cmd.i5);
        } else {
            get_str_arg(ctx, argv[0], cmd.s2, sizeof(cmd.s2));
        }
    }
    if (argc >= 2) get_str_arg(ctx, argv[1], cmd.s1, sizeof(cmd.s1));
    if (argc >= 3) cmd.i1 = get_int_arg(ctx, argv[2], cmd.i1);
    if (argc >= 4) cmd.i2 = get_int_arg(ctx, argv[3], cmd.i2);
    if (argc >= 5) cmd.i3 = get_int_arg(ctx, argv[4], 100);
    if (argc >= 6) cmd.i4 = get_int_arg(ctx, argv[5], 0);
    if (argc >= 7 && !JS_IsUndefined(argv[6]) && !JS_IsNull(argv[6])) {
        cmd.i6 = 1;
        cmd.f1 = (float)get_double_arg(ctx, argv[6], 1.0);
    }
    if (argc >= 8 && !JS_IsUndefined(argv[7]) && !JS_IsNull(argv[7])) {
        cmd.f2 = (float)get_double_arg(ctx, argv[7], 0.0);
    }
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

/* setFgTransform(slot, x, y, zoom, opacity, rotate) */
static JSValue js_set_fg_transform(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    unsigned int mask = 0;
    (void)this_val;
    if (argc < 1) return js_err(ctx, "missing slot");
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_SET_FG_XFORM;
    cmd.i2 = -1;
    if (JS_IsNumber(argv[0])) {
        cmd.i2 = get_int_arg(ctx, argv[0], 0);
        snprintf(cmd.s2, sizeof(cmd.s2), "%d", cmd.i2);
    } else {
        get_str_arg(ctx, argv[0], cmd.s2, sizeof(cmd.s2));
    }
    if (argc >= 2 && !JS_IsUndefined(argv[1]) && !JS_IsNull(argv[1])) {
        cmd.f1 = (float)get_double_arg(ctx, argv[1], 0.0);
        mask |= ATRI_XFORM_X;
    }
    if (argc >= 3 && !JS_IsUndefined(argv[2]) && !JS_IsNull(argv[2])) {
        cmd.f2 = (float)get_double_arg(ctx, argv[2], 0.0);
        mask |= ATRI_XFORM_Y;
    }
    if (argc >= 4 && !JS_IsUndefined(argv[3]) && !JS_IsNull(argv[3])) {
        cmd.f3 = (float)get_double_arg(ctx, argv[3], 100.0);
        mask |= ATRI_XFORM_ZOOM_X;
    }
    if (argc >= 5 && !JS_IsUndefined(argv[4]) && !JS_IsNull(argv[4])) {
        cmd.f5 = (float)get_double_arg(ctx, argv[4], 1.0);
        mask |= ATRI_XFORM_OPACITY;
    }
    if (argc >= 6 && !JS_IsUndefined(argv[5]) && !JS_IsNull(argv[5])) {
        cmd.f6 = (float)get_double_arg(ctx, argv[5], 0.0);
        mask |= ATRI_XFORM_ROTATE;
    }
    cmd.i1 = (int)mask;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

/* setFgFilter(slot, blur, grayscale, gr, gg, gb, ocA, ocR, ocG, ocB) */
static JSValue js_set_fg_filter(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val;
    if (argc < 1) return js_err(ctx, "missing slot");
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_SET_FG_FILTER;
    cmd.i5 = -1;
    if (JS_IsNumber(argv[0])) {
        cmd.i5 = get_int_arg(ctx, argv[0], 0);
        snprintf(cmd.s2, sizeof(cmd.s2), "%d", cmd.i5);
    } else {
        get_str_arg(ctx, argv[0], cmd.s2, sizeof(cmd.s2));
    }
    cmd.i1 = (argc >= 2) ? get_int_arg(ctx, argv[1], 0) : 0;
    cmd.i2 = (argc >= 3) ? get_bool_arg(ctx, argv[2], 0) : 0;
    cmd.f1 = (argc >= 4) ? (float)get_double_arg(ctx, argv[3], 1.0) : 1.0f;
    cmd.f2 = (argc >= 5) ? (float)get_double_arg(ctx, argv[4], 1.0) : 1.0f;
    cmd.f3 = (argc >= 6) ? (float)get_double_arg(ctx, argv[5], 1.0) : 1.0f;
    cmd.i6 = (argc >= 7) ? get_int_arg(ctx, argv[6], 0) : 0;
    cmd.i7 = (argc >= 8) ? get_int_arg(ctx, argv[7], 0) : 0;
    cmd.i8 = (argc >= 9) ? get_int_arg(ctx, argv[8], 0) : 0;
    cmd.i9 = (argc >= 10) ? get_int_arg(ctx, argv[9], 0) : 0;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

static JSValue js_clear_fg(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_CLEAR_FG;
    cmd.i1 = -1;
    if (argc >= 1) {
        if (JS_IsNumber(argv[0])) {
            cmd.i1 = get_int_arg(ctx, argv[0], 0);
            snprintf(cmd.s2, sizeof(cmd.s2), "%d", cmd.i1);
        } else {
            get_str_arg(ctx, argv[0], cmd.s2, sizeof(cmd.s2));
        }
    }
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

static int str_ieq(const char *a, const char *b) {
    while (*a && *b) {
        if (tolower((unsigned char)*a) != tolower((unsigned char)*b)) return 0;
        a++;
        b++;
    }
    return *a == '\0' && *b == '\0';
}

static int parse_anim_prop(JSContext *ctx, JSValueConst v) {
    char s[32];
    if (JS_IsNumber(v)) {
        int p = get_int_arg(ctx, v, -1);
        return (p >= ATRI_ANIM_PROP_X && p <= ATRI_ANIM_PROP_ROTATE) ? p : -1;
    }
    get_str_arg(ctx, v, s, sizeof(s));
    if (str_ieq(s, "x")) return ATRI_ANIM_PROP_X;
    if (str_ieq(s, "y")) return ATRI_ANIM_PROP_Y;
    if (str_ieq(s, "zoomX") || str_ieq(s, "zoomx") || str_ieq(s, "zoom")) return ATRI_ANIM_PROP_ZOOM_X;
    if (str_ieq(s, "zoomY") || str_ieq(s, "zoomy")) return ATRI_ANIM_PROP_ZOOM_Y;
    if (str_ieq(s, "opacity") || str_ieq(s, "op") || str_ieq(s, "visvalue")) return ATRI_ANIM_PROP_OPACITY;
    if (str_ieq(s, "rotate") || str_ieq(s, "rot")) return ATRI_ANIM_PROP_ROTATE;
    return -1;
}

static int parse_anim_type(JSContext *ctx, JSValueConst v) {
    char s[32];
    if (JS_IsUndefined(v) || JS_IsNull(v)) return ATRI_ANIM_TYPE_MOVE;
    if (JS_IsNumber(v)) {
        int t = get_int_arg(ctx, v, ATRI_ANIM_TYPE_MOVE);
        return (t >= ATRI_ANIM_TYPE_MOVE && t <= ATRI_ANIM_TYPE_RANDOM) ? t : ATRI_ANIM_TYPE_MOVE;
    }
    get_str_arg(ctx, v, s, sizeof(s));
    if (str_ieq(s, "sin")) return ATRI_ANIM_TYPE_SIN;
    if (str_ieq(s, "cos")) return ATRI_ANIM_TYPE_COS;
    if (str_ieq(s, "random") || str_ieq(s, "rand")) return ATRI_ANIM_TYPE_RANDOM;
    return ATRI_ANIM_TYPE_MOVE;
}

static int parse_accel_mode(JSContext *ctx, JSValueConst v) {
    char s[32];
    if (JS_IsUndefined(v) || JS_IsNull(v)) return ATRI_ACCEL_CONST;
    if (JS_IsNumber(v)) {
        int m = get_int_arg(ctx, v, ATRI_ACCEL_CONST);
        return (m >= ATRI_ACCEL_CONST && m <= ATRI_ACCEL_ACCDEC) ? m : ATRI_ACCEL_CONST;
    }
    get_str_arg(ctx, v, s, sizeof(s));
    if (str_ieq(s, "acdec") || str_ieq(s, "dec") || str_ieq(s, "easeout")) return ATRI_ACCEL_DEC;
    if (str_ieq(s, "acacc") || str_ieq(s, "acc") || str_ieq(s, "easein")) return ATRI_ACCEL_ACC;
    if (str_ieq(s, "acaccdec") || str_ieq(s, "accdec") || str_ieq(s, "easeinout")) return ATRI_ACCEL_ACCDEC;
    return ATRI_ACCEL_CONST;
}

static unsigned int read_xform_args(JSContext *ctx, int argc, JSValueConst *argv, int start,
                                    render_cmd_t *cmd) {
    unsigned int mask = 0;
    if (argc > start + 0 && !JS_IsUndefined(argv[start + 0]) && !JS_IsNull(argv[start + 0])) {
        cmd->f1 = (float)get_double_arg(ctx, argv[start + 0], 0.0);
        mask |= ATRI_XFORM_X;
    }
    if (argc > start + 1 && !JS_IsUndefined(argv[start + 1]) && !JS_IsNull(argv[start + 1])) {
        cmd->f2 = (float)get_double_arg(ctx, argv[start + 1], 0.0);
        mask |= ATRI_XFORM_Y;
    }
    if (argc > start + 2 && !JS_IsUndefined(argv[start + 2]) && !JS_IsNull(argv[start + 2])) {
        cmd->f3 = (float)get_double_arg(ctx, argv[start + 2], 100.0);
        mask |= ATRI_XFORM_ZOOM_X;
    }
    if (argc > start + 3 && !JS_IsUndefined(argv[start + 3]) && !JS_IsNull(argv[start + 3])) {
        cmd->f4 = (float)get_double_arg(ctx, argv[start + 3], 100.0);
        mask |= ATRI_XFORM_ZOOM_Y;
    }
    if (argc > start + 4 && !JS_IsUndefined(argv[start + 4]) && !JS_IsNull(argv[start + 4])) {
        cmd->f5 = (float)get_double_arg(ctx, argv[start + 4], 1.0);
        mask |= ATRI_XFORM_OPACITY;
    }
    if (argc > start + 5 && !JS_IsUndefined(argv[start + 5]) && !JS_IsNull(argv[start + 5])) {
        cmd->f6 = (float)get_double_arg(ctx, argv[start + 5], 0.0);
        mask |= ATRI_XFORM_ROTATE;
    }
    return mask;
}

/* setBgTransform(x, y, zoomX, zoomY, opacity) */
static JSValue js_set_bg_transform(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    unsigned int mask;
    (void)this_val;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_SET_BG_XFORM;
    mask = read_xform_args(ctx, argc, argv, 0, &cmd);
    cmd.i1 = (int)mask;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

/* setEffectTransform(layerName, x, y, zoomX, zoomY, opacity) */
static JSValue js_set_effect_transform(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    unsigned int mask;
    (void)this_val;
    if (argc < 1) return js_err(ctx, "missing layerName");
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_SET_EFFECT_XFORM;
    if (JS_IsNumber(argv[0])) {
        snprintf(cmd.s2, sizeof(cmd.s2), "ev%d", get_int_arg(ctx, argv[0], 0));
    } else {
        get_str_arg(ctx, argv[0], cmd.s2, sizeof(cmd.s2));
    }
    mask = read_xform_args(ctx, argc, argv, 1, &cmd);
    cmd.i1 = (int)mask;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

/* addLayerAnim(layerName, prop, startValOrNull, endVal, durMs, delayMs, accelStr) */
static JSValue js_add_layer_anim(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    int prop;
    (void)this_val;
    if (argc < 4) return js_err(ctx, "missing args");
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_ADD_ANIM;
    if (JS_IsNumber(argv[0])) {
        snprintf(cmd.s2, sizeof(cmd.s2), "ev%d", get_int_arg(ctx, argv[0], 0));
    } else {
        get_str_arg(ctx, argv[0], cmd.s2, sizeof(cmd.s2));
    }
    prop = parse_anim_prop(ctx, argv[1]);
    if (prop < 0) return js_err(ctx, "invalid prop");
    cmd.i1 = prop;
    if (!JS_IsUndefined(argv[2]) && !JS_IsNull(argv[2])) {
        cmd.i2 = 1;
        cmd.f1 = (float)get_double_arg(ctx, argv[2], 0.0);
    } else {
        cmd.i2 = 0;
        cmd.f1 = 0.0f;
    }
    cmd.f2 = (float)get_double_arg(ctx, argv[3], 0.0);
    cmd.i3 = (argc >= 5) ? get_int_arg(ctx, argv[4], 0) : 0;
    cmd.i4 = (argc >= 6) ? get_int_arg(ctx, argv[5], 0) : 0;
    cmd.i5 = (argc >= 7) ? parse_accel_mode(ctx, argv[6]) : ATRI_ACCEL_CONST;
    cmd.i6 = (argc >= 8) ? parse_anim_type(ctx, argv[7]) : ATRI_ANIM_TYPE_MOVE;
    cmd.f6 = (argc >= 9) ? (float)get_double_arg(ctx, argv[8], 0.0) : 0.0f;
    cmd.i7 = (argc >= 10) ? get_int_arg(ctx, argv[9], 100) : 100;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

/* clearLayerAnims(layerName) */
static JSValue js_clear_layer_anims(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_CLEAR_ANIMS;
    if (argc >= 1 && !JS_IsUndefined(argv[0]) && !JS_IsNull(argv[0])) {
        if (JS_IsNumber(argv[0])) {
            snprintf(cmd.s2, sizeof(cmd.s2), "ev%d", get_int_arg(ctx, argv[0], 0));
        } else {
            get_str_arg(ctx, argv[0], cmd.s2, sizeof(cmd.s2));
        }
    }
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

/* setBgFilter(blur, grayscale, gammaR, gammaG, gammaB, ocA, ocR, ocG, ocB) */
static JSValue js_set_bg_filter(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_SET_BG_FILTER;
    cmd.i1 = (argc >= 1) ? get_int_arg(ctx, argv[0], 0) : 0;
    cmd.i2 = (argc >= 2) ? get_bool_arg(ctx, argv[1], 0) : 0;
    cmd.f1 = (argc >= 3) ? (float)get_double_arg(ctx, argv[2], 1.0) : 1.0f;
    cmd.f2 = (argc >= 4) ? (float)get_double_arg(ctx, argv[3], 1.0) : 1.0f;
    cmd.f3 = (argc >= 5) ? (float)get_double_arg(ctx, argv[4], 1.0) : 1.0f;
    cmd.i6 = (argc >= 6) ? get_int_arg(ctx, argv[5], 0) : 0;
    cmd.i7 = (argc >= 7) ? get_int_arg(ctx, argv[6], 0) : 0;
    cmd.i8 = (argc >= 8) ? get_int_arg(ctx, argv[7], 0) : 0;
    cmd.i9 = (argc >= 9) ? get_int_arg(ctx, argv[8], 0) : 0;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

/* setEffectFilter(layerName, blur, grayscale, gammaR, gammaG, gammaB, ocA, ocR, ocG, ocB) */
static JSValue js_set_effect_filter(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val;
    if (argc < 1) return js_err(ctx, "missing layerName");
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_SET_EFFECT_FILTER;
    if (JS_IsNumber(argv[0])) {
        snprintf(cmd.s2, sizeof(cmd.s2), "ev%d", get_int_arg(ctx, argv[0], 0));
    } else {
        get_str_arg(ctx, argv[0], cmd.s2, sizeof(cmd.s2));
    }
    cmd.i1 = (argc >= 2) ? get_int_arg(ctx, argv[1], 0) : 0;
    cmd.i2 = (argc >= 3) ? get_bool_arg(ctx, argv[2], 0) : 0;
    cmd.f1 = (argc >= 4) ? (float)get_double_arg(ctx, argv[3], 1.0) : 1.0f;
    cmd.f2 = (argc >= 5) ? (float)get_double_arg(ctx, argv[4], 1.0) : 1.0f;
    cmd.f3 = (argc >= 6) ? (float)get_double_arg(ctx, argv[5], 1.0) : 1.0f;
    cmd.i6 = (argc >= 7) ? get_int_arg(ctx, argv[6], 0) : 0;
    cmd.i7 = (argc >= 8) ? get_int_arg(ctx, argv[7], 0) : 0;
    cmd.i8 = (argc >= 9) ? get_int_arg(ctx, argv[8], 0) : 0;
    cmd.i9 = (argc >= 10) ? get_int_arg(ctx, argv[9], 0) : 0;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

/* setEffectClip(layer, link, clipFile, clipMode) */
static JSValue js_set_effect_clip(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val;
    if (argc < 1) return js_err(ctx, "missing layer");
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_SET_EFFECT_CLIP;
    if (JS_IsNumber(argv[0])) {
        snprintf(cmd.s2, sizeof(cmd.s2), "ev%d", get_int_arg(ctx, argv[0], 0));
    } else {
        get_str_arg(ctx, argv[0], cmd.s2, sizeof(cmd.s2));
    }
    if (argc >= 2) get_str_arg(ctx, argv[1], cmd.s3, sizeof(cmd.s3));
    if (argc >= 3) get_str_arg(ctx, argv[2], cmd.s1, sizeof(cmd.s1));
    if (argc >= 4) cmd.i1 = get_int_arg(ctx, argv[3], 0);
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

/* setFgClip(slot, link, clipFile, clipMode) */
static JSValue js_set_fg_clip(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val;
    if (argc < 1) return js_err(ctx, "missing slot");
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_SET_FG_CLIP;
    cmd.i2 = -1;
    if (JS_IsNumber(argv[0])) {
        cmd.i2 = get_int_arg(ctx, argv[0], 0);
        snprintf(cmd.s2, sizeof(cmd.s2), "%d", cmd.i2);
    } else {
        get_str_arg(ctx, argv[0], cmd.s2, sizeof(cmd.s2));
    }
    if (argc >= 2) get_str_arg(ctx, argv[1], cmd.s3, sizeof(cmd.s3));
    if (argc >= 3) get_str_arg(ctx, argv[2], cmd.s1, sizeof(cmd.s1));
    if (argc >= 4) cmd.i1 = get_int_arg(ctx, argv[3], 0);
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

static JSValue js_clear_all_fg(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val; (void)argc; (void)argv;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_CLEAR_ALL_FG;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

static JSValue js_render(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val; (void)argc; (void)argv;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_RENDER;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

static JSValue js_quake(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_QUAKE;
    cmd.i1 = argc >= 1 ? get_int_arg(ctx, argv[0], 400) : 400;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

static JSValue js_hide_plane(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val; (void)argc; (void)argv;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_HIDE_PLANE;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

static JSValue js_show_plane(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    render_cmd_t cmd;
    (void)this_val; (void)argc; (void)argv;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = CMD_SHOW_PLANE;
    if (enqueue_cmd(&g_eng, &cmd) != 0) return js_err(ctx, "not running");
    return js_ok(ctx);
}

static JSValue js_play_bgm(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    char path[ATRI_PATH_MAX] = "";
    int loop = 1, vol = 100;
    (void)this_val;
    if (argc < 1) return js_err(ctx, "missing relPath");
    get_str_arg(ctx, argv[0], path, sizeof(path));
    if (argc >= 2) loop = get_bool_arg(ctx, argv[1], 1);
    if (argc >= 3) vol = get_int_arg(ctx, argv[2], 100);
    atri_audio_play_bgm(&g_eng.audio, path, loop, vol);
    return js_ok(ctx);
}

static JSValue js_stop_bgm(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    int fade_ms = 0;
    (void)this_val;
    if (argc >= 1) fade_ms = get_int_arg(ctx, argv[0], 0);
    atri_audio_stop_bgm(&g_eng.audio, fade_ms);
    return js_ok(ctx);
}

static JSValue js_play_voice(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    char path[ATRI_PATH_MAX] = "";
    (void)this_val;
    if (argc < 1) return js_err(ctx, "missing relPath");
    get_str_arg(ctx, argv[0], path, sizeof(path));
    atri_audio_play_voice(&g_eng.audio, path);
    return js_ok(ctx);
}

static JSValue js_stop_voice(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    atri_audio_stop_voice(&g_eng.audio);
    return js_ok(ctx);
}

static JSValue js_play_se(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    char path[ATRI_PATH_MAX] = "", ch[32] = "se1";
    int loop = 0, vol = 100;
    (void)this_val;
    if (argc < 1) return js_err(ctx, "missing relPath");
    get_str_arg(ctx, argv[0], path, sizeof(path));
    if (argc >= 2) loop = get_bool_arg(ctx, argv[1], 0);
    if (argc >= 3) vol = get_int_arg(ctx, argv[2], 100);
    if (argc >= 4) get_str_arg(ctx, argv[3], ch, sizeof(ch));
    atri_audio_play_se(&g_eng.audio, ch, path, loop, vol);
    return js_ok(ctx);
}

static JSValue js_stop_se(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    char ch[32] = "";
    (void)this_val;
    if (argc >= 1) get_str_arg(ctx, argv[0], ch, sizeof(ch));
    atri_audio_stop_se(&g_eng.audio, ch);
    return js_ok(ctx);
}

static JSValue js_set_volume(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    int bgm = -1, voice = -1, se = -1;
    (void)this_val;
    if (argc >= 1) bgm = get_int_arg(ctx, argv[0], -1);
    if (argc >= 2) voice = get_int_arg(ctx, argv[1], -1);
    if (argc >= 3) se = get_int_arg(ctx, argv[2], -1);
    atri_audio_set_volume(&g_eng.audio, bgm, voice, se);
    return js_ok(ctx);
}

static JSValue js_play_movie(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    char rel[ATRI_PATH_MAX] = "";
    char full[ATRI_PATH_MAX * 2] = "";
    char loc_arg[ATRI_PATH_MAX * 2 + 16];
    char bt_dev[96] = "";
    char dev_arg[112] = "";
    int is_bt = 0;
    pid_t pid = 0;
    posix_spawn_file_actions_t fa;
    char **envp = environ;
    char *g_argv[64];
    int n = 0, rc;
    char out[ATRI_PATH_MAX * 2 + 256];

    (void)this_val;
    engine_ensure_init();
    if (argc < 1) return js_err(ctx, "missing relPath");
    get_str_arg(ctx, argv[0], rel, sizeof(rel));
    if (resolve_rw_path(rel, full, sizeof(full)) != 0) return js_err(ctx, "invalid path");
    if (access(full, R_OK) != 0) return js_err(ctx, "movie file not found");

    /* 1. Stop any previously running movie */
    stop_movie_internal();

    /* 2. Synchronously stop audio & close ALSA PCM so alsasink can acquire card */
    atri_audio_release_sync(&g_eng.audio);

    /* 3. Synchronously close our KMS plane (Esmart1-win0) so kmssink can acquire plane */
    close_plane_sync(&g_eng);

    /* 4. Route audio to Bluetooth A2DP if connected, else speaker default */
    is_bt = atri_audio_probe_bt(bt_dev, sizeof(bt_dev));
    snprintf(loc_arg, sizeof(loc_arg), "location=%s", full);

    g_argv[n++] = (char *)"/usr/bin/gst-launch-1.0";
    g_argv[n++] = (char *)"-e";
    g_argv[n++] = (char *)"filesrc";
    g_argv[n++] = loc_arg;
    g_argv[n++] = (char *)"!";
    g_argv[n++] = (char *)"qtdemux";
    g_argv[n++] = (char *)"name=d";
    g_argv[n++] = (char *)"d.video_0";
    g_argv[n++] = (char *)"!";
    g_argv[n++] = (char *)"queue";
    g_argv[n++] = (char *)"!";
    g_argv[n++] = (char *)"h264parse";
    g_argv[n++] = (char *)"!";
    g_argv[n++] = (char *)"mppvideodec";
    g_argv[n++] = (char *)"rotation=270";
    g_argv[n++] = (char *)"ignore-error=false";
    g_argv[n++] = (char *)"max-errors=16";
    g_argv[n++] = (char *)"!";
    g_argv[n++] = (char *)"videorate";
    g_argv[n++] = (char *)"!";
    g_argv[n++] = (char *)"kmssink";
    g_argv[n++] = (char *)"driver-name=rockchip";
    g_argv[n++] = (char *)"plane-id=76";
    g_argv[n++] = (char *)"render-rectangle=<107,488,266,472>";
    g_argv[n++] = (char *)"d.audio_0";
    g_argv[n++] = (char *)"!";
    g_argv[n++] = (char *)"queue";
    g_argv[n++] = (char *)"!";
    g_argv[n++] = (char *)"aacparse";
    g_argv[n++] = (char *)"!";
    g_argv[n++] = (char *)"faad";
    g_argv[n++] = (char *)"!";
    g_argv[n++] = (char *)"audioconvert";
    g_argv[n++] = (char *)"!";
    g_argv[n++] = (char *)"audioresample";
    g_argv[n++] = (char *)"!";
    g_argv[n++] = (char *)"audio/x-raw,rate=48000,channels=2";
    g_argv[n++] = (char *)"!";
    g_argv[n++] = (char *)"alsasink";
    if (is_bt && bt_dev[0]) {
        snprintf(dev_arg, sizeof(dev_arg), "device=%s", bt_dev);
        g_argv[n++] = dev_arg;
    }
    g_argv[n++] = (char *)"buffer-time=30000";
    g_argv[n++] = (char *)"latency-time=10000";
    g_argv[n] = NULL;

    if (!envp || !envp[0] || !strchr(envp[0], '=')) envp = g_movie_min_env;

    if (posix_spawn_file_actions_init(&fa) != 0) {
        return js_err(ctx, "spawn init failed");
    }
    posix_spawn_file_actions_addopen(&fa, STDIN_FILENO, "/dev/null", O_RDONLY, 0);
    posix_spawn_file_actions_addopen(&fa, STDOUT_FILENO, "/dev/null", O_WRONLY, 0);
    posix_spawn_file_actions_addopen(&fa, STDERR_FILENO, "/dev/null", O_WRONLY, 0);

    rc = posix_spawn(&pid, "/usr/bin/gst-launch-1.0", &fa, NULL, g_argv, envp);
    posix_spawn_file_actions_destroy(&fa);

    if (rc != 0 || pid <= 0) {
        snprintf(out, sizeof(out), "{\"ok\":false,\"error\":\"spawn gst-launch failed\",\"errno\":%d}", rc);
        return JS_NewString(ctx, out);
    }

    pthread_mutex_lock(&g_eng.movie_lock);
    g_eng.movie_pid = pid;
    g_eng.movie_playing = 1;
    snprintf(g_eng.movie_path, sizeof(g_eng.movie_path), "%s", full);
    pthread_mutex_unlock(&g_eng.movie_lock);

    snprintf(out, sizeof(out),
             "{\"ok\":true,\"playing\":true,\"pid\":%d,\"path\":\"%s\",\"btActive\":%s,\"audioDev\":\"%s\"}",
             (int)pid, full, is_bt ? "true" : "false", is_bt ? bt_dev : "default");
    return JS_NewString(ctx, out);
}

static JSValue js_stop_movie(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val; (void)argc; (void)argv;
    stop_movie_internal();
    return JS_NewString(ctx, "{\"ok\":true,\"playing\":false,\"pid\":0}");
}

static JSValue js_movie_status(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
    pid_t pid = 0;
    int playing;
    char out[96];
    (void)this_val; (void)argc; (void)argv;
    playing = movie_refresh_state(&pid);
    snprintf(out, sizeof(out), "{\"ok\":true,\"playing\":%s,\"pid\":%d}",
             playing ? "true" : "false", (int)pid);
    return JS_NewString(ctx, out);
}

/* ---------------- Module export table ---------------- */
#define ATRI_EXPORTS(F)                         \
    F("init",          js_init,          2)     \
    F("setChapterDir", js_set_chapter_dir, 1)   \
    F("stop",          js_stop,          0)     \
    F("status",        js_status,        0)     \
    F("readText",      js_read_text,     1)     \
    F("writeText",     js_write_text,    2)     \
    F("setBg",              js_set_bg,              4) \
    F("setBgTransform",     js_set_bg_transform,    5) \
    F("setBgFilter",        js_set_bg_filter,       5) \
    F("clearBg",            js_clear_bg,            0) \
    F("setEffect",          js_set_effect,          3) \
    F("setEffectTransform", js_set_effect_transform,6) \
    F("setEffectFilter",    js_set_effect_filter,   6) \
    F("setEffectClip",      js_set_effect_clip,     4) \
    F("clearEffects",       js_clear_effects,       0) \
    F("setFg",              js_set_fg,              8) \
    F("setFgTransform",     js_set_fg_transform,    6) \
    F("setFgFilter",        js_set_fg_filter,       10) \
    F("setFgClip",          js_set_fg_clip,         4) \
    F("clearFg",            js_clear_fg,            1) \
    F("clearAllFg",         js_clear_all_fg,        0) \
    F("addLayerAnim",       js_add_layer_anim,      10) \
    F("clearLayerAnims",    js_clear_layer_anims,   1) \
    F("render",        js_render,        0)     \
    F("quake",         js_quake,         1)     \
    F("hidePlane",     js_hide_plane,    0)     \
    F("showPlane",     js_show_plane,    0)     \
    F("playBgm",       js_play_bgm,      3)     \
    F("stopBgm",       js_stop_bgm,      1)     \
    F("playVoice",     js_play_voice,    1)     \
    F("stopVoice",     js_stop_voice,    0)     \
    F("playSe",        js_play_se,       4)     \
    F("stopSe",        js_stop_se,       1)     \
    F("setVolume",     js_set_volume,    3)     \
    F("playMovie",     js_play_movie,    1)     \
    F("stopMovie",     js_stop_movie,    0)     \
    F("movieStatus",   js_movie_status,  0)

static int mod_init(JSContext *ctx, JSModuleDef *m) {
    JSValue def = JS_NewObject(ctx);
#define ATRI_DEF(n, fn, l) do {                                         \
        JS_SetPropertyStr(ctx, def, n, JS_NewCFunction(ctx, fn, n, l)); \
        JS_SetModuleExport(ctx, m, n, JS_NewCFunction(ctx, fn, n, l));  \
    } while (0);
    ATRI_EXPORTS(ATRI_DEF)
#undef ATRI_DEF
    JS_SetModuleExport(ctx, m, "default", def);
    return 0;
}

static JSModuleDef *mod_load(JSContext *ctx, const char *name) {
    JSModuleDef *m;
    if (strcmp(name, "atri") != 0) return NULL;
    m = JS_NewCModule(ctx, name, mod_init);
    if (!m) return NULL;
#define ATRI_ADD(n, fn, l) JS_AddModuleExport(ctx, m, n);
    ATRI_EXPORTS(ATRI_ADD)
#undef ATRI_ADD
    JS_AddModuleExport(ctx, m, "default");
    return m;
}

extern void registerCModuleLoader(const char *name, LoadCModuleFunction func);

JQUICK_EXPORT void custom_init_jsapis(void) {
    registerCModuleLoader("atri", &mod_load);
}
