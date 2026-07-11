#!/usr/bin/env node
/**
 * Export WeChat official-account long image:
 * - Static sections as PNG
 * - Five video areas as separate GIFs, composited into full-width strips
 * - Final ordered pieces + preview HTML, total ≤ 10MB
 */
import { chromium } from 'playwright';
import { createServer } from 'http';
import {
  readFileSync,
  mkdirSync,
  existsSync,
  rmSync,
  statSync,
  writeFileSync,
  readdirSync,
  copyFileSync,
} from 'fs';
import { join, extname } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import ffmpegStatic from 'ffmpeg-static';

const PROJECT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const EXPORT = join(PROJECT, 'export', 'wechat');
const TMP = join(EXPORT, '_tmp');
const VIDEO_CACHE = join(TMP, 'videos');
const GIF_DIR = join(EXPORT, 'gifs');
const PIECES_DIR = join(EXPORT, 'pieces');

const WIDTH = 1080;
const MAX_BYTES = 10 * 1024 * 1024;
const FFMPEG = ffmpegStatic;

const COS = 'https://jam-by-adam-assets-1451027624.cos.ap-shanghai.myqcloud.com';

const VIDEOS = [
  { key: 'story', file: 'video2.mp4', label: '品牌故事' },
  { key: 'lingov', file: 'lingov.mp4', label: '北极越橘' },
  { key: 'cloudv', file: 'cloudv.mp4', label: '黄金云莓' },
  { key: 'bluev', file: 'bluev.mp4', label: '野生蓝莓' },
  { key: 'seav2', file: 'seav2.mp4', label: '沙棘' },
];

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
  { fps: 10, colors: 128, bayer: 4 },
  { fps: 8, colors: 96, bayer: 4 },
  { fps: 8, colors: 64, bayer: 5 },
  { fps: 6, colors: 48, bayer: 5 },
  { fps: 5, colors: 48, bayer: 5 },
];

function mb(path) {
  return statSync(path).size / 1024 / 1024;
}

function runFfmpeg(args) {
  const result = spawnSync(FFMPEG, args, {
    stdio: 'pipe',
    env: {
      ...process.env,
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      ALL_PROXY: '',
      http_proxy: '',
      https_proxy: '',
      all_proxy: '',
    },
  });
  if (result.status !== 0) {
    throw new Error(result.stderr?.toString().slice(-600) || 'ffmpeg failed');
  }
}

function downloadVideo(url, output) {
  if (existsSync(output) && statSync(output).size > 0) return output;

  const attempts = [
    ['curl', '-fsSL', '-H', 'Referer: https://mp.weixin.qq.com/', '-A', 'MicroMessenger/8.0.0', url, '-o', output],
    ['curl', '-fsSL', url, '-o', output],
  ];

  for (const args of attempts) {
    const result = spawnSync(args[0], args.slice(1), { stdio: 'pipe' });
    if (result.status === 0 && existsSync(output) && statSync(output).size > 0) {
      return output;
    }
  }

  throw new Error(
    `下载失败 ${url}\n` +
      '请将 MP4 手动放入 export/wechat/_tmp/videos/ 后重试（文件名：video2.mp4, lingov.mp4, cloudv.mp4, bluev.mp4, seav2.mp4）。',
  );
}

function startServer(root, preferredPort = 0) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const raw = decodeURIComponent((req.url || '/').split('?')[0]);
      if (raw.startsWith('/cos-proxy/')) {
        const file = raw.replace('/cos-proxy/', '');
        const target = `${COS}/${file}`;
        const proxyReq = spawnSync(
          'curl',
          ['-fsSL', '-H', 'Referer: https://mp.weixin.qq.com/', target, '-o', '-'],
          { encoding: 'buffer', maxBuffer: 200 * 1024 * 1024 },
        );
        if (proxyReq.status !== 0) {
          res.writeHead(502);
          res.end('proxy failed');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(proxyReq.stdout);
        return;
      }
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
    server.listen(preferredPort, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port });
    });
  });
}

