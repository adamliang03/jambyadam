#!/usr/bin/env node
/**
 * Export one static HD long PNG for WeChat (≤10MB).
 */
import { chromium } from 'playwright';
import { createServer } from 'http';
import { readFileSync, mkdirSync, existsSync, statSync, copyFileSync, unlinkSync } from 'fs';
import { join, extname } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import ffmpegStatic from 'ffmpeg-static';

const PROJECT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const EXPORT = join(PROJECT, 'export');
const OUT_PNG = join(EXPORT, 'jam-wechat-long.png');
const OUT_JPG = join(EXPORT, 'jam-wechat-long.jpg');
const WIDTH = 1080;
const MAX_BYTES = 10 * 1024 * 1024;
const FFMPEG = ffmpegStatic;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.mp4': 'video/mp4',
  '.css': 'text/css',
  '.js': 'application/javascript',
};

function mb(path) {
  return statSync(path).size / 1024 / 1024;
}

function runFfmpeg(args) {
  const result = spawnSync(FFMPEG, args, { stdio: 'pipe' });
  if (result.status !== 0) {
    throw new Error(result.stderr?.toString().slice(-500) || 'ffmpeg failed');
  }
}

function startServer(root) {
  return new Promise((resolve, reject) => {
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
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port });
    });
  });
}

async function launchBrowser() {
  const args = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'];
  const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (existsSync(chromePath)) {
    try {
      return await chromium.launch({ headless: true, executablePath: chromePath, args });
    } catch (err) {
      console.warn('→ 系统 Chrome 启动失败，尝试 Playwright Chromium…', err.message);
    }
  }
  return chromium.launch({ headless: true, args });
}

async function capturePage(port) {
  const browser = await launchBrowser();
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/index.html`, {
    waitUntil: 'networkidle',
    timeout: 120000,
  });
  await page.addStyleTag({
    content: `
      nav { position: relative !important; }
      .product-card:hover .product-image video { transform: none !important; }
      .store-split-tokyo .store-visual-frame img { transform: none !important; }
      .store-split-visual img { opacity: 1 !important; visibility: visible !important; }
      .ambient-band { background: var(--canvas) !important; }
      .store-section, .store-split-london { background: var(--canvas) !important; }
    `,
  });
  await page.evaluate(async () => {
    document.querySelectorAll('.reveal').forEach((el) => el.classList.add('visible'));
    window.scrollTo(0, 0);
    if (document.fonts?.ready) await document.fonts.ready;

    const storeImages = [...document.querySelectorAll('.store-split-visual img, .store-visual-frame img')];
    for (const img of storeImages) {
      img.loading = 'eager';
      img.decoding = 'sync';
      img.scrollIntoView({ block: 'center' });
      if (!img.complete || img.naturalWidth === 0) {
        const src = img.currentSrc || img.src;
        img.src = '';
        img.src = src;
      }
      await new Promise((resolve) => {
        if (img.complete && img.naturalWidth > 0) return resolve();
        img.onload = img.onerror = resolve;
      });
    }

    await Promise.all([...document.images].map((img) => {
      if (img.complete && img.naturalWidth > 0) return Promise.resolve();
      return new Promise((resolve) => {
        img.onload = img.onerror = resolve;
      });
    }));

    const videos = [...document.querySelectorAll('.bg-video')];
    for (const v of videos) {
      v.muted = true;
      try { await v.play(); } catch {}
      v.pause();
      if (v.duration && isFinite(v.duration)) v.currentTime = Math.min(0.4, v.duration * 0.1);
    }
    window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 1200));
  });

  const brokenImages = await page.evaluate(() =>
    [...document.querySelectorAll('.store-split-visual img, .store-visual-frame img')]
      .filter((img) => !img.naturalWidth)
      .map((img) => img.getAttribute('src'))
  );
  if (brokenImages.length) {
    console.warn('→ 警告：以下门店图片未加载:', brokenImages.join(', '));
  }
  await page.waitForTimeout(1000);

  mkdirSync(EXPORT, { recursive: true });
  const tmp = join(EXPORT, '_capture-long.png');
  await page.screenshot({ path: tmp, fullPage: true, type: 'png' });
  await browser.close();
  return tmp;
}

function optimizeUnderLimit(input, output) {
  if (statSync(input).size <= MAX_BYTES) {
    copyFileSync(input, output);
    return { path: output, format: 'png' };
  }

  const attempts = [
    (src, dst) => runFfmpeg(['-y', '-i', src, '-pred', 'mixed', '-compression_level', '9', dst]),
    (src, dst) => runFfmpeg(['-y', '-i', src, '-vf', `scale=${WIDTH}:-1:flags=lanczos`, '-pred', 'mixed', '-compression_level', '9', dst]),
    (src, dst) => runFfmpeg(['-y', '-i', src, '-vf', `scale=${960}:-1:flags=lanczos`, '-pred', 'mixed', '-compression_level', '9', dst]),
    (src, dst) => runFfmpeg(['-y', '-i', src, '-q:v', '2', dst.replace(/\.png$/, '.jpg')]),
  ];

  const tmp = join(EXPORT, '_opt.png');
  for (const attempt of attempts) {
    const jpgTmp = join(EXPORT, '_opt.jpg');
    attempt(input, tmp);
    if (existsSync(tmp) && statSync(tmp).size <= MAX_BYTES) {
      copyFileSync(tmp, output);
      return { path: output, format: 'png' };
    }
    if (existsSync(jpgTmp) && statSync(jpgTmp).size <= MAX_BYTES) {
      copyFileSync(jpgTmp, OUT_JPG);
      return { path: OUT_JPG, format: 'jpg', note: 'PNG 仍超过 10MB，已输出 JPG 版本' };
    }
  }

  copyFileSync(input, output);
  return { path: output, format: 'png', note: '已尽力压缩，仍略超 10MB' };
}

async function main() {
  if (!FFMPEG || !existsSync(FFMPEG)) {
    console.error('ffmpeg 未找到。请运行: npm install --save-dev ffmpeg-static');
    process.exit(1);
  }

  const fromCapture = process.argv.includes('--from-capture');
  const existing = join(EXPORT, 'wechat', 'full-static.png');
  let source;

  if (fromCapture && existsSync(existing)) {
    console.log('→ 使用已有截图 export/wechat/full-static.png');
    console.log('  （若门店布局有更新，请去掉 --from-capture 重新截取）');
    source = existing;
  } else {
    const { server, port } = await startServer(PROJECT);
    try {
      console.log(`→ 正在截取 ${WIDTH}px 宽整页…`);
      source = await capturePage(port);
    } finally {
      server.close();
    }
  }

  console.log(`→ 原始 ${mb(source).toFixed(2)} MB，压缩至 ≤10MB…`);
  const result = optimizeUnderLimit(source, OUT_PNG);

  if (source !== existing && source.includes('_capture-long')) unlinkSync(source);

  console.log(`\n✓ 完成: ${result.path}`);
  console.log(`  格式: ${result.format.toUpperCase()} · ${mb(result.path).toFixed(2)} MB`);
  const dim = spawnSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', result.path], { encoding: 'utf8' });
  if (dim.status === 0) {
    const w = dim.stdout.match(/pixelWidth: (\d+)/)?.[1];
    const h = dim.stdout.match(/pixelHeight: (\d+)/)?.[1];
    if (w && h) console.log(`  尺寸: ${w} × ${h} px`);
  }
  if (result.note) console.log(`  说明: ${result.note}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
