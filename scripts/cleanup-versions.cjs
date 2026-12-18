#!/usr/bin/env node
/**
 * 清理 Cloudflare Workers 历史 Versions（默认保留最近 5 个 + 当前正在服务流量的版本）。
 *
 * 环境变量：
 *   - CLOUDFLARE_API_TOKEN  （必填）
 *   - CLOUDFLARE_ACCOUNT_ID （必填）
 *   - WORKER_NAME           （可选，默认 sub-store-workers）
 *   - KEEP_VERSIONS         （可选，默认 5，最少 1）
 *   - DRY_RUN               （可选，设为 true/1 时只打印不删除）
 */

const ACCOUNT_ID = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
const API_TOKEN = (process.env.CLOUDFLARE_API_TOKEN || '').trim();
const WORKER_NAME = (process.env.WORKER_NAME || 'sub-store-workers').trim();
const KEEP_VERSIONS = Math.max(1, parseInt(process.env.KEEP_VERSIONS || '5', 10) || 5);
const DRY_RUN = ['1', 'true', 'yes'].includes(
    String(process.env.DRY_RUN || '').trim().toLowerCase(),
);

if (!ACCOUNT_ID || !API_TOKEN) {
    console.error('[cleanup] 缺少 CLOUDFLARE_ACCOUNT_ID 或 CLOUDFLARE_API_TOKEN');
    process.exit(1);
}

const API_BASE = 'https://api.cloudflare.com/client/v4';
const HEADERS = {
    Authorization: `Bearer ${API_TOKEN}`,
    'Content-Type': 'application/json',
};

async function cfRequest(method, path) {
    const resp = await fetch(`${API_BASE}${path}`, {
        method,
        headers: HEADERS,
    });
    const text = await resp.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch {
        json = null;
    }
    if (!resp.ok || json?.success === false) {
        const detail = json?.errors?.map((e) => `${e.code}:${e.message}`).join(', ') || text.slice(0, 200);
        throw new Error(`${method} ${path} -> HTTP ${resp.status}: ${detail}`);
    }
    return json;
}

async function getActiveVersionIds() {
    const active = new Set();
    try {
        const data = await cfRequest(
            'GET',
            `/accounts/${ACCOUNT_ID}/workers/scripts/${encodeURIComponent(WORKER_NAME)}/deployments`,
        );
        const deployments = data?.result?.deployments || [];
        // 最新一条 deployment 为当前正在承载流量的部署（含渐进发布的双版本）
        const latest = deployments[0];
        for (const v of latest?.versions || []) {
            if (v?.version_id) active.add(v.version_id);
        }
    } catch (e) {
        console.warn(`[cleanup] 获取当前活跃部署失败（仍按最新前 ${KEEP_VERSIONS} 个保护）: ${e.message}`);
    }
    return active;
}

async function listAllVersions() {
    const all = [];
    let page = 1;
    const perPage = 50;
    while (true) {
        const data = await cfRequest(
            'GET',
            `/accounts/${ACCOUNT_ID}/workers/workers/${encodeURIComponent(WORKER_NAME)}/versions?page=${page}&per_page=${perPage}`,
        );
        const items = Array.isArray(data?.result) ? data.result : data?.result?.items || [];
        if (items.length === 0) break;
        all.push(...items);
        const totalPages = data?.result_info?.total_pages;
        if ((totalPages && page >= totalPages) || items.length < perPage) break;
        page++;
    }
    // 按版本号从新到旧排序
    all.sort((a, b) => (Number(b.number) || 0) - (Number(a.number) || 0));
    return all;
}

async function main() {
    const activeIds = await getActiveVersionIds();
    const versions = await listAllVersions();
    console.log(
        `[cleanup] Worker=${WORKER_NAME} 总版本=${versions.length}，保留最新=${KEEP_VERSIONS}，活跃版本=${activeIds.size}${DRY_RUN ? ' (DRY_RUN)' : ''}`,
    );

    const keepIds = new Set(activeIds);
    for (const v of versions.slice(0, KEEP_VERSIONS)) {
        keepIds.add(v.id);
    }

    const toDelete = versions.filter((v) => !keepIds.has(v.id));
    if (toDelete.length === 0) {
        console.log('[cleanup] 无需清理');
        return;
    }

    let deleted = 0;
    let failed = 0;
    for (const v of toDelete) {
        if (DRY_RUN) {
            console.log(`[cleanup][dry-run] 将删除 #${v.number} (${v.id})`);
            deleted++;
            continue;
        }
        try {
            await cfRequest(
                'DELETE',
                `/accounts/${ACCOUNT_ID}/workers/workers/${encodeURIComponent(WORKER_NAME)}/versions/${encodeURIComponent(v.id)}`,
            );
            deleted++;
        } catch (e) {
            failed++;
            console.warn(`[cleanup] 删除 #${v.number} (${v.id}) 失败: ${e.message}`);
        }
    }

    console.log(
        `[cleanup] 完成：已清理 ${deleted} 个旧版本，失败 ${failed} 个，剩余约 ${versions.length - deleted} 个`,
    );
}

main().catch((e) => {
    console.error(`[cleanup] 执行失败: ${e.message}`);
    process.exit(1);
});
