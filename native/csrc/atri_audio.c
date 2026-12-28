#define _GNU_SOURCE 1
#include "atri_audio.h"

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;

/* ---- External device ABI: libopus.so.0 (opaque pointer, ABI-stable) ---- */
typedef struct OpusDecoder OpusDecoder;
extern OpusDecoder *opus_decoder_create(int Fs, int channels, int *error);
extern int opus_decode(OpusDecoder *st, const unsigned char *data, int len,
                       int16_t *pcm, int frame_size, int decode_fec);
extern void opus_decoder_destroy(OpusDecoder *st);

#define ATRI_OPUS_OK 0

/* ---- External device ABI: libasound.so.2 (opaque pointers, ABI-stable) ---- */
typedef struct _snd_pcm snd_pcm_t;
typedef struct _snd_pcm_hw_params snd_pcm_hw_params_t;
typedef unsigned long snd_pcm_uframes_t;
typedef long snd_pcm_sframes_t;

#define ATRI_SND_PCM_STREAM_PLAYBACK      0
#define ATRI_SND_PCM_ACCESS_RW_INTERLEAVED 3
#define ATRI_SND_PCM_FORMAT_S16_LE        2

extern int snd_pcm_open(snd_pcm_t **pcm, const char *name, int stream, int mode);
extern int snd_pcm_close(snd_pcm_t *pcm);
extern int snd_pcm_set_params(snd_pcm_t *pcm, int format, int access, unsigned int channels,
                              unsigned int rate, int soft_resample, unsigned int latency);
extern snd_pcm_sframes_t snd_pcm_writei(snd_pcm_t *pcm, const void *buffer, snd_pcm_uframes_t size);
extern int snd_pcm_recover(snd_pcm_t *pcm, int err, int silent);
extern int snd_pcm_prepare(snd_pcm_t *pcm);
extern int snd_pcm_drop(snd_pcm_t *pcm);
extern const char *snd_strerror(int errnum);
extern int snd_pcm_hw_params_malloc(snd_pcm_hw_params_t **ptr);
extern void snd_pcm_hw_params_free(snd_pcm_hw_params_t *obj);
extern int snd_pcm_hw_params_any(snd_pcm_t *pcm, snd_pcm_hw_params_t *params);
extern int snd_pcm_hw_params_set_access(snd_pcm_t *pcm, snd_pcm_hw_params_t *params, int access);
extern int snd_pcm_hw_params_set_format(snd_pcm_t *pcm, snd_pcm_hw_params_t *params, int val);
extern int snd_pcm_hw_params_set_channels(snd_pcm_t *pcm, snd_pcm_hw_params_t *params, unsigned int val);
extern int snd_pcm_hw_params_set_rate_near(snd_pcm_t *pcm, snd_pcm_hw_params_t *params, unsigned int *val, int *dir);
extern int snd_pcm_hw_params_set_buffer_time_near(snd_pcm_t *pcm, snd_pcm_hw_params_t *params, unsigned int *val, int *dir);
extern int snd_pcm_hw_params_set_period_time_near(snd_pcm_t *pcm, snd_pcm_hw_params_t *params, unsigned int *val, int *dir);
extern int snd_pcm_hw_params(snd_pcm_t *pcm, snd_pcm_hw_params_t *params);

/* ---- Embedded pure-C Ogg Vorbis decoder (stb_vorbis.c) ---- */
#define STB_VORBIS_NO_PUSHDATA_API
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wunused-function"
#pragma GCC diagnostic ignored "-Wunused-variable"
#include "third_party/stb_vorbis.c"
#pragma GCC diagnostic pop

/* ---- Minimal Ogg Opus file reader (zero libogg dep) ---- */
typedef struct {
    FILE *fp;
    OpusDecoder *dec;
    int src_channels;
    int pre_skip;
    int skip_left;
    int header_state; /* 0=expect OpusHead, 1=expect OpusTags, 2=audio */
    int eof;

    /* Page parser */
    uint8_t page_buf[65536];
    uint8_t seg_table[255];
    int seg_count;
    int seg_idx;
    size_t body_pos;
    size_t body_len;

    /* Packet assembly across page continuations */
    uint8_t pkt_buf[65536];
    size_t pkt_len;

    /* Decoded PCM buffer (48kHz stereo S16LE) */
    int16_t pcm[5760 * 2];
    int pcm_pos;
    int pcm_frames;
} ogg_opus_t;

static int ogg_read_page(ogg_opus_t *o) {
    uint8_t hdr[27];
    size_t total_body = 0;
    int i;

    for (;;) {
        if (fread(hdr, 1, 27, o->fp) != 27) return 0;
        if (hdr[0] == 'O' && hdr[1] == 'g' && hdr[2] == 'g' && hdr[3] == 'S') break;
        /* Resync one byte at a time */
        if (fseek(o->fp, -26, SEEK_CUR) != 0) return 0;
    }

    o->seg_count = hdr[26];
    if (o->seg_count > 0) {
        if (fread(o->seg_table, 1, (size_t)o->seg_count, o->fp) != (size_t)o->seg_count) return 0;
    }
    for (i = 0; i < o->seg_count; i++) total_body += o->seg_table[i];
    if (total_body > sizeof(o->page_buf)) return 0;
    if (total_body > 0) {
        if (fread(o->page_buf, 1, total_body, o->fp) != total_body) return 0;
    }
    o->seg_idx = 0;
    o->body_pos = 0;
    o->body_len = total_body;
    return 1;
}

static int ogg_next_packet(ogg_opus_t *o, const uint8_t **out_pkt, size_t *out_len) {
    o->pkt_len = 0;
    for (;;) {
        while (o->seg_idx < o->seg_count) {
            uint8_t lacing = o->seg_table[o->seg_idx++];
            if (o->body_pos + lacing > o->body_len) return 0;
            if (o->pkt_len + lacing <= sizeof(o->pkt_buf)) {
                memcpy(o->pkt_buf + o->pkt_len, o->page_buf + o->body_pos, lacing);
                o->pkt_len += lacing;
            }
            o->body_pos += lacing;
            if (lacing < 255) {
                *out_pkt = o->pkt_buf;
                *out_len = o->pkt_len;
                return 1;
            }
        }
        if (!ogg_read_page(o)) return 0;
    }
}

