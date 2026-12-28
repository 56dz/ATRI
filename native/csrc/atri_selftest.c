#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "atri_audio.h"
#include "atri_gfx.h"
#include "atri_kms.h"

static void dump_summary(const char *label) {
    FILE *fp = fopen("/sys/kernel/debug/dri/0/summary", "r");
    char buf[4096];
    size_t n;
    if (!fp) {
        printf("[%s] cannot open dri summary\n", label);
        return;
    }
    n = fread(buf, 1, sizeof(buf) - 1, fp);
    fclose(fp);
    buf[n] = '\0';
    printf("==== DRI SUMMARY (%s) ====\n%s\n", label, buf);
}

int main(int argc, char **argv) {
    const char *base = (argc > 1) ? argv[1] : "/userdisk/atri/ch01";
    const char *bg   = (argc > 2) ? argv[2] : "bg/bg002ll.jpg";
    const char *fg   = (argc > 3) ? argv[3] : "fg/tcat_d1_p1_b5_e1_m5.png";
    const char *bgm  = (argc > 4) ? argv[4] : "bgm/bgm04sa.ogg";
    const char *voc  = (argc > 5) ? argv[5] : "voice/ATR_b101_001.opus";

    atri_gfx_t gfx;
    atri_kms_t kms;
    atri_audio_t aud;
    int rc;

    printf("ATRI selftest base=%s\n", base);
    atri_gfx_init(&gfx);
    atri_kms_init_state(&kms);
    atri_audio_init(&aud);

    atri_gfx_set_base_dir(&gfx, base);
    printf("fg_meta_count=%d\n", gfx.fg_meta_count);

    rc = atri_gfx_set_bg(&gfx, bg);
    printf("set_bg(%s) rc=%d err=%s\n", bg, rc, gfx.last_err_msg);

    rc = atri_gfx_set_fg(&gfx, "tcat", -1, fg, 236, 266, 100, 0);
    printf("set_fg(%s) rc=%d err=%s\n", fg, rc, gfx.last_err_msg);

    atri_gfx_compose(&gfx);
    printf("compose ok (fg=%d, ef=%d)\n", atri_gfx_fg_count(&gfx), atri_gfx_effect_count(&gfx));

    rc = atri_kms_present(&kms, gfx.fb, 0, 0);
    printf("kms_present rc=%d err=%d plane=%u dst=[%d,%d,%d,%d] frames=%llu\n",
           rc, kms.last_err, kms.plane_id, kms.dst_x, kms.dst_y, kms.dst_w, kms.dst_h,
           (unsigned long long)kms.frames_presented);
    dump_summary("ACTIVE");

    /* Start audio and play 1.2s of BGM + Voice */
    rc = atri_audio_start(&aud, base);
    printf("audio_start rc=%d\n", rc);
    atri_audio_set_volume(&aud, 60, 80, 70);
    atri_audio_play_bgm(&aud, bgm, 1, 80);
    atri_audio_play_voice(&aud, voc);

    usleep(1200000);

    pthread_mutex_lock(&aud.lock);
    printf("audio status: dev='%s' bt=%d bgm=%d voice=%d frames=%llu err=%d msg='%s'\n",
           aud.audio_dev, aud.bt_active, aud.bgm_playing, aud.voice_playing,
           (unsigned long long)aud.frames_written, aud.last_err, aud.last_err_msg);
    pthread_mutex_unlock(&aud.lock);

    /* Wait remaining visual window (~0.8s) then test fade/quake briefly */
    atri_kms_present(&kms, gfx.fb, 4, -2);
    usleep(200000);
    atri_kms_present(&kms, gfx.fb, 0, 0);
    usleep(600000);

    /* Clean teardown */
    atri_audio_stop(&aud);
    atri_kms_close(&kms);
    atri_gfx_destroy(&gfx);

    printf("teardown done (active=%d)\n", kms.active);
    dump_summary("AFTER_CLOSE");
    return 0;
}
