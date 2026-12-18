/**
 * 统一持久化存储适配器（Durable Object SQLite 优先，KV 自动回退 + 首次无损平滑迁移）。
 *
 * - 绑定了 SUB_STORE_DO：所有读写串行路由到单实例 SubStoreDO('primary')。
 *   首次发现 DO 尚未标记迁移且同时存在旧 SUB_STORE_DATA KV 时，自动把
 *   `sub-store`、`root`、`audit_logs` 拷贝进 DO（旧 KV 原样保留，绝不删除）。
 * - 仅绑定 SUB_STORE_DATA（如 Pages 或未启用 DO）：自动回退原生 KV。
 */

const DO_INSTANCE_NAME = 'primary';
const MIGRATION_MARKER_KEY = '__migrated_from_kv_v1';
const MIGRATE_KEYS = ['sub-store', 'root', 'audit_logs'];

let migrationChecked = false;

export function hasDurableObjectBinding(env) {
    return Boolean(
        env?.SUB_STORE_DO &&
            typeof env.SUB_STORE_DO.idFromName === 'function' &&
            typeof env.SUB_STORE_DO.get === 'function',
    );
}

export function hasKvBinding(env) {
    return Boolean(env?.SUB_STORE_DATA?.get && env?.SUB_STORE_DATA?.put);
}

export function hasAnyStorageBinding(env) {
    return hasDurableObjectBinding(env) || hasKvBinding(env);
}

export function resetStorageMigrationCache() {
    migrationChecked = false;
}

function getDoStub(env) {
    const id = env.SUB_STORE_DO.idFromName(DO_INSTANCE_NAME);
    return env.SUB_STORE_DO.get(id);
}

async function doGet(stub, key) {
    const resp = await stub.fetch(
        `https://sub-store-do.internal/get?key=${encodeURIComponent(key)}`,
        { method: 'GET' },
    );
    if (resp.status === 404) return null;
    if (!resp.ok) {
        throw new Error(`DO get(${key}) failed: HTTP ${resp.status}`);
    }
    return resp.text();
}

async function doPut(stub, key, value) {
    const resp = await stub.fetch(
        `https://sub-store-do.internal/put?key=${encodeURIComponent(key)}`,
        { method: 'PUT', body: String(value) },
    );
    if (!resp.ok) {
        throw new Error(`DO put(${key}) failed: HTTP ${resp.status}`);
    }
}

async function ensureKvMigratedToDo(env, stub) {
    if (migrationChecked || !hasKvBinding(env)) return;

    const marker = await doGet(stub, MIGRATION_MARKER_KEY);
    if (marker) {
        migrationChecked = true;
        return;
    }

    const existingMain = await doGet(stub, 'sub-store');
    if (existingMain) {
        await doPut(stub, MIGRATION_MARKER_KEY, new Date().toISOString());
        migrationChecked = true;
        return;
    }

    const entries = {};
    for (const key of MIGRATE_KEYS) {
        try {
            const raw = await env.SUB_STORE_DATA.get(key, { type: 'text' });
            if (typeof raw === 'string' && raw.length > 0) {
                entries[key] = raw;
            }
        } catch (e) {
            console.warn(`[Storage] 读取旧 KV(${key}) 失败: ${e?.message ?? e}`);
        }
    }

    if (Object.keys(entries).length > 0) {
        const resp = await stub.fetch('https://sub-store-do.internal/migrate-batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ entries }),
        });
        if (resp.ok) {
            const summary = await resp.json().catch(() => ({}));
            console.log(
                `[Storage] 已自动从 KV 迁移 ${summary.inserted ?? Object.keys(entries).length} 个 key 到 Durable Object (SQLite)`,
            );
        }
    }

    await doPut(stub, MIGRATION_MARKER_KEY, new Date().toISOString());
    migrationChecked = true;
}

/**
 * 创建与 KV 兼容的异步 get/put 适配器。
 *
 * @param {Record<string, unknown>} env
 */
export function createStorageAdapter(env) {
    if (hasDurableObjectBinding(env)) {
        const stub = getDoStub(env);
        return {
            engine: 'durable-object',
            async get(key) {
                await ensureKvMigratedToDo(env, stub);
                return doGet(stub, key);
            },
            async put(key, value) {
                await ensureKvMigratedToDo(env, stub);
                return doPut(stub, key, value);
            },
        };
    }

    if (hasKvBinding(env)) {
        const kv = env.SUB_STORE_DATA;
        return {
            engine: 'kv',
            async get(key, opts) {
                return kv.get(key, opts);
            },
            async put(key, value) {
                return kv.put(key, value);
            },
        };
    }

    return null;
}

export function describeStorageStatus(env) {
    const doBound = hasDurableObjectBinding(env);
    const kvBound = hasKvBinding(env);
    return {
        engine: doBound ? 'durable-object' : kvBound ? 'kv' : 'none',
        doBound,
        kvBound,
        binding: doBound ? 'SUB_STORE_DO' : 'SUB_STORE_DATA',
    };
}