static void ogg_opus_close(ogg_opus_t *o) {
    if (o->dec) {
        opus_decoder_destroy(o->dec);
        o->dec = NULL;
    }
    if (o->fp) {
        fclose(o->fp);
        o->fp = NULL;
    }
}

static int ogg_opus_open(ogg_opus_t *o, const char *path) {
    memset(o, 0, sizeof(*o));
    o->fp = fopen(path, "rb");
    if (!o->fp) return -errno;
    o->src_channels = 2;
    /* Read headers until first audio packet */
    while (o->header_state < 2) {
        const uint8_t *pkt = NULL;
        size_t plen = 0;
        if (!ogg_next_packet(o, &pkt, &plen)) {
            ogg_opus_close(o);
            return -EINVAL;
        }
        if (o->header_state == 0) {
            if (plen >= 19 && memcmp(pkt, "OpusHead", 8) == 0) {
                o->src_channels = pkt[9];
                if (o->src_channels < 1 || o->src_channels > 2) o->src_channels = 2;
                o->pre_skip = (int)pkt[10] | ((int)pkt[11] << 8);
                o->skip_left = o->pre_skip;
                o->header_state = 1;
                {
                    int err = 0;
                    o->dec = opus_decoder_create(ATRI_AUDIO_RATE, o->src_channels, &err);
                    if (!o->dec || err != ATRI_OPUS_OK) {
                        ogg_opus_close(o);
                        return -EIO;
                    }
                }
            }
        } else if (o->header_state == 1) {
            if (plen >= 8 && memcmp(pkt, "OpusTags", 8) == 0) {
                o->header_state = 2;
            }
        }
    }
    return 0;
}

static void ogg_opus_rewind(ogg_opus_t *o) {
    if (!o->fp) return;
    fseek(o->fp, 0, SEEK_SET);
    o->seg_count = 0;
    o->seg_idx = 0;
    o->body_pos = 0;
    o->body_len = 0;
    o->pkt_len = 0;
    o->pcm_pos = 0;
    o->pcm_frames = 0;
    o->eof = 0;
    o->header_state = 0;
    o->skip_left = o->pre_skip;
    /* Skip OpusHead and OpusTags again */
    while (o->header_state < 2) {
        const uint8_t *pkt = NULL;
        size_t plen = 0;
        if (!ogg_next_packet(o, &pkt, &plen)) { o->eof = 1; return; }
        if (o->header_state == 0 && plen >= 19 && memcmp(pkt, "OpusHead", 8) == 0) o->header_state = 1;
        else if (o->header_state == 1 && plen >= 8 && memcmp(pkt, "OpusTags", 8) == 0) o->header_state = 2;
    }
}

static int ogg_opus_read_stereo(ogg_opus_t *o, int16_t *out, int frames, int loop) {
    int written = 0;
    int16_t tmp[5760 * 2];

    while (written < frames) {
        if (o->pcm_pos < o->pcm_frames) {
            int avail = o->pcm_frames - o->pcm_pos;
            int take = frames - written;
            if (take > avail) take = avail;
            memcpy(out + written * 2, o->pcm + o->pcm_pos * 2, (size_t)take * 4u);
            o->pcm_pos += take;
            written += take;
            continue;
        }
        if (o->eof) break;

        {
            const uint8_t *pkt = NULL;
            size_t plen = 0;
            int n;
            if (!ogg_next_packet(o, &pkt, &plen)) {
                if (loop) {
                    ogg_opus_rewind(o);
                    if (o->eof) break;
                    continue;
                }
                o->eof = 1;
                break;
            }
            n = opus_decode(o->dec, pkt, (int)plen, tmp, 5760, 0);
            if (n < 0) continue;
            if (n == 0) continue;
            {
                int i = 0;
                int start = 0;
                if (o->skip_left > 0) {
                    if (o->skip_left >= n) {
                        o->skip_left -= n;
                        continue;
                    }
                    start = o->skip_left;
                    o->skip_left = 0;
                }
                o->pcm_frames = n - start;
                o->pcm_pos = 0;
                if (o->src_channels == 1) {
                    for (i = 0; i < o->pcm_frames; i++) {
                        int16_t s = tmp[start + i];
                        o->pcm[i * 2 + 0] = s;
                        o->pcm[i * 2 + 1] = s;
                    }
                } else {
                    memcpy(o->pcm, tmp + start * 2, (size_t)o->pcm_frames * 4u);
                }
            }
        }
    }
    return written;
}

/* ---- Generic track decoder (supports .opus and .ogg Vorbis, resampled to 48kHz stereo) ---- */
typedef enum {
    TRK_NONE = 0,
    TRK_OPUS = 1,
    TRK_VORBIS = 2
} trk_kind_t;

typedef struct {
    trk_kind_t kind;
    int active;
    int loop;
    int vol;          /* per-track volume 0..100 */
    char channel[32]; /* for SE */

    /* Fade-out state (BGM) */
    int fading;
    int fade_total_frames;
    int fade_rem_frames;

    ogg_opus_t opus;
    stb_vorbis *vorbis;
    int vorbis_rate;

    /* Simple linear resampler state for Vorbis (if src_rate != 48000) */
    int16_t vbuf[2048 * 2];
    int vbuf_pos;
    int vbuf_frames;
    double rs_frac;
    int16_t rs_prev_l, rs_prev_r;
    int16_t rs_cur_l, rs_cur_r;
    int rs_has_cur;
} decoder_t;

