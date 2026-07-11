import { chromium } from 'playwright';
import { createServer } from 'http';
import {
  readFileSync,
  mkdirSync,
  existsSync,
  rmSync,
  statSync,
  unlinkSync,
  readdirSync,
  copyFileSync,
} from 'fs';
import { join, extname } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import ffmpegStatic from 'ffmpeg-static';

const PROJECT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const EXPORT = join(PROJECT, 'export');
const FRAMES_DIR = join(EXPORT, '_frames');
mkdirSync(EXPORT, { recursive: true });

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const STATIC_WIDTH = 1080;
const GIF_PATH = join(EXPORT, 'jam-wechat-long.gif');
const FFMPEG = ffmpegStatic;

const FRAME_COUNT = 15;
const FRAME_INTERVAL_MS = 333;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.css': 'text/css',
  '.js': 'application/javascript',
};

const GIF_PRESETS = [
  { width: 540, fps: 3, colors: 128, bayer: 4 },
  { width: 540, fps: 2.5, colors: 96, bayer: 4 },
  { width: 480, fps: 2.5, colors: 64, bayer: 5 },
  { width: 480, fps: 2, colors: 48, bayer: 5 },
  { width: 420, fps: 2, colors: 48, bayer: 5 },
];

function fileSizeMB(path) {
  return (statSync(path).size / 1024 / 1024).toFixed(1);
}

function runFfmpeg(args) {
  const result = spawnSync(FFMPEG, args, { stdio: 'pipe' });
  if (result.status !== 0) {
    throw new Error(result.stderr?.toString().slice(-500) || 'ffmpeg failed');
  }
}

function startServer(root, port) {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const raw = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = raw === '/' ? 'index.html' : raw.replace(/^\//, '');
      const filePath = join(root, rel);
      try {
        const data = readFileSync(filePath);
        res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

async function preparePage(page) {
  await page.goto(`http://127.0.0.1:${PORT}/index.html?wechat=1`, {
    waitUntil: 'networkidle',
    timeout: 120000,
  });
  await page.addStyleTag({
    content: `nav { position: relative !important; }`,
  });
  await page.evaluate(() => {
    document.querySelectorAll('.reveal').forEach((el) => el.classList.add('visible'));
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(3500);
}

async function captureFrames(browser) {
  if (existsSync(FRAMES_DIR)) rmSync(FRAMES_DIR, { recursive: true });
  mkdirSync(FRAMES_DIR, { recursive: true });

  const context = await browser.newContext({
    viewport: { width: STATIC_WIDTH, height: 1920 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await preparePage(page);

  console.log(`→ 采集 ${FRAME_COUNT} 帧（间隔 ${FRAME_INTERVAL_MS}ms，保留 GIF 动效）…`);
  for (let i = 0; i < FRAME_COUNT; i++) {
    const framePath = join(FRAMES_DIR, `frame_${String(i).padStart(3, '0')}.png`);
    await page.screenshot({ path: framePath, fullPage: true, type: 'png' });
    if (i < FRAME_COUNT - 1) await page.waitForTimeout(FRAME_INTERVAL_MS);
  }

  await context.close();
}

function buildGifFromFrames(preset, outputPath) {
  const inputPattern = join(FRAMES_DIR, 'frame_%03d.png');
  const filter =
    `fps=${preset.fps},scale=${preset.width}:-1:flags=lanczos,split[s0][s1];` +
    `[s0]palettegen=max_colors=${preset.colors}:stats_mode=diff[p];` +
    `[s1][p]paletteuse=dither=bayer:bayer_scale=${preset.bayer}`;

  runFfmpeg([
    '-y',
    '-framerate',
    String(1000 / FRAME_INTERVAL_MS),
    '-i',
    inputPattern,
    '-vf',
    filter,
    '-loop',
    '0',
    outputPath,
  ]);
}

function bestGifUnderLimit() {
  let winner = null;

  for (const preset of GIF_PRESETS) {
    const tryPath = join(EXPORT, `_try_${preset.width}_${preset.fps}.gif`);
    if (existsSync(tryPath)) unlinkSync(tryPath);

    buildGifFromFrames(preset, tryPath);
    const size = statSync(tryPath).size;
    console.log(
      `  try ${preset.width}px · ${preset.fps}fps · ${preset.colors}色 → ${fileSizeMB(tryPath)} MB`,
    );

    if (size <= MAX_IMAGE_BYTES) {
      winner = { path: tryPath, preset, size };
      break;
    }
    unlinkSync(tryPath);
  }

  return winner;
}

async function captureAnimatedLongGif(browser) {
  const legacyPng = join(EXPORT, 'jam-wechat-long.png');
  const legacyJpg = join(EXPORT, 'jam-wechat-long.jpg');
  if (existsSync(legacyPng)) unlinkSync(legacyPng);
  if (existsSync(legacyJpg)) unlinkSync(legacyJpg);

  await captureFrames(browser);

  console.log('→ 合成 GIF 长图并压缩…');
  const winner = bestGifUnderLimit();

  if (!winner) {
    throw new Error('无法在 10MB 以内生成 GIF 长图，请缩短页面或联系调整导出参数');
  }

  copyFileSync(winner.path, GIF_PATH);
  if (existsSync(winner.path) && winner.path !== GIF_PATH) unlinkSync(winner.path);

  for (const f of readdirSync(EXPORT)) {
    if (f.startsWith('_try_') || f.startsWith('_capture_') || f === '_long_ff.png') {
      unlinkSync(join(EXPORT, f));
    }
  }
  if (existsSync(FRAMES_DIR)) rmSync(FRAMES_DIR, { recursive: true });

  const { preset } = winner;
  console.log(
    `✓ 动态长图 (${fileSizeMB(GIF_PATH)} MB, ${preset.width}px · ${preset.fps}fps · ${FRAME_COUNT}帧):`,
    GIF_PATH,
  );
}

const PORT = 9876;

if (!FFMPEG || !existsSync(FFMPEG)) {
  console.error('ffmpeg 未找到。请运行: npm install --save-dev ffmpeg-static');
  process.exit(1);
}

const server = await startServer(PROJECT, PORT);

try {
  const browser = await chromium.launch({
    headless: true,
    channel: 'chrome',
  });

  await captureAnimatedLongGif(browser);
  await browser.close();
} finally {
  server.close();
}