function allVideosCached() {
  return VIDEOS.every((video) => {
    const file = join(VIDEO_CACHE, video.file);
    return existsSync(file) && statSync(file).size > 0;
  });
}

function cropPng(input, output, x, y, w, h) {
  runFfmpeg(['-y', '-i', input, '-vf', `crop=${w}:${h}:${x}:${y}`, output]);
}

function pngToJpg(input, output, quality) {
  runFfmpeg(['-y', '-i', input, '-q:v', String(quality), output]);
}

function makeVideoGif(url, width, height, output) {
  const evenW = width % 2 === 0 ? width : width - 1;
  const evenH = height % 2 === 0 ? height : height - 1;

  for (const preset of GIF_PRESETS) {
    if (existsSync(output)) rmSync(output);
    const filter =
      `fps=${preset.fps},scale=${evenW}:${evenH}:flags=lanczos:force_original_aspect_ratio=decrease,` +
      `pad=${evenW}:${evenH}:(ow-iw)/2:(oh-ih)/2:color=0xE8EEF4,split[s0][s1];` +
      `[s0]palettegen=max_colors=${preset.colors}:stats_mode=diff[p];` +
      `[s1][p]paletteuse=dither=bayer:bayer_scale=${preset.bayer}`;

    runFfmpeg(['-y', '-i', url, '-t', '3', '-vf', filter, '-loop', '0', output]);
    if (statSync(output).size <= MAX_BYTES / 6) return preset;
  }
  return GIF_PRESETS.at(-1);
}

function compositeStrip({ staticPath, overlays, width, height, output, fps }) {
  let filter = `[0:v]scale=${width}:${height}:flags=lanczos[base]`;
  let last = 'base';

  overlays.forEach((ov, i) => {
    const idx = i + 1;
    filter += `;[${idx}:v]scale=${ov.w}:${ov.h}:flags=lanczos[ov${idx}]`;
    filter += `;[${last}][ov${idx}]overlay=${ov.x}:${ov.y}:shortest=1[tmp${idx}]`;
    last = `tmp${idx}`;
  });

  filter += `;[${last}]split[s0][s1];[s0]palettegen=max_colors=96:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4`;

  const args = ['-y', '-loop', '1', '-framerate', String(fps), '-i', staticPath];
  overlays.forEach((ov) => {
    args.push('-i', ov.gif);
  });
  args.push('-filter_complex', filter, '-r', String(fps), '-loop', '0', output);
  runFfmpeg(args);
}