static void decoder_close(decoder_t *d) {
    if (d->kind == TRK_OPUS) {
        ogg_opus_close(&d->opus);
    } else if (d->kind == TRK_VORBIS && d->vorbis) {
        stb_vorbis_close(d->vorbis);
        d->vorbis = NULL;
    }
    d->kind = TRK_NONE;
    d->active = 0;
    d->fading = 0;
}

static int has_ext_ci(const char *path, const char *ext) {
    size_t plen = strlen(path), elen = strlen(ext), i;
    if (plen < elen) return 0;
    for (i = 0; i < elen; i++) {
        char a = path[plen - elen + i];
        char b = ext[i];
        if (a >= 'A' && a <= 'Z') a += 'a' - 'A';
        if (b >= 'A' && b <= 'Z') b += 'a' - 'A';
        if (a != b) return 0;
    }
    return 1;
}

static int decoder_open(decoder_t *d, const char *full_path, int loop, int vol) {
    decoder_close(d);
    d->loop = loop ? 1 : 0;
    d->vol = vol < 0 ? 0 : (vol > 100 ? 100 : vol);
    d->fading = 0;
    d->vbuf_pos = 0;
    d->vbuf_frames = 0;
    d->rs_frac = 0.0;
    d->rs_has_cur = 0;

    if (has_ext_ci(full_path, ".opus")) {
        int rc = ogg_opus_open(&d->opus, full_path);
        if (rc != 0) return rc;
        d->kind = TRK_OPUS;
        d->active = 1;
        return 0;
    }

    {
        int err = 0;
        stb_vorbis *v = stb_vorbis_open_filename(full_path, &err, NULL);
        if (!v) {
            /* Fallback: try Opus in case extension differs */
            if (ogg_opus_open(&d->opus, full_path) == 0) {
                d->kind = TRK_OPUS;
                d->active = 1;
                return 0;
            }
            return -EINVAL;
        }
        stb_vorbis_info info = stb_vorbis_get_info(v);
        d->vorbis = v;
        d->vorbis_rate = info.sample_rate > 0 ? (int)info.sample_rate : ATRI_AUDIO_RATE;
        d->kind = TRK_VORBIS;
        d->active = 1;
        return 0;
    }
}

static int vorbis_pull_frame(decoder_t *d, int16_t *l, int16_t *r) {
    while (d->vbuf_pos >= d->vbuf_frames) {
        int n = stb_vorbis_get_samples_short_interleaved(d->vorbis, 2, d->vbuf, 2048 * 2);
        if (n <= 0) {
            if (d->loop) {
                stb_vorbis_seek_start(d->vorbis);
                n = stb_vorbis_get_samples_short_interleaved(d->vorbis, 2, d->vbuf, 2048 * 2);
            }
            if (n <= 0) return 0;
        }
        d->vbuf_pos = 0;
        d->vbuf_frames = n;
    }
    *l = d->vbuf[d->vbuf_pos * 2 + 0];
    *r = d->vbuf[d->vbuf_pos * 2 + 1];
    d->vbuf_pos++;
    return 1;
}

static int decoder_read(decoder_t *d, int16_t *out, int frames) {
    if (!d->active) return 0;
    if (d->kind == TRK_OPUS) {
        int n = ogg_opus_read_stereo(&d->opus, out, frames, d->loop);
        if (n <= 0) {
            decoder_close(d);
            return 0;
        }
        return n;
    }
    if (d->kind == TRK_VORBIS) {
        if (d->vorbis_rate == ATRI_AUDIO_RATE) {
            int written = 0;
            while (written < frames) {
                int n = stb_vorbis_get_samples_short_interleaved(
                    d->vorbis, 2, out + written * 2, (frames - written) * 2);
                if (n <= 0) {
                    if (d->loop) {
                        stb_vorbis_seek_start(d->vorbis);
                        n = stb_vorbis_get_samples_short_interleaved(
                            d->vorbis, 2, out + written * 2, (frames - written) * 2);
                    }
                    if (n <= 0) break;
                }
                written += n;
            }
            if (written <= 0) decoder_close(d);
            return written;
        } else {
            double step = (double)d->vorbis_rate / (double)ATRI_AUDIO_RATE;
            int i;
            if (!d->rs_has_cur) {
                if (!vorbis_pull_frame(d, &d->rs_cur_l, &d->rs_cur_r)) {
                    decoder_close(d);
                    return 0;
                }
                d->rs_prev_l = d->rs_cur_l;
                d->rs_prev_r = d->rs_cur_r;
                d->rs_has_cur = 1;
                d->rs_frac = 0.0;
            }
            for (i = 0; i < frames; i++) {
                double f = d->rs_frac;
                out[i * 2 + 0] = (int16_t)(d->rs_prev_l + (d->rs_cur_l - d->rs_prev_l) * f);
                out[i * 2 + 1] = (int16_t)(d->rs_prev_r + (d->rs_cur_r - d->rs_prev_r) * f);
                d->rs_frac += step;
                while (d->rs_frac >= 1.0) {
                    d->rs_frac -= 1.0;
                    d->rs_prev_l = d->rs_cur_l;
                    d->rs_prev_r = d->rs_cur_r;
                    if (!vorbis_pull_frame(d, &d->rs_cur_l, &d->rs_cur_r)) {
                        if (i + 1 <= 0) decoder_close(d);
                        return i + 1;
                    }
                }
            }
            return frames;
        }
    }
    return 0;
}

/* ---- Lightweight Bluetooth A2DP probe (per audio-route.md, never modifies volumes) ---- */
static char *g_min_env[] = {
    (char *)"PATH=/usr/bin:/bin:/sbin:/usr/sbin",
    (char *)"LD_LIBRARY_PATH=/usr/lib:/lib",
    (char *)"HOME=/tmp",
    NULL
};

