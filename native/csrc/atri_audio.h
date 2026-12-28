#ifndef ATRI_AUDIO_H
#define ATRI_AUDIO_H

#include <pthread.h>
#include <stdint.h>

#define ATRI_AUDIO_RATE    48000
#define ATRI_AUDIO_CH      2
#define ATRI_AUDIO_MAX_SE  4
#define ATRI_AUDIO_PATH_MAX 512

typedef struct atri_audio_track atri_audio_track_t;

typedef struct {
    int running;
    int initialized;
    pthread_t thread;
    pthread_mutex_t lock;
    pthread_cond_t cond;

    char base_dir[ATRI_AUDIO_PATH_MAX];    /* sharedDir (bgm/, se/) */
    char chapter_dir[ATRI_AUDIO_PATH_MAX]; /* chapterDir (voice/) */

    /* Global track volumes in [0, 100] */
    int bgm_vol;
    int voice_vol;
    int se_vol;

    /* Pending commands (protected by lock) */
    int bgm_dirty;
    int bgm_cmd_stop;
    int bgm_fade_ms;
    char bgm_req_path[ATRI_AUDIO_PATH_MAX];
    int bgm_req_loop;
    int bgm_req_vol;

    int voice_dirty;
    int voice_cmd_stop;
    char voice_req_path[ATRI_AUDIO_PATH_MAX];

    struct {
        int dirty;
        int cmd_stop;
        char channel[32];
        char path[ATRI_AUDIO_PATH_MAX];
        int loop;
        int vol;
    } se_req[ATRI_AUDIO_MAX_SE];
    int se_stop_all;

    /* Synchronous release handshake (for releasing ALSA before gst-launch-1.0) */
    uint32_t release_req_seq;
    uint32_t release_done_seq;

    /* Observable status (protected by lock) */
    int bgm_playing;
    int voice_playing;
    int se_active_count;
    int bt_active;
    char audio_dev[96];
    uint64_t frames_written;
    int last_err;
    char last_err_msg[128];
} atri_audio_t;

void atri_audio_init(atri_audio_t *a);
int atri_audio_start(atri_audio_t *a, const char *base_dir);
void atri_audio_set_dirs(atri_audio_t *a, const char *shared_dir, const char *chapter_dir);
void atri_audio_set_chapter_dir(atri_audio_t *a, const char *chapter_dir);
void atri_audio_release_sync(atri_audio_t *a);
int atri_audio_probe_bt(char *dev_out, size_t cap);
void atri_audio_stop(atri_audio_t *a);

void atri_audio_play_bgm(atri_audio_t *a, const char *rel_path, int loop, int vol);
void atri_audio_stop_bgm(atri_audio_t *a, int fade_ms);
void atri_audio_play_voice(atri_audio_t *a, const char *rel_path);
void atri_audio_stop_voice(atri_audio_t *a);
void atri_audio_play_se(atri_audio_t *a, const char *channel, const char *rel_path, int loop, int vol);
void atri_audio_stop_se(atri_audio_t *a, const char *channel);
void atri_audio_set_volume(atri_audio_t *a, int bgm_vol, int voice_vol, int se_vol);

#endif /* ATRI_AUDIO_H */
