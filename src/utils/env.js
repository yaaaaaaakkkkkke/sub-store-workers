import { version as substoreVersion } from '../../../Sub-Store/backend/package.json';
import { ENV } from '@/vendor/open-api';
import { pickPublicSubStoreEnv } from '@/utils/safe-env';

const {
    isNode,
    isQX,
    isLoon,
    isSurge,
    isStash,
    isShadowRocket,
    isLanceX,
    isEgern,
    isGUIforCores,
    isWorker,
} = ENV();

let backend = 'Workers';

let meta = {
    worker: {
        runtime: 'Cloudflare Workers',
    },
};
let feature = {};

const envObj = {
    backend,
    version: substoreVersion,
    feature,
    meta,
    isNode,
    isQX,
    isLoon,
    isSurge,
    isStash,
    isShadowRocket,
    isLanceX,
    isEgern,
    isGUIforCores,
    isWorker,
};

// 仅注入白名单内的 SUB_STORE_* 环境变量到 meta.worker.env，避免泄露路径密码和推送密钥
Object.defineProperty(meta, 'worker', {
    get() {
        const workerEnv = globalThis.__workerEnv || {};
        return {
            runtime: 'Cloudflare Workers',
            env: pickPublicSubStoreEnv(workerEnv),
        };
    },
    enumerable: true,
    configurable: true,
});

export default envObj;
