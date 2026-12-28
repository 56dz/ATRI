#!/usr/bin/env node
'use strict';

/**
 * Rebuilds dist_assets/full/shared/video/opening.mp4 from:
 *   1. Real frame-by-frame decoded tatinoboruawa.amv (AJPM Mode A, 1280x720 @ 30fps, frames 0..104)
 *   2. Original bg017nl.png (2560x1440) with b999.ks.scn MoveAction (zoom 55->100, xpos -60->-460, ypos -30->-330 over 80s)
 *   3. Original se162b.ogg looped with smooth fade-in/fade-out
 *
 * Output spec for X6 Pro: 480x270, 30fps, H.264 Main@3.1, yuv420p (tv/bt709), +faststart,
 * AAC-LC 48kHz 2ch 128kbps, 3.5s (105 frames).
 *
 * Note: tatinoboruawa.amv's seg0 zlib alpha plane is constant 255 (opaque full-frame underwater
 * sunbeams + rising bubbles movie), so we keep full vivid 3D bubble contrast in the middle and
 * softly crossfade in (0.25s) and out (0.50s) against bg017nl.png for a seamless transition into b999.
 */

const { spawn } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const dec = path.join(__dirname, 'amv_decode.js');
const amv = path.join(ROOT, 'raw_test', 'amv', 'video', 'tatinoboruawa.amv');
const bg = path.join(ROOT, 'raw_test', 'amv', 'L', 'bg017nl.png');
const se = path.join(ROOT, 'dist_assets', 'full', 'shared', 'se', 'se162b.ogg');
const out = path.join(ROOT, 'dist_assets', 'full', 'shared', 'video', 'opening.mp4');

const fc = [
  "[1:v]zoompan=z='1.1+0.9*on/2400':x='(60+400*on/2400)/(0.55+0.45*on/2400)':y='(30+300*on/2400)/(0.55+0.45*on/2400)':d=105:s=480x270:fps=30,setsar=1,trim=end_frame=105,setpts=PTS-STARTPTS[bg]",
  "[0:v]trim=end_frame=105,setpts=PTS-STARTPTS,scale=480:270:flags=lanczos,setsar=1,format=rgba,fade=t=in:st=0:d=0.25:alpha=1,fade=t=out:st=3.0:d=0.5:alpha=1[amv]",
  "[bg][amv]overlay=0:0:format=auto,format=yuv420p[vout]",
  "[2:a]atrim=0:3.5,asetpts=PTS-STARTPTS,aresample=48000,afade=t=in:st=0:d=0.35,afade=t=out:st=2.85:d=0.65[aout]",
].join(';');

const nodeDec = spawn('node', [dec, amv, '-', '105', '--stdout-rgba'], {
  stdio: ['ignore', 'pipe', 'inherit'],
});

const ff = spawn('ffmpeg', [
  '-y', '-loglevel', 'warning',
  '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', '1280x720', '-r', '30', '-i', 'pipe:0',
  '-i', bg,
  '-stream_loop', '-1', '-t', '3.5', '-i', se,
  '-filter_complex', fc,
  '-map', '[vout]', '-map', '[aout]',
  '-t', '3.5', '-r', '30',
  '-c:v', 'libx264', '-profile:v', 'main', '-level:v', '3.1', '-preset', 'slow', '-crf', '18',
  '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
  '-c:a', 'aac', '-profile:a', 'aac_low', '-ar', '48000', '-ac', '2', '-b:a', '128k',
  '-movflags', '+faststart',
  out,
], { stdio: ['pipe', 'inherit', 'inherit'] });

nodeDec.stdout.pipe(ff.stdin);
ff.on('close', (code) => {
  console.log(`[build_opening] ffmpeg exited with ${code} -> ${out}`);
  process.exit(code || 0);
});