async function preparePage(page, port) {
  await page.goto(`http://127.0.0.1:${port}/index.html`, {
    waitUntil: 'networkidle',
    timeout: 120000,
  });
  await page.addStyleTag({
    content: `
      nav { position: relative !important; }
      .product-card:hover .product-image img,
      .product-card:hover .product-image video { transform: none !important; }
    `,
  });
  await page.evaluate(() => {
    document.querySelectorAll('.reveal').forEach((el) => el.classList.add('visible'));
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(2500);
}

async function captureLayout(page) {
  await page.evaluate(() => {
    document.querySelectorAll('.bg-video').forEach((v) => {
      v.style.visibility = 'hidden';
    });
  });
  await page.waitForTimeout(300);

  const fullStatic = join(TMP, 'full-static.png');
  await page.screenshot({ path: fullStatic, fullPage: true, type: 'png' });

  const layout = await page.evaluate(() => {
    const pageHeight = Math.ceil(document.documentElement.scrollHeight);
    const keys = ['story', 'lingov', 'cloudv', 'bluev', 'seav2'];
    const videos = [...document.querySelectorAll('.bg-video')].map((el, i) => {
      const r = el.getBoundingClientRect();
      return {
        key: keys[i],
        x: Math.round(r.left),
        y: Math.round(r.top + window.scrollY),
        w: Math.round(r.width),
        h: Math.round(r.height),
      };
    });

    const story = document.querySelector('#story');
    const products = document.querySelector('.products-grid');
    const storyR = story.getBoundingClientRect();
    const productsR = products.getBoundingClientRect();

    return {
      pageHeight,
      pageWidth: Math.ceil(document.documentElement.clientWidth),
      videos,
      story: {
        y: Math.round(storyR.top + window.scrollY),
        h: Math.round(storyR.height),
      },
      productsHeader: {
        y: Math.round(document.querySelector('.products-header').getBoundingClientRect().top + window.scrollY),
        h: Math.round(document.querySelector('.products-header').getBoundingClientRect().height),
      },
      productsGrid: {
        y: Math.round(productsR.top + window.scrollY),
        h: Math.round(productsR.height),
      },
    };
  });

  return { fullStatic, layout };
}

function ensureCleanDir(dir) {
  if (existsSync(dir)) rmSync(dir, { recursive: true });
  mkdirSync(dir, { recursive: true });
}

async function main() {
  if (!FFMPEG || !existsSync(FFMPEG)) {
    console.error('ffmpeg 未找到。请运行: npm install --save-dev ffmpeg-static');
    process.exit(1);
  }

  mkdirSync(TMP, { recursive: true });
  mkdirSync(GIF_DIR, { recursive: true });
  mkdirSync(PIECES_DIR, { recursive: true });
  mkdirSync(VIDEO_CACHE, { recursive: true });

  const layoutPath = join(EXPORT, 'layout.json');
  const staticPath = join(EXPORT, 'full-static.png');
  const fromCapture = process.argv.includes('--from-capture') ||
    (existsSync(layoutPath) && existsSync(staticPath));

  let fullStatic = staticPath;
  let layout;

  if (fromCapture) {
    console.log('→ 使用已捕获的 layout.json + full-static.png');
    layout = JSON.parse(readFileSync(layoutPath, 'utf8'));
  } else {
    const { server, port } = await startServer(PROJECT, 0);
    try {
      const browser = await chromium.launch({
        headless: true,
        channel: 'chrome',
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
      });
      const context = await browser.newContext({
        viewport: { width: WIDTH, height: 900 },
        deviceScaleFactor: 1,
        isMobile: false,
      });
      const page = await context.newPage();
      await preparePage(page, port);
      const captured = await captureLayout(page);
      fullStatic = captured.fullStatic;
      layout = captured.layout;
      await browser.close();
      writeFileSync(layoutPath, JSON.stringify(layout, null, 2));
      copyFileSync(fullStatic, staticPath);
    } finally {
      server.close();
    }
  }

  let downloadServer = null;
  let downloadPort = 0;
  if (!allVideosCached()) {
    ({ server: downloadServer, port: downloadPort } = await startServer(PROJECT, 0));
  }

  try {
    console.log(`→ 页面尺寸 ${layout.pageWidth}×${layout.pageHeight}px`);

    const gifMap = {};
    for (const video of VIDEOS) {
      const slot = layout.videos.find((v) => v.key === video.key);
      const out = join(GIF_DIR, `${video.key}.gif`);
      const cachedMp4 = join(VIDEO_CACHE, video.file);
      console.log(`→ GIF ${video.label} (${slot.w}×${slot.h})…`);
      if (!existsSync(cachedMp4) || statSync(cachedMp4).size === 0) {
        try {
          downloadVideo(`${COS}/${video.file}`, cachedMp4);
        } catch {
          if (!downloadServer) {
            ({ server: downloadServer, port: downloadPort } = await startServer(PROJECT, 0));
          }
          downloadVideo(`http://127.0.0.1:${downloadPort}/cos-proxy/${video.file}`, cachedMp4);
        }
      } else {
        console.log(`  · 使用缓存 ${video.file}`);
      }
      const preset = makeVideoGif(cachedMp4, slot.w, slot.h, out);
      gifMap[video.key] = { path: out, ...slot, fps: preset.fps };
      console.log(`  ✓ ${video.key}.gif (${mb(out).toFixed(2)} MB, ${preset.fps}fps)`);
    }

    const pieces = [];
    let cursor = 0;

    function cropBg(name, y, h) {
      const out = join(TMP, name);
      cropPng(fullStatic, out, 0, y, WIDTH, h);
      return out;
    }

    function addStatic(name, y, h) {
      if (h <= 0) return;
      const pngTmp = join(TMP, name);
      const jpgName = name.replace(/\.png$/, '.jpg');
      const out = join(PIECES_DIR, jpgName);
      cropPng(fullStatic, pngTmp, 0, y, WIDTH, h);
      pngToJpg(pngTmp, out, 2);
      pieces.push({ name: jpgName, path: out, type: 'png', y, h });
      cursor = y + h;
    }

    addStatic('01-top.png', 0, layout.story.y);
    const storyBg = cropBg('02-story-static-bg.png', layout.story.y, layout.story.h);

    const storyVideo = layout.videos.find((v) => v.key === 'story');
    const storyStrip = join(PIECES_DIR, '03-story.gif');
    compositeStrip({
      staticPath: storyBg,
      overlays: [{
        gif: gifMap.story.path,
        x: storyVideo.x,
        y: storyVideo.y - layout.story.y,
        w: storyVideo.w,
        h: storyVideo.h,
      }],
      width: WIDTH,
      height: layout.story.h,
      output: storyStrip,
      fps: gifMap.story.fps,
    });
    pieces.push({
      name: '03-story.gif',
      path: storyStrip,
      type: 'gif',
      y: layout.story.y,
      h: layout.story.h,
    });
    cursor = layout.story.y + layout.story.h;

    addStatic('04-before-products.png', cursor, layout.productsHeader.y - cursor);
    addStatic('05-products-header.png', layout.productsHeader.y, layout.productsHeader.h);
    const productsBg = cropBg('06-products-grid-static.png', layout.productsGrid.y, layout.productsGrid.h);

    const productVideos = layout.videos.filter((v) => v.key !== 'story');
    const productStrip = join(PIECES_DIR, '07-products-row.gif');
    compositeStrip({
      staticPath: productsBg,
      overlays: productVideos.map((v) => ({
        gif: gifMap[v.key].path,
        x: v.x,
        y: v.y - layout.productsGrid.y,
        w: v.w,
        h: v.h,
      })),
      width: WIDTH,
      height: layout.productsGrid.h,
      output: productStrip,
      fps: 8,
    });
    pieces.push({
      name: '07-products-row.gif',
      path: productStrip,
      type: 'gif',
      y: layout.productsGrid.y,
      h: layout.productsGrid.h,
    });
    cursor = layout.productsGrid.y + layout.productsGrid.h;

    addStatic('08-bottom.png', cursor, layout.pageHeight - cursor);

    const uploadPieces = pieces.filter((p) => !p.name.includes('-static-bg') && !p.name.includes('-grid-static'));
    let total = uploadPieces.reduce((sum, p) => sum + statSync(p.path).size, 0);
    const gifOnlyTotal = Object.values(gifMap).reduce((sum, g) => sum + statSync(g.path).size, 0);

    console.log(`\n→ 拼接块 ${uploadPieces.length} 个，当前 ${(total / 1024 / 1024).toFixed(2)} MB`);

    if (total > MAX_BYTES) {
      console.log('→ 超出 10MB，进一步压缩 GIF 参数…');
      for (const video of VIDEOS) {
        const slot = layout.videos.find((v) => v.key === video.key);
        const out = join(GIF_DIR, `${video.key}.gif`);
        const cachedMp4 = join(VIDEO_CACHE, video.file);
        makeVideoGif(cachedMp4, slot.w, slot.h, out);
      }
      // rebuild animated strips
      compositeStrip({
        staticPath: storyBg,
        overlays: [{
          gif: join(GIF_DIR, 'story.gif'),
          x: storyVideo.x,
          y: storyVideo.y - layout.story.y,
          w: storyVideo.w,
          h: storyVideo.h,
        }],
        width: WIDTH,
        height: layout.story.h,
        output: storyStrip,
        fps: 5,
      });
      compositeStrip({
        staticPath: productsBg,
        overlays: productVideos.map((v) => ({
          gif: join(GIF_DIR, `${v.key}.gif`),
          x: v.x,
          y: v.y - layout.productsGrid.y,
          w: v.w,
          h: v.h,
        })),
        width: WIDTH,
        height: layout.productsGrid.h,
        output: productStrip,
        fps: 5,
      });
      total = uploadPieces.reduce((sum, p) => sum + statSync(p.path).size, 0);
    }

    const stackInputs = [];
    for (const piece of uploadPieces) {
      const stackPath = join(TMP, `stack-${piece.name}`);
      if (piece.type === 'gif') {
        runFfmpeg(['-y', '-i', piece.path, '-frames:v', '1', stackPath.replace(/\.gif$/, '.png')]);
        stackInputs.push(stackPath.replace(/\.gif$/, '.png'));
      } else if (piece.path.endsWith('.jpg')) {
        stackInputs.push(piece.path);
      } else {
        stackInputs.push(piece.path);
      }
    }

    const stackedPng = join(EXPORT, 'jam-wechat-long-stacked.png');
    if (stackInputs.length === 1) {
      copyFileSync(stackInputs[0], stackedPng);
    } else {
      const stackArgs = ['-y'];
      stackInputs.forEach((p) => stackArgs.push('-i', p));
      stackArgs.push(
        '-filter_complex',
        stackInputs.map((_, i) => `[${i}:v]scale=${WIDTH}:-1:flags=lanczos[v${i}]`).join(';') +
          ';' +
          stackInputs.map((_, i) => `[v${i}]`).join('') +
          `vstack=inputs=${stackInputs.length}`,
        stackedPng,
      );
      runFfmpeg(stackArgs);
    }

    let finalPath = stackedPng;
    if (mb(stackedPng) > MAX_BYTES) {
      finalPath = join(EXPORT, 'jam-wechat-long-stacked.jpg');
      pngToJpg(stackedPng, finalPath, 2);
    }

    const previewHtml = `<!DOCTYPE html>
<html lang="zh-CN"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Jam by Adam — 微信长图预览</title>
<style>
  body { margin: 0; background: #111; }
  .wrap { max-width: ${WIDTH}px; margin: 0 auto; }
  .wrap img { display: block; width: 100%; height: auto; vertical-align: top; }
</style></head><body><div class="wrap">
${uploadPieces.map((p) => `<img src="pieces/${p.name}" alt="${p.name}">`).join('\n')}
</div></body></html>`;
    writeFileSync(join(EXPORT, 'preview.html'), previewHtml);

    const manifest = {
      width: WIDTH,
      totalBytes: total,
      totalMB: (total / 1024 / 1024).toFixed(2),
      gifAssetsMB: (gifOnlyTotal / 1024 / 1024).toFixed(2),
      uploadOrder: uploadPieces.map((p) => ({
        file: `pieces/${p.name}`,
        type: p.type,
        sizeMB: mb(p.path).toFixed(2),
      })),
      individualGifs: VIDEOS.map((v) => ({
        label: v.label,
        file: `gifs/${v.key}.gif`,
        sizeMB: mb(gifMap[v.key].path).toFixed(2),
      })),
    };
    writeFileSync(join(EXPORT, 'manifest.json'), JSON.stringify(manifest, null, 2));

    if (existsSync(join(TMP, 'frames'))) rmSync(join(TMP, 'frames'), { recursive: true });

    console.log('\n✓ 导出完成\n');
    console.log('上传顺序（公众号图文按序插入）：');
    manifest.uploadOrder.forEach((item, i) => {
      console.log(`  ${i + 1}. ${item.file} (${item.type}, ${item.sizeMB} MB)`);
    });
    console.log('\n单独 GIF 素材：');
    manifest.individualGifs.forEach((item) => {
      console.log(`  · ${item.file} — ${item.label} (${item.sizeMB} MB)`);
    });
    console.log(`\n预览：export/wechat/preview.html`);
    console.log(`静态拼接预览：${finalPath} (${mb(finalPath).toFixed(2)} MB)`);
    console.log(`总大小（上传块合计）：${manifest.totalMB} MB`);
  } catch (err) {
    throw err;
  } finally {
    if (downloadServer) downloadServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
