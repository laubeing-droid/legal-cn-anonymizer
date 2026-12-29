import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
// The DSH SDK requires an output schema and a model-facing renderer.
// The local viewer tokens belong solely to the client cards.
const localOutput = {
    schema: { type: 'object', additionalProperties: true },
    render(_args, value) {
        const text = JSON.stringify(value, ['status', 'exitCode', 'jobId', 'deliveryAvailable', 'sanitizedText',
            'mapHandle', 'reportHandle', 'restoredChars', 'leftoverCount', 'notice', 'error']);
        return [{ type: 'text', text }];
    },
};
export const name = 'legal-cn-anonymizer';
export const inject = ['tools', 'connection'];
const NOTICE = '提交后在本机复核并签署，再用 jobId 领取；还原稿只在本机查看，原值不进入工具返回。';
class BundleError extends Error {
    anonymizerStatus;
    constructor(code, anonymizerStatus = 400) {
        super(code);
        this.anonymizerStatus = anonymizerStatus;
        this.name = 'AnonymizerBundleError';
    }
}
const PUBLIC_ERRORS = new Set(['text_required', 'text_too_long', 'job_id_invalid', 'job_scope_invalid', 'job_not_ready', 'job_already_received', 'job_not_found', 'job_record_corrupt', 'job_record_schema_unsupported', 'delivery_blocked', 'signed_plan_required', 'signed_mapping_mismatch', 'signed_output_mismatch', 'map_handle_invalid', 'map_unavailable', 'policy_invalid', 'vault_not_configured', 'service_closed', 'model_unavailable', 'ner_disabled']);
function publicError(error) {
    if (error instanceof BundleError)
        return error;
    if (error instanceof Error) {
        const known = error, code = typeof known.code === 'string' ? known.code : error.message;
        if (PUBLIC_ERRORS.has(code))
            return new BundleError(code, typeof known.anonymizerStatus === 'number' && [400, 404, 409, 503].includes(known.anonymizerStatus) ? known.anonymizerStatus : code === 'job_not_found' ? 404 : 503);
    }
    return new BundleError('anonymizer_operation_failed', 503);
}
function localUrl(value) {
    if (typeof value !== 'string')
        return false;
    try {
        const url = new URL(value);
        return url.protocol === 'http:' && url.hostname === '127.0.0.1' && !url.username && !url.password;
    }
    catch {
        return false;
    }
}
const jobIdValid = (value) => typeof value === 'string' && /^job_[A-Za-z0-9_-]{1,80}$/.test(value);
/** Lazy configured-repository loading. No alternate engine or subprocess path. */
export function createAnonymizerService(config = {}) {
    const root = String(config.anonymizerRoot ?? process.env.JUSCITE_ANONYMIZER_ROOT ?? '').trim();
    const entry = !root ? '' : existsSync(join(root, 'PORTABLE.json'))
        ? join(root, 'app', 'dist', 'index.js')
        : join(root, 'packages', 'engine', 'dist', 'index.js');
    let pending, closed = false, loadFailure;
    const load = async () => {
        if (closed)
            throw new BundleError('service_closed', 503);
        pending ??= (async () => {
            if (!root)
                throw new BundleError('anonymizer_root_not_configured', 503);
            if (!existsSync(entry))
                throw new BundleError('anonymizer_engine_dist_missing', 503);
            let mod;
            try {
                mod = await import(pathToFileURL(entry).href);
            }
            catch {
                throw new BundleError('anonymizer_engine_import_failed', 503);
            }
            if (typeof mod.createLocalAnonymizerService !== 'function')
                throw new BundleError('anonymizer_engine_contract_invalid', 503);
            const service = mod.createLocalAnonymizerService({ vaultDir: String(config.vaultDir ?? process.env.JUSCITE_ANONYMIZER_VAULT ?? join(homedir(), '.legal-cn-anonymizer', 'dsh-vault')), ...(config.policy ? { policy: config.policy } : {}) });
            if (!service || typeof service.scrub !== 'function' || typeof service.rehydrate !== 'function' || typeof service.close !== 'function')
                throw new BundleError('anonymizer_engine_contract_invalid', 503);
            return service;
        })().catch(error => { loadFailure = publicError(error).message; throw publicError(error); });
        const service = await pending;
        if (closed)
            throw new BundleError('service_closed', 503);
        return service;
    };
    return {
        status() { const reason = loadFailure ?? (!root ? 'anonymizer_root_not_configured' : !existsSync(entry) ? 'anonymizer_engine_dist_missing' : undefined); return { configured: !closed && !reason, engine: 'local', ...(closed ? { reason: 'service_closed' } : reason ? { reason } : {}), notice: NOTICE }; },
        async scrub(input = {}) {
            if ((input.text !== undefined) === (input.jobId !== undefined))
                throw new BundleError('scrub_text_or_job_required');
            if (input.text !== undefined && (typeof input.text !== 'string' || !input.text.length))
                throw new BundleError('text_required');
            if (input.jobId !== undefined && !jobIdValid(input.jobId))
                throw new BundleError('job_id_invalid');
            try {
                const service = await load(), value = await service.scrub(input);
                if (value.status === 'review_required' && jobIdValid(value.jobId) && localUrl(value.reviewUrl) && value.deliveryAvailable === false)
                    return { status: 'review_required', jobId: value.jobId, reviewUrl: value.reviewUrl, deliveryAvailable: false, notice: NOTICE };
                if (input.jobId !== undefined && value.status === 'done' && value.jobId === input.jobId && value.exitCode === 0 && typeof value.sanitizedText === 'string' && value.mapHandle === `${input.jobId}.map.json` && value.reportHandle === `${input.jobId}.report.md`)
                    return { status: 'done', jobId: input.jobId, mapHandle: value.mapHandle, reportHandle: value.reportHandle, sanitizedText: value.sanitizedText, exitCode: 0, notice: NOTICE };
                throw new BundleError('anonymizer_review_contract_invalid', 503);
            }
            catch (error) {
                throw publicError(error);
            }
        },
        async rehydrate(input = {}) {
            if (typeof input.text !== 'string' || !input.text.length)
                throw new BundleError('text_required');
            if (typeof input.mapHandle !== 'string' || !/^[A-Za-z0-9_-]+\.map\.json$/.test(input.mapHandle))
                throw new BundleError('map_handle_invalid');
            try {
                const service = await load(), value = await service.rehydrate(input);
                if ((value.status !== 'done' || value.exitCode !== 0) && (value.status !== 'partial' || value.exitCode !== 6) || !localUrl(value.restoreUrl) || !Number.isInteger(value.restoredChars) || Number(value.restoredChars) < 0 || !Number.isInteger(value.leftoverCount) || Number(value.leftoverCount) < 0)
                    throw new BundleError('anonymizer_restore_contract_invalid', 503);
                return { status: value.status, exitCode: value.exitCode, restoreUrl: value.restoreUrl, restoredChars: value.restoredChars, leftoverCount: value.leftoverCount, ...(value.status === 'partial' ? { error: 'unrestored_tokens' } : {}) };
            }
            catch (error) {
                throw publicError(error);
            }
        },
        async close() { if (closed)
            return; closed = true; if (pending) {
            const [result] = await Promise.allSettled([pending]);
            if (result.status === 'fulfilled')
                await result.value.close(); /* failed imports created no service to dispose */
        } }
    };
}
/** The host supplies the author DSL only at mount time. */
export async function apply(ctx, config = {}) {
    const { defineTool } = await import('@deepseek-ai/dsh-tools').catch(() => { throw new BundleError('dsh_tools_absent', 503); });
    const connection = ctx.connection;
    if (!connection || typeof connection.fetch?.register !== 'function')
        throw new BundleError('dsh_connection_absent', 503);
    const service = createAnonymizerService(config);
    ctx.effect(() => () => service.close());
    ctx.tools.register(defineTool({ output: localOutput, name: 'pii_scrub_text', description: '提交文本取得本地复核链接；逐项复核并签署后，用同一工具传 jobId 领取脱敏稿。text 与 jobId 二选一。', parameters: { text: { type: 'string', description: '首次提交的文本' }, jobId: { type: 'string', description: '继续复核或领取签署稿的任务标识' } }, execute(args) { return service.scrub({ text: args?.text, jobId: args?.jobId }); } }));
    ctx.tools.register(defineTool({ output: localOutput, name: 'pii_rehydrate_text', description: '用本机映射还原代号，返回本地还原稿链接和计数；原值不进入工具返回。', parameters: { text: { type: 'string', required: true, description: '含代号的文本' }, mapHandle: { type: 'string', required: true, description: '此前领取的映射句柄' } }, execute(args) { return service.rehydrate({ text: args?.text, mapHandle: args?.mapHandle }); } }));
    {
        const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
        const route = (path, methods, handler) => ctx.effect(() => connection.fetch.register({ path: `/api/legal-cn-anonymizer/${path}`, methods, requestBody: 'buffered', fetch: async (request) => { try {
                const origin = request.headers.get('origin');
                if (origin && origin !== new URL(request.url).origin)
                    throw new BundleError('anonymizer_origin_rejected', 403);
                return json({ ok: true, ...await handler(request) });
            }
            catch (error) {
                const failure = publicError(error);
                return json({ ok: false, error: failure.message }, failure.anonymizerStatus);
            } } }), `legal-cn-anonymizer:${path}`);
        route('state', ['GET', 'HEAD'], async () => service.status());
        route('scrub', ['POST'], async (request) => service.scrub(await request.json()));
        route('rehydrate', ['POST'], async (request) => service.rehydrate(await request.json()));
    }
}