static int spawn_capture(char *const argv[], char *out, size_t cap) {
    int pfd[2];
    pid_t pid = 0;
    posix_spawn_file_actions_t fa;
    char **envp = environ;
    size_t tot = 0;
    int rc;

    if (!out || cap < 2) return -1;
    out[0] = '\0';
    if (pipe(pfd) != 0) return -1;
    if (!envp || !envp[0] || !strchr(envp[0], '=')) envp = g_min_env;

    if (posix_spawn_file_actions_init(&fa) != 0) {
        close(pfd[0]);
        close(pfd[1]);
        return -1;
    }
    posix_spawn_file_actions_adddup2(&fa, pfd[1], STDOUT_FILENO);
    posix_spawn_file_actions_addopen(&fa, STDERR_FILENO, "/dev/null", O_WRONLY, 0);
    posix_spawn_file_actions_addopen(&fa, STDIN_FILENO, "/dev/null", O_RDONLY, 0);
    posix_spawn_file_actions_addclose(&fa, pfd[0]);
    posix_spawn_file_actions_addclose(&fa, pfd[1]);

    rc = posix_spawn(&pid, argv[0], &fa, NULL, argv, envp);
    posix_spawn_file_actions_destroy(&fa);
    close(pfd[1]);
    if (rc != 0) {
        close(pfd[0]);
        return -1;
    }

    while (tot < cap - 1) {
        ssize_t n = read(pfd[0], out + tot, cap - 1 - tot);
        if (n <= 0) break;
        tot += (size_t)n;
    }
    out[tot] = '\0';
    close(pfd[0]);

    /* Host sets SIGCHLD=SIG_IGN, so waitpid may return ECHILD; ignore rc safely. */
    (void)waitpid(pid, NULL, WNOHANG);
    return (int)tot;
}

static int probe_bt_a2dp(char *dev_out, size_t cap) {
    char list_buf[2048];
    char info_buf[2048];
    char *bt_bin = (access("/bin/bluetoothctl", X_OK) == 0)
                       ? (char *)"/bin/bluetoothctl"
                       : (char *)"/usr/bin/bluetoothctl";
    char *argv_list[] = { bt_bin, (char *)"devices", NULL };
    char *line;

    dev_out[0] = '\0';
    if (spawn_capture(argv_list, list_buf, sizeof(list_buf)) <= 0) return 0;

    line = list_buf;
    while (line && *line) {
        char *eol = strchr(line, '\n');
        char mac[32];
        if (eol) *eol = '\0';
        if (sscanf(line, "Device %17s", mac) == 1 && strlen(mac) == 17) {
            char *argv_info[] = { bt_bin, (char *)"info", mac, NULL };
            if (spawn_capture(argv_info, info_buf, sizeof(info_buf)) > 0 &&
                strstr(info_buf, "Connected: yes") != NULL) {
                snprintf(dev_out, cap, "bluealsa:DEV=%s,PROFILE=a2dp", mac);
                return 1;
            }
        }
        if (!eol) break;
        line = eol + 1;
    }
    return 0;
}

static snd_pcm_t *open_alsa_pcm(int *out_bt, char *dev_name, size_t dev_cap, int *out_err) {
    char bt_dev[96];
    snd_pcm_t *pcm = NULL;
    int err;
    int is_bt = 0;

    *out_bt = 0;
    *out_err = 0;
    dev_name[0] = '\0';

    if (probe_bt_a2dp(bt_dev, sizeof(bt_dev))) {
        err = snd_pcm_open(&pcm, bt_dev, ATRI_SND_PCM_STREAM_PLAYBACK, 0);
        if (err >= 0 && pcm) {
            is_bt = 1;
            snprintf(dev_name, dev_cap, "%s", bt_dev);
        } else {
            pcm = NULL;
        }
    }

    if (!pcm) {
        err = snd_pcm_open(&pcm, "default", ATRI_SND_PCM_STREAM_PLAYBACK, 0);
        if (err < 0 || !pcm) {
            *out_err = err;
            return NULL;
        }
        snprintf(dev_name, dev_cap, "default");
    }

    {
        snd_pcm_hw_params_t *hp = NULL;
        unsigned int rate = ATRI_AUDIO_RATE;
        unsigned int bt_buf = is_bt ? 150000 : 120000;   /* 150ms BT / 120ms spk */
        unsigned int bt_per = is_bt ? 30000 : 20000;     /* 30ms BT / 20ms spk */
        int dir = 0;

        if (snd_pcm_hw_params_malloc(&hp) == 0 && hp) {
            if (snd_pcm_hw_params_any(pcm, hp) >= 0 &&
                snd_pcm_hw_params_set_access(pcm, hp, ATRI_SND_PCM_ACCESS_RW_INTERLEAVED) >= 0 &&
                snd_pcm_hw_params_set_format(pcm, hp, ATRI_SND_PCM_FORMAT_S16_LE) >= 0 &&
                snd_pcm_hw_params_set_channels(pcm, hp, ATRI_AUDIO_CH) >= 0 &&
                snd_pcm_hw_params_set_rate_near(pcm, hp, &rate, &dir) >= 0) {
                snd_pcm_hw_params_set_buffer_time_near(pcm, hp, &bt_buf, &dir);
                snd_pcm_hw_params_set_period_time_near(pcm, hp, &bt_per, &dir);
                err = snd_pcm_hw_params(pcm, hp);
            } else {
                err = -EINVAL;
            }
            snd_pcm_hw_params_free(hp);
            if (err < 0) {
                /* Fallback to snd_pcm_set_params */
                err = snd_pcm_set_params(pcm, ATRI_SND_PCM_FORMAT_S16_LE,
                                         ATRI_SND_PCM_ACCESS_RW_INTERLEAVED,
                                         ATRI_AUDIO_CH, ATRI_AUDIO_RATE, 1,
                                         is_bt ? 150000 : 120000);
            }
        } else {
            err = snd_pcm_set_params(pcm, ATRI_SND_PCM_FORMAT_S16_LE,
                                     ATRI_SND_PCM_ACCESS_RW_INTERLEAVED,
                                     ATRI_AUDIO_CH, ATRI_AUDIO_RATE, 1,
                                     is_bt ? 150000 : 120000);
        }
        if (err < 0) {
            snd_pcm_close(pcm);
            *out_err = err;
            return NULL;
        }
    }

    *out_bt = is_bt;
    return pcm;
}

