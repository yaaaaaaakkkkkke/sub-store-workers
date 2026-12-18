#!/usr/bin/env node
/**
 * 下载并解压 Sub-Store 官方前端正式 Release（dist.zip）到 frontend-dist/，
 * 供 Cloudflare Workers Static Assets 与后端同域部署。
 *
 * 环境变量：
 *   - SUB_STORE_FRONTEND_TAG: 指定版本 tag（默认 latest）
 *   - SKIP_FRONTEND_FETCH=1:  若本地已有 frontend-dist/index.html 则跳过下载
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'frontend-dist');
const VERSION_FILE = path.join(OUT_DIR, '.frontend-version');
const TMP_DIR = path.join(ROOT, '.upstream', 'frontend-tmp');

async function fetchJson(url) {
    const headers = {
        'User-Agent': 'sub-store-workers-build',
        Accept: 'application/vnd.github+json',
    };
    if (process.env.GITHUB_TOKEN) {
        headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }
    const resp = await fetch(url, { headers });
    if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} fetching ${url}`);
    }
    return resp.json();
}

async function downloadFile(url, dest) {
    const resp = await fetch(url, {
        headers: { 'User-Agent': 'sub-store-workers-build' },
        redirect: 'follow',
    });
    if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} downloading ${url}`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
}

function unzipArchive(zipPath, targetDir) {
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.mkdirSync(targetDir, { recursive: true });
    if (process.platform === 'win32') {
        execFileSync(
            'powershell',
            [
                '-NoProfile',
                '-Command',
                `Expand-Archive -Path '${zipPath.replace(/'/g, "''")}' -DestinationPath '${targetDir.replace(/'/g, "''")}' -Force`,
            ],
            { stdio: 'inherit' },
        );
    } else {
        try {
            execFileSync('unzip', ['-qo', zipPath, '-d', targetDir], {
                stdio: 'inherit',
            });
        } catch {
            execFileSync(
                'python3',
                [
                    '-c',
                    'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])',
                    zipPath,
                    targetDir,
                ],
                { stdio: 'inherit' },
            );
        }
    }
}

async function main() {
    const requestedTag = (process.env.SUB_STORE_FRONTEND_TAG || '').trim();
    const skipIfExists = ['1', 'true', 'yes'].includes(
        String(process.env.SKIP_FRONTEND_FETCH || '').toLowerCase(),
    );

    if (
        skipIfExists &&
        fs.existsSync(path.join(OUT_DIR, 'index.html'))
    ) {
        console.log('[frontend] 本地已存在 frontend-dist/index.html，跳过拉取');
        return;
    }

    const apiUrl = requestedTag
        ? `https://api.github.com/repos/sub-store-org/Sub-Store-Front-End/releases/tags/${encodeURIComponent(requestedTag)}`
        : 'https://api.github.com/repos/sub-store-org/Sub-Store-Front-End/releases/latest';

    let release;
    try {
        release = await fetchJson(apiUrl);
    } catch (e) {
        if (fs.existsSync(path.join(OUT_DIR, 'index.html'))) {
            console.warn(
                `[frontend] 获取 Release 元数据失败，沿用现有 frontend-dist: ${e.message}`,
            );
            return;
        }
        throw e;
    }

    const tag = release.tag_name;
    const currentVersion = fs.existsSync(VERSION_FILE)
        ? fs.readFileSync(VERSION_FILE, 'utf8').trim()
        : '';

    if (currentVersion === tag && fs.existsSync(path.join(OUT_DIR, 'index.html'))) {
        console.log(`[frontend] 已是最新版本 ${tag}，跳过重复下载`);
        return;
    }

    const distAsset = (release.assets || []).find((a) => a.name === 'dist.zip');
    if (!distAsset?.browser_download_url) {
        throw new Error(`Release ${tag} 缺少 dist.zip 附件`);
    }

    console.log(`[frontend] 正在下载 Sub-Store-Front-End ${tag}...`);
    const zipPath = path.join(TMP_DIR, 'dist.zip');
    const extractDir = path.join(TMP_DIR, 'extracted');
    await downloadFile(distAsset.browser_download_url, zipPath);
    unzipArchive(zipPath, extractDir);

    // dist.zip 内可能是 dist/index.html 或直接 index.html
    const sourceRoot = fs.existsSync(path.join(extractDir, 'dist', 'index.html'))
        ? path.join(extractDir, 'dist')
        : extractDir;

    if (!fs.existsSync(path.join(sourceRoot, 'index.html'))) {
        throw new Error('解压后的前端包未找到 index.html');
    }

    fs.rmSync(OUT_DIR, { recursive: true, force: true });
    fs.cpSync(sourceRoot, OUT_DIR, { recursive: true });
    fs.writeFileSync(VERSION_FILE, `${tag}\n`, 'utf8');
    fs.rmSync(TMP_DIR, { recursive: true, force: true });

    console.log(`[frontend] 已就绪: frontend-dist/ (v${tag})`);
}

main().catch((e) => {
    console.error(`[frontend] 拉取失败: ${e.message}`);
    process.exit(1);
});
