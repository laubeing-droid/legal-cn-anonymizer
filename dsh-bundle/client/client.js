"use strict";
window.__ModuleLoader__.load({ id: 'legal-cn-anonymizer', factory: require => {
        const react = require('react'), h = react.createElement;
        const style = { border: '1px solid var(--ds-border)', borderRadius: '12px', padding: '10px 12px', fontSize: '13px', lineHeight: '1.7', color: 'var(--ds-text)', background: 'var(--ds-surface-card)' };
        const notice = () => h('small', null, '自动识别仍须本地复核；完成签署后领取脱敏稿。还原稿只在本机查看。');
        const localLink = (value, label) => {
            if (typeof value !== 'string')
                return null;
            try {
                const url = new URL(value);
                if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password)
                    return null;
            }
            catch {
                return null;
            }
            return h('a', { href: value, target: '_blank', rel: 'noopener noreferrer' }, label);
        };
        const scrubCard = (props) => {
            const value = props?.value;
            if (!value || typeof value !== 'object')
                return h('div', { style }, '等待本地工具结果');
            if (value.status === 'review_required' && value.deliveryAvailable === false)
                return h('div', { 'data-slot-ui': 'legal-cn-anonymizer-toolview', style }, h('strong', null, '待本地复核'), h('p', null, localLink(value.reviewUrl, '打开本地复核')), h('p', null, '完成逐项复核并签署后，再调用 pii_scrub_text，仅传 jobId 领取。'), h('code', null, typeof value.jobId === 'string' && /^job_[A-Za-z0-9_-]{1,80}$/.test(value.jobId) ? value.jobId : ''), notice());
            if (value.status === 'done' && value.exitCode === 0 && typeof value.sanitizedText === 'string')
                return h('div', { 'data-slot-ui': 'legal-cn-anonymizer-toolview', style }, h('strong', null, '已领取签署脱敏稿'), h('pre', { style: { whiteSpace: 'pre-wrap', maxHeight: '300px', overflow: 'auto' } }, value.sanitizedText), h('p', null, 'mapHandle：', typeof value.mapHandle === 'string' && /^[A-Za-z0-9_-]+\.map\.json$/.test(value.mapHandle) ? value.mapHandle : ''), notice());
            return h('div', { style }, '本地操作尚未完成，请查看工具返回的具名错误。');
        };
        const restoreCard = (props) => {
            const value = props?.value;
            if (!value || typeof value !== 'object')
                return h('div', { style }, '等待本地还原结果');
            const link = localLink(value.restoreUrl, '在本机查看还原稿');
            if (!link || !((value.status === 'done' && value.exitCode === 0) || (value.status === 'partial' && value.exitCode === 6)))
                return h('div', { style }, '本地还原尚未完成，请查看工具返回的具名错误。');
            return h('div', { 'data-slot-ui': 'legal-cn-anonymizer-restore-toolview', style }, h('strong', null, value.status === 'partial' ? '还原稿含未匹配代号' : '本地还原稿'), h('p', null, link), h('p', null, '原值不会显示在工具卡或发给模型。'));
        };
        return { name: 'legal-cn-anonymizer', inject: ['slots'], apply(ctx) {
                ctx.slots.inject('sidebar.pages', () => ctx.slots.register({ name: 'sidebar.pages', key: 'legal-cn-anonymizer', id: 'legal-cn-anonymizer-page', order: 40, label: () => '隐私脱敏' }, () => h('div', { 'data-slot-ui': 'legal-cn-anonymizer-page', style }, h('strong', null, '隐私脱敏'), h('p', null, '使用 pii_scrub_text 提交文本，打开本地复核链接；完成复核与签署后，用 jobId 领取。需要还原时，pii_rehydrate_text 提供只在本机打开的还原稿。'), notice())));
                ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({ name: 'tool.call.toolview', key: 'pii_scrub_text', id: 'legal-cn-anonymizer-toolview', order: 40 }, scrubCard));
                ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({ name: 'tool.call.toolview', key: 'pii_rehydrate_text', id: 'legal-cn-anonymizer-restore-toolview', order: 40 }, restoreCard));
            } };
    } });