int atri_audio_probe_bt(char *dev_out, size_t cap) {
    return probe_bt_a2dp(dev_out, cap);
}

static int resolve_audio_path(const char *dir, const char *rel, char *out, size_t cap) {
    size_t blen;
    if (!rel || !rel[0] || strstr(rel, "..")) return -1;
    if (rel[0] == '/') {
        if (strncmp(rel, "/userdisk/atri/", 15) != 0 &&
            strncmp(rel, "/tmp/", 5) != 0) {
            return -1;
        }
        snprintf(out, cap, "%s", rel);
        return 0;
    }
    if (!dir || !dir[0]) return -1;
    blen = strlen(dir);
    if (dir[blen - 1] == '/') {
        snprintf(out, cap, "%s%s", dir, rel);
    } else {
        snprintf(out, cap, "%s/%s", dir, rel);
    }
    return 0;
}

static int clamp_vol(int v) {
    if (v < 0) return 0;
    if (v > 100) return 100;
    return v;
}

static void *audio_thread_main(void *arg) {
    atri_audio_t *a = (atri_audio_t *)arg;
    decoder_t bgm, voice, se[ATRI_AUDIO_MAX_SE];
    snd_pcm_t *pcm = NULL;
    int is_bt = 0;
    char dev_name[96] = "";
    int idle_chunks = 0;
    const int CHUNK = 960; /* 20ms @ 48kHz */
    int16_t trk_buf[960 * 2];
    int32_t mix_buf[960 * 2];
    int16_t out_buf[960 * 2];
    int i;

    memset(&bgm, 0, sizeof(bgm));
    memset(&voice, 0, sizeof(voice));
    memset(se, 0, sizeof(se));

    signal(SIGPIPE, SIG_IGN);

    for (;;) {
        int bgm_dirty = 0, bgm_stop = 0, bgm_fade = 0, bgm_loop = 1, bgm_rvol = 100;
        char bgm_path[ATRI_AUDIO_PATH_MAX] = "";
        int voice_dirty = 0, voice_stop = 0;
        char voice_path[ATRI_AUDIO_PATH_MAX] = "";
        int se_stop_all = 0;
        struct {
            int dirty, stop, loop, vol;
            char ch[32], path[ATRI_AUDIO_PATH_MAX];
        } se_cmd[ATRI_AUDIO_MAX_SE];
        int g_bgm_vol, g_voice_vol, g_se_vol;
        char base[ATRI_AUDIO_PATH_MAX];
        char ch_dir[ATRI_AUDIO_PATH_MAX];
        int any_active = 0;
        uint32_t rel_seq = 0;
        int want_release = 0;

        memset(se_cmd, 0, sizeof(se_cmd));

        pthread_mutex_lock(&a->lock);
        while (a->running) {
            int has_cmd = a->bgm_dirty || a->voice_dirty || a->se_stop_all ||
                          (a->release_req_seq != a->release_done_seq);
            for (i = 0; i < ATRI_AUDIO_MAX_SE; i++) {
                if (a->se_req[i].dirty) has_cmd = 1;
            }
            any_active = bgm.active || voice.active;
            for (i = 0; i < ATRI_AUDIO_MAX_SE; i++) {
                if (se[i].active) any_active = 1;
            }
            if (has_cmd || any_active || pcm != NULL) break;
            pthread_cond_wait(&a->cond, &a->lock);
        }

        if (!a->running) {
            pthread_mutex_unlock(&a->lock);
            break;
        }

        snprintf(base, sizeof(base), "%s", a->base_dir);
        snprintf(ch_dir, sizeof(ch_dir), "%s", a->chapter_dir[0] ? a->chapter_dir : a->base_dir);
        g_bgm_vol = a->bgm_vol;
        g_voice_vol = a->voice_vol;
        g_se_vol = a->se_vol;

        if (a->release_req_seq != a->release_done_seq) {
            want_release = 1;
            rel_seq = a->release_req_seq;
        }

        if (a->bgm_dirty) {
            bgm_dirty = 1;
            bgm_stop = a->bgm_cmd_stop;
            bgm_fade = a->bgm_fade_ms;
            bgm_loop = a->bgm_req_loop;
            bgm_rvol = a->bgm_req_vol;
            snprintf(bgm_path, sizeof(bgm_path), "%s", a->bgm_req_path);
            a->bgm_dirty = 0;
        }
        if (a->voice_dirty) {
            voice_dirty = 1;
            voice_stop = a->voice_cmd_stop;
            snprintf(voice_path, sizeof(voice_path), "%s", a->voice_req_path);
            a->voice_dirty = 0;
        }
        if (a->se_stop_all) {
            se_stop_all = 1;
            a->se_stop_all = 0;
        }
        for (i = 0; i < ATRI_AUDIO_MAX_SE; i++) {
            if (a->se_req[i].dirty) {
                se_cmd[i].dirty = 1;
                se_cmd[i].stop = a->se_req[i].cmd_stop;
                se_cmd[i].loop = a->se_req[i].loop;
                se_cmd[i].vol = a->se_req[i].vol;
                snprintf(se_cmd[i].ch, sizeof(se_cmd[i].ch), "%s", a->se_req[i].channel);
                snprintf(se_cmd[i].path, sizeof(se_cmd[i].path), "%s", a->se_req[i].path);
                a->se_req[i].dirty = 0;
            }
        }
        pthread_mutex_unlock(&a->lock);

        /* Apply synchronous release FIRST (for movie handoff) */
        if (want_release) {
            decoder_close(&bgm);
            decoder_close(&voice);
            for (i = 0; i < ATRI_AUDIO_MAX_SE; i++) decoder_close(&se[i]);
            if (pcm) {
                snd_pcm_drop(pcm);
                snd_pcm_close(pcm);
                pcm = NULL;
            }
            idle_chunks = 0;
            pthread_mutex_lock(&a->lock);
            a->bgm_playing = 0;
            a->voice_playing = 0;
            a->se_active_count = 0;
            a->bt_active = 0;
            a->audio_dev[0] = '\0';
            a->release_done_seq = rel_seq;
            pthread_cond_broadcast(&a->cond);
            pthread_mutex_unlock(&a->lock);
            continue;
        }

        /* Apply commands outside mutex */
        if (bgm_dirty) {
            if (bgm_stop) {
                if (bgm.active && bgm_fade > 0) {
                    bgm.fading = 1;
                    bgm.fade_total_frames = (int)((int64_t)bgm_fade * ATRI_AUDIO_RATE / 1000);
                    if (bgm.fade_total_frames < 1) bgm.fade_total_frames = 1;
                    bgm.fade_rem_frames = bgm.fade_total_frames;
                } else {
                    decoder_close(&bgm);
                }
            } else {
                char full[ATRI_AUDIO_PATH_MAX * 2];
                if (resolve_audio_path(base, bgm_path, full, sizeof(full)) == 0) {
                    int rc = decoder_open(&bgm, full, bgm_loop, bgm_rvol);
                    if (rc != 0) {
                        pthread_mutex_lock(&a->lock);
                        a->last_err = rc;
                        snprintf(a->last_err_msg, sizeof(a->last_err_msg), "bgm open failed: %s", bgm_path);
                        pthread_mutex_unlock(&a->lock);
                    }
                }
            }
        }

        if (voice_dirty) {
            if (voice_stop) {
                decoder_close(&voice);
            } else {
                char full[ATRI_AUDIO_PATH_MAX * 2];
                if (resolve_audio_path(ch_dir, voice_path, full, sizeof(full)) == 0) {
                    int rc = decoder_open(&voice, full, 0, 100);
                    if (rc != 0) {
                        pthread_mutex_lock(&a->lock);
                        a->last_err = rc;
                        snprintf(a->last_err_msg, sizeof(a->last_err_msg), "voice open failed: %s", voice_path);
                        pthread_mutex_unlock(&a->lock);
                    }
                }
            }
        }

        if (se_stop_all) {
            for (i = 0; i < ATRI_AUDIO_MAX_SE; i++) decoder_close(&se[i]);
        }
        for (i = 0; i < ATRI_AUDIO_MAX_SE; i++) {
            if (!se_cmd[i].dirty) continue;
            if (se_cmd[i].stop) {
                int j;
                for (j = 0; j < ATRI_AUDIO_MAX_SE; j++) {
                    if (se[j].active && strcmp(se[j].channel, se_cmd[i].ch) == 0) {
                        decoder_close(&se[j]);
                    }
                }
            } else {
                char full[ATRI_AUDIO_PATH_MAX * 2];
                if (resolve_audio_path(base, se_cmd[i].path, full, sizeof(full)) == 0) {
                    int j, slot = -1;
                    for (j = 0; j < ATRI_AUDIO_MAX_SE; j++) {
                        if (se[j].active && strcmp(se[j].channel, se_cmd[i].ch) == 0) {
                            slot = j;
                            break;
                        }
                    }
                    if (slot < 0) {
                        for (j = 0; j < ATRI_AUDIO_MAX_SE; j++) {
                            if (!se[j].active) { slot = j; break; }
                        }
                    }
                    if (slot < 0) slot = 0;
                    snprintf(se[slot].channel, sizeof(se[slot].channel), "%s", se_cmd[i].ch);
                    {
                        int rc = decoder_open(&se[slot], full, se_cmd[i].loop, se_cmd[i].vol);
                        if (rc != 0) {
                            pthread_mutex_lock(&a->lock);
                            a->last_err = rc;
                            snprintf(a->last_err_msg, sizeof(a->last_err_msg), "se open failed: %s", se_cmd[i].path);
                            pthread_mutex_unlock(&a->lock);
                        }
                    }
                }
            }
        }

        /* Re-evaluate active state */
        any_active = bgm.active || voice.active;
        {
            int se_cnt = 0;
            for (i = 0; i < ATRI_AUDIO_MAX_SE; i++) {
                if (se[i].active) { any_active = 1; se_cnt++; }
            }
            pthread_mutex_lock(&a->lock);
            a->bgm_playing = bgm.active;
            a->voice_playing = voice.active;
            a->se_active_count = se_cnt;
            pthread_mutex_unlock(&a->lock);
        }

        if (!any_active) {
            if (pcm) {
                idle_chunks++;
                /* Keep PCM open briefly (~1s) to avoid open/close clicks between voice lines */
                if (idle_chunks >= 50) {
                    snd_pcm_drop(pcm);
                    snd_pcm_close(pcm);
                    pcm = NULL;
                    idle_chunks = 0;
                    pthread_mutex_lock(&a->lock);
                    a->bt_active = 0;
                    a->audio_dev[0] = '\0';
                    pthread_mutex_unlock(&a->lock);
                } else {
                    memset(out_buf, 0, sizeof(out_buf));
                    snd_pcm_sframes_t w = snd_pcm_writei(pcm, out_buf, (snd_pcm_uframes_t)CHUNK);
                    if (w < 0) snd_pcm_recover(pcm, (int)w, 1);
                }
            }
            continue;
        }
        idle_chunks = 0;

        /* Lazy-open ALSA output */
        if (!pcm) {
            int oerr = 0;
            pcm = open_alsa_pcm(&is_bt, dev_name, sizeof(dev_name), &oerr);
            pthread_mutex_lock(&a->lock);
            a->bt_active = is_bt;
            snprintf(a->audio_dev, sizeof(a->audio_dev), "%s", dev_name);
            if (!pcm) {
                a->last_err = oerr;
                snprintf(a->last_err_msg, sizeof(a->last_err_msg), "alsa open: %s", snd_strerror(oerr));
            }
            pthread_mutex_unlock(&a->lock);
            if (!pcm) {
                usleep(100000);
                continue;
            }
        }

        /* Mix 20ms chunk */
        memset(mix_buf, 0, sizeof(mix_buf));

        if (bgm.active) {
            int n = decoder_read(&bgm, trk_buf, CHUNK);
            int gain_pct = (bgm.vol * g_bgm_vol) / 100;
            for (i = 0; i < n; i++) {
                int32_t g = gain_pct;
                if (bgm.fading) {
                    if (bgm.fade_rem_frames <= 0) {
                        decoder_close(&bgm);
                        break;
                    }
                    g = (int32_t)((int64_t)gain_pct * bgm.fade_rem_frames / bgm.fade_total_frames);
                    bgm.fade_rem_frames--;
                }
                mix_buf[i * 2 + 0] += ((int32_t)trk_buf[i * 2 + 0] * g) / 100;
                mix_buf[i * 2 + 1] += ((int32_t)trk_buf[i * 2 + 1] * g) / 100;
            }
            if (bgm.active && bgm.fading && bgm.fade_rem_frames <= 0) {
                decoder_close(&bgm);
            }
        }

        if (voice.active) {
            int n = decoder_read(&voice, trk_buf, CHUNK);
            int g = g_voice_vol;
            for (i = 0; i < n; i++) {
                mix_buf[i * 2 + 0] += ((int32_t)trk_buf[i * 2 + 0] * g) / 100;
                mix_buf[i * 2 + 1] += ((int32_t)trk_buf[i * 2 + 1] * g) / 100;
            }
        }

        for (int s = 0; s < ATRI_AUDIO_MAX_SE; s++) {
            if (!se[s].active) continue;
            int n = decoder_read(&se[s], trk_buf, CHUNK);
            int g = (se[s].vol * g_se_vol) / 100;
            for (i = 0; i < n; i++) {
                mix_buf[i * 2 + 0] += ((int32_t)trk_buf[i * 2 + 0] * g) / 100;
                mix_buf[i * 2 + 1] += ((int32_t)trk_buf[i * 2 + 1] * g) / 100;
            }
        }

        /* Saturate to S16LE */
        for (i = 0; i < CHUNK * 2; i++) {
            int32_t v = mix_buf[i];
            if (v > 32767) v = 32767;
            else if (v < -32768) v = -32768;
            out_buf[i] = (int16_t)v;
        }

        {
            snd_pcm_sframes_t written = snd_pcm_writei(pcm, out_buf, (snd_pcm_uframes_t)CHUNK);
            if (written < 0) {
                int r = snd_pcm_recover(pcm, (int)written, 1);
                if (r < 0) {
                    snd_pcm_close(pcm);
                    pcm = NULL;
                }
            } else {
                pthread_mutex_lock(&a->lock);
                a->frames_written += (uint64_t)written;
                pthread_mutex_unlock(&a->lock);
            }
        }
    }

    decoder_close(&bgm);
    decoder_close(&voice);
    for (i = 0; i < ATRI_AUDIO_MAX_SE; i++) decoder_close(&se[i]);
    if (pcm) {
        snd_pcm_drop(pcm);
        snd_pcm_close(pcm);
    }
    return NULL;
}

