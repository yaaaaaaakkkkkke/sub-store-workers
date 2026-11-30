import { createAgePublicKeyConfig } from '../../../Sub-Store/backend/src/restful/age-output';
import { AGE_PUBLIC_KEY } from '@/utils/age';
import { getRequestShareToken } from '@/restful/token';

export * from '../../../Sub-Store/backend/src/restful/age-output';

// Workers dispatches in-process: there is no trusted proxy header. The only
// share-specific recipient is the one granted for this request and resource.
export function resolveShareAgeConfig({ req, type, name }) {
    if (!req?.path?.startsWith('/share/')) return undefined;
    return createAgePublicKeyConfig(getRequestShareToken(req, type, name)?.[AGE_PUBLIC_KEY]);
}
