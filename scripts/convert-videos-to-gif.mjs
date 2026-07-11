#!/usr/bin/env node
/**
 * Convert site MP4 assets to WeChat-friendly HD GIFs.
 * Usage: node scripts/convert-videos-to-gif.mjs
 */
import { spawnSync } from 'node:child_process';
import { existsSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT = join(__dirname, '..');
const ASSETS = join(PROJECT, 'jam_by_adam_images');
const FFMPEG = ffmpegStatic;
const MAX_BYTES = 10 * 1024 * 1024;

const VIDEOS = [
  'video2.mp4',
  'lingov.mp4',
  'cloudv.mp4',
  'bluev.mp4',
  'seav2.mp4',
];

const PRESETS = [
  { width: 464, fps: 12, colors: 128, bayer: 4 },
  { width: 464, fps: 12, colors: 96, bayer: 4 },
  { width: 464, fps: 10, colors: 64, bayer: 5 },
  { width: 464, fps: 10, colors: 48, bayer: 5 },
  { width: 464, fps: 8, colors: 48, bayer: 5 },
];

function run(args) {
  const result = spawnSync(FFMPEG, args, { stdio: 'pipe' });
  if (result.status !== 0) {
    const err = result.stderr?.toString() || 'unknown ffmpeg error';
    throw new Error(err.slice(-400));
  }
}

function convertOne(mp4) {
  const input = join(ASSETS, mp4);
  const gif = mp4.replace(/\.mp4$/i, '.gif');
  const output = join(ASSETS, gif);
  const tmp = join(ASSETS, `_tmp_${gif}`);

  if (!existsSync(input)) {
    console.warn(`⚠ skip (missing): ${mp4}`);
    return;
  }

  let chosen = null;

  for (const preset of PRESETS) {
    if (existsSync(tmp)) unlinkSync(tmp);
    const filter =
      `fps=${preset.fps},scale=${preset.width}:-1:flags=lanczos,split[s0][s1];` +
      `[s0]palettegen=max_colors=${preset.colors}:stats_mode=diff[p];` +
      `[s1][p]paletteuse=dither=bayer:bayer_scale=${preset.bayer}`;

    run(['-y', '-i', input, '-vf', filter, '-loop', '0', tmp]);
    const size = statSync(tmp).size;
    console.log(
      `  try ${preset.width}px · ${preset.fps}fps · ${preset.colors}色 → ${(size / 1024 / 1024).toFixed(1)} MB`,
    );

    if (size <= MAX_BYTES) {
      chosen = { preset, size };
      break;
    }
  }

  if (!chosen) {
    console.warn(`  ⚠ ${gif} still >10MB; keeping smallest attempt`);
    chosen = { preset: PRESETS.at(-1), size: statSync(tmp).size };
  }

  renameSync(tmp, output);

  const mb = (statSync(output).size / 1024 / 1024).toFixed(1);
  console.log(`✓ ${gif} (${mb} MB, ${chosen.preset.width}px · ${chosen.preset.fps}fps)\n`);
}

if (!FFMPEG || !existsSync(FFMPEG)) {
  console.error('ffmpeg binary not found. Run: npm install --save-dev ffmpeg-static');
  process.exit(1);
}

for (const mp4 of VIDEOS) {
  console.log(`→ ${mp4}`);
  convertOne(mp4);
}

console.log('✓ All GIFs ready in jam_by_adam_images/');