void atri_audio_init(atri_audio_t *a) {
    memset(a, 0, sizeof(*a));
    pthread_mutex_init(&a->lock, NULL);
    pthread_cond_init(&a->cond, NULL);
    a->bgm_vol = 80;
    a->voice_vol = 100;
    a->se_vol = 90;
    a->initialized = 1;
}

int atri_audio_start(atri_audio_t *a, const char *base_dir) {
    if (!a->initialized) atri_audio_init(a);
    pthread_mutex_lock(&a->lock);
    if (base_dir && base_dir[0]) {
        snprintf(a->base_dir, sizeof(a->base_dir), "%s", base_dir);
        if (!a->chapter_dir[0]) {
            snprintf(a->chapter_dir, sizeof(a->chapter_dir), "%s", base_dir);
        }
    }
    if (a->running) {
        pthread_cond_signal(&a->cond);
        pthread_mutex_unlock(&a->lock);
        return 0;
    }
    a->running = 1;
    a->last_err = 0;
    a->last_err_msg[0] = '\0';
    if (pthread_create(&a->thread, NULL, audio_thread_main, a) != 0) {
        a->running = 0;
        pthread_mutex_unlock(&a->lock);
        return -errno;
    }
    pthread_mutex_unlock(&a->lock);
    return 0;
}

void atri_audio_set_dirs(atri_audio_t *a, const char *shared_dir, const char *chapter_dir) {
    if (!a->initialized) return;
    pthread_mutex_lock(&a->lock);
    if (shared_dir && shared_dir[0]) {
        snprintf(a->base_dir, sizeof(a->base_dir), "%s", shared_dir);
    }
    if (chapter_dir && chapter_dir[0]) {
        snprintf(a->chapter_dir, sizeof(a->chapter_dir), "%s", chapter_dir);
    }
    pthread_cond_signal(&a->cond);
    pthread_mutex_unlock(&a->lock);
}

void atri_audio_set_chapter_dir(atri_audio_t *a, const char *chapter_dir) {
    if (!a->initialized || !chapter_dir || !chapter_dir[0]) return;
    pthread_mutex_lock(&a->lock);
    snprintf(a->chapter_dir, sizeof(a->chapter_dir), "%s", chapter_dir);
    pthread_cond_signal(&a->cond);
    pthread_mutex_unlock(&a->lock);
}

void atri_audio_release_sync(atri_audio_t *a) {
    uint32_t target;
    struct timespec ts;
    int i;
    if (!a->initialized) return;
    pthread_mutex_lock(&a->lock);
    if (!a->running) {
        a->bgm_playing = 0;
        a->voice_playing = 0;
        a->se_active_count = 0;
        a->bt_active = 0;
        a->audio_dev[0] = '\0';
        pthread_mutex_unlock(&a->lock);
        return;
    }
    /* Clear pending start commands so they cannot re-open ALSA after release */
    a->bgm_dirty = 0;
    a->voice_dirty = 0;
    a->se_stop_all = 0;
    for (i = 0; i < ATRI_AUDIO_MAX_SE; i++) a->se_req[i].dirty = 0;

    target = ++a->release_req_seq;
    pthread_cond_broadcast(&a->cond);

    clock_gettime(CLOCK_REALTIME, &ts);
    ts.tv_nsec += 500 * 1000000L;
    if (ts.tv_nsec >= 1000000000L) {
        ts.tv_sec += 1;
        ts.tv_nsec -= 1000000000L;
    }
    while (a->running && a->release_done_seq < target) {
        if (pthread_cond_timedwait(&a->cond, &a->lock, &ts) == ETIMEDOUT) break;
    }
    pthread_mutex_unlock(&a->lock);
}

void atri_audio_stop(atri_audio_t *a) {
    if (!a->initialized) return;
    pthread_mutex_lock(&a->lock);
    if (!a->running) {
        pthread_mutex_unlock(&a->lock);
        return;
    }
    a->running = 0;
    pthread_cond_signal(&a->cond);
    pthread_mutex_unlock(&a->lock);
    pthread_join(a->thread, NULL);
    pthread_mutex_lock(&a->lock);
    a->bgm_playing = 0;
    a->voice_playing = 0;
    a->se_active_count = 0;
    a->bt_active = 0;
    a->audio_dev[0] = '\0';
    pthread_mutex_unlock(&a->lock);
}

void atri_audio_play_bgm(atri_audio_t *a, const char *rel_path, int loop, int vol) {
    if (!a->initialized) return;
    pthread_mutex_lock(&a->lock);
    a->bgm_dirty = 1;
    a->bgm_cmd_stop = 0;
    a->bgm_fade_ms = 0;
    a->bgm_req_loop = loop ? 1 : 0;
    a->bgm_req_vol = clamp_vol(vol);
    snprintf(a->bgm_req_path, sizeof(a->bgm_req_path), "%s", rel_path ? rel_path : "");
    pthread_cond_signal(&a->cond);
    pthread_mutex_unlock(&a->lock);
}

void atri_audio_stop_bgm(atri_audio_t *a, int fade_ms) {
    if (!a->initialized) return;
    pthread_mutex_lock(&a->lock);
    a->bgm_dirty = 1;
    a->bgm_cmd_stop = 1;
    a->bgm_fade_ms = fade_ms > 0 ? fade_ms : 0;
    pthread_cond_signal(&a->cond);
    pthread_mutex_unlock(&a->lock);
}

void atri_audio_play_voice(atri_audio_t *a, const char *rel_path) {
    if (!a->initialized) return;
    pthread_mutex_lock(&a->lock);
    a->voice_dirty = 1;
    a->voice_cmd_stop = 0;
    snprintf(a->voice_req_path, sizeof(a->voice_req_path), "%s", rel_path ? rel_path : "");
    pthread_cond_signal(&a->cond);
    pthread_mutex_unlock(&a->lock);
}

void atri_audio_stop_voice(atri_audio_t *a) {
    if (!a->initialized) return;
    pthread_mutex_lock(&a->lock);
    a->voice_dirty = 1;
    a->voice_cmd_stop = 1;
    pthread_cond_signal(&a->cond);
    pthread_mutex_unlock(&a->lock);
}

void atri_audio_play_se(atri_audio_t *a, const char *channel, const char *rel_path, int loop, int vol) {
    int i, slot = 0;
    const char *ch = (channel && channel[0]) ? channel : "se1";
    if (!a->initialized) return;
    pthread_mutex_lock(&a->lock);
    for (i = 0; i < ATRI_AUDIO_MAX_SE; i++) {
        if (!a->se_req[i].dirty) { slot = i; break; }
        if (strcmp(a->se_req[i].channel, ch) == 0) { slot = i; break; }
    }
    a->se_req[slot].dirty = 1;
    a->se_req[slot].cmd_stop = 0;
    a->se_req[slot].loop = loop ? 1 : 0;
    a->se_req[slot].vol = clamp_vol(vol);
    snprintf(a->se_req[slot].channel, sizeof(a->se_req[slot].channel), "%s", ch);
    snprintf(a->se_req[slot].path, sizeof(a->se_req[slot].path), "%s", rel_path ? rel_path : "");
    pthread_cond_signal(&a->cond);
    pthread_mutex_unlock(&a->lock);
}

void atri_audio_stop_se(atri_audio_t *a, const char *channel) {
    if (!a->initialized) return;
    pthread_mutex_lock(&a->lock);
    if (!channel || !channel[0]) {
        a->se_stop_all = 1;
    } else {
        int i, slot = 0;
        for (i = 0; i < ATRI_AUDIO_MAX_SE; i++) {
            if (!a->se_req[i].dirty) { slot = i; break; }
        }
        a->se_req[slot].dirty = 1;
        a->se_req[slot].cmd_stop = 1;
        snprintf(a->se_req[slot].channel, sizeof(a->se_req[slot].channel), "%s", channel);
    }
    pthread_cond_signal(&a->cond);
    pthread_mutex_unlock(&a->lock);
}

void atri_audio_set_volume(atri_audio_t *a, int bgm_vol, int voice_vol, int se_vol) {
    if (!a->initialized) return;
    pthread_mutex_lock(&a->lock);
    if (bgm_vol >= 0) a->bgm_vol = clamp_vol(bgm_vol);
    if (voice_vol >= 0) a->voice_vol = clamp_vol(voice_vol);
    if (se_vol >= 0) a->se_vol = clamp_vol(se_vol);
    pthread_cond_signal(&a->cond);
    pthread_mutex_unlock(&a->lock);
}
