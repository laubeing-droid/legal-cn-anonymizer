"use strict";
window.__ModuleLoader__.load({ id: 'legal-cn-anonymizer', factory: require => {
        const react = require('react'), h = react.createElement;
        const style = { border: '1px solid var(--ds-border)', borderRadius: '12px', padding: '10px 12px', fontSize: '14px', lineHeight: '1.625', fontFamily: 'inherit', overflowWrap: 'anywhere', color: 'var(--ds-text)', background: 'var(--ds-surface-card)' };
        const notice = () => h('small', null, '文书只在本机处理。核对并签署后领取副本，还原稿只在本机查看。');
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
                return h('div', { 'data-slot-ui': 'legal-cn-anonymizer-toolview', style }, h('strong', null, '待本地复核'), h('p', null, localLink(value.reviewUrl, '打开本地复核')), h('p', null, '签署后回到「隐私脱敏」，点「继续任务」并填入下方任务编号。'), h('code', null, typeof value.jobId === 'string' && /^job_[A-Za-z0-9_-]{1,80}$/.test(value.jobId) ? value.jobId : ''), notice());
            if (value.status === 'done' && value.exitCode === 0 && typeof value.sanitizedText === 'string')
                return h('div', { 'data-slot-ui': 'legal-cn-anonymizer-toolview', style }, h('strong', null, '已领取签署脱敏稿'), h('pre', { style: { whiteSpace: 'pre-wrap', maxHeight: '300px', overflow: 'auto' } }, value.sanitizedText), h('p', null, '本机映射文件名　', typeof value.mapHandle === 'string' && /^[A-Za-z0-9_-]+\.map\.json$/.test(value.mapHandle) ? value.mapHandle : ''), notice());
            return h('div', { style }, '本地操作尚未完成，请在「隐私脱敏」里检查任务状态。');
        };
        const restoreCard = (props) => {
            const value = props?.value;
            if (!value || typeof value !== 'object')
                return h('div', { style }, '等待本地还原结果');
            const link = localLink(value.restoreUrl, '在本机查看还原稿');
            if (!link || !((value.status === 'done' && value.exitCode === 0) || (value.status === 'partial' && value.exitCode === 6)))
                return h('div', { style }, '本地还原尚未完成，请在「隐私脱敏」里检查任务状态。');
            return h('div', { 'data-slot-ui': 'legal-cn-anonymizer-restore-toolview', style }, h('strong', null, value.status === 'partial' ? '还原稿含未匹配代号' : '本地还原稿'), h('p', null, link), h('p', null, '原值不会显示在工具卡或发给模型。'));
        };
        const page = () => {
            const [text, setText] = react.useState('');
            const [job, setJob] = react.useState('');
            const [review, setReview] = react.useState('');
            const [mapping, setMapping] = react.useState('');
            const [signed, setSigned] = react.useState(null);
            const [restored, setRestored] = react.useState(null);
            const [pending, setPending] = react.useState(false);
            const [message, setMessage] = react.useState('');
            const [mode, setMode] = react.useState('start');
            const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
                && ['http:', 'https:'].includes(location.protocol);
            const field = { display: 'block', width: '100%', boxSizing: 'border-box', padding: 10, margin: '4px 0 12px',
                border: '1px solid var(--ds-border, #a3b2b3)', borderRadius: 8, color: 'inherit', background: 'inherit', font: 'inherit' };
            const button = (label, click, primary = false, disabled = false) => h('button', {
                type: 'button', disabled: disabled || pending, onClick: click, style: {
                    padding: '8px 12px', borderRadius: 8, margin: '0 6px 8px 0', font: 'inherit',
                    color: primary ? 'var(--ds-surface-card, Canvas)' : 'inherit', background: primary ? 'var(--ds-text, CanvasText)' : 'transparent',
                    border: primary ? '1px solid var(--ds-text, CanvasText)' : '1px solid var(--ds-border, #a3b2b3)',
                    opacity: disabled || pending ? .6 : 1, cursor: disabled || pending ? 'default' : 'pointer',
                },
            }, label);
            function reset(next) {
                setMode(next);
                setSigned(null);
                setText('');
                setReview('');
                setJob('');
                setMapping('');
                setRestored(null);
                setMessage('');
            }
            function saveSigned() {
                if (!signed)
                    return;
                const url = URL.createObjectURL(new Blob([signed.text], { type: 'text/plain;charset=utf-8' }));
                const link = document.createElement('a');
                link.href = url;
                link.download = signed.file;
                link.click();
                setMessage('请在浏览器下载记录中查收，仅发送签署稿。');
                setTimeout(() => URL.revokeObjectURL(url), 30000);
            }
            async function submit() {
                if (!local || pending)
                    return;
                const restore = mode === 'restore';
                const payload = restore ? { text, mapHandle: mapping.trim() } : mode === 'resume' ? { jobId: job.trim() } : { text };
                setPending(true);
                setRestored(null);
                setMessage(restore ? '正在本机还原…' : mode === 'resume' ? '正在核对签署结果…' : '正在本机识别，请稍候…');
                try {
                    const response = await fetch(location.origin + '/api/legal-cn-anonymizer/' + (restore ? 'rehydrate' : 'scrub'), {
                        method: 'POST', mode: 'same-origin', redirect: 'error', cache: 'no-store',
                        headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
                    });
                    const data = await response.json();
                    if (!response.ok || data.ok !== true) {
                        const errors = {
                            model_unavailable: '缺少可验证的本地模型，请检查安装包。',
                            job_already_received: '本任务已领取过，请使用先前保存的签署稿。',
                            signed_mapping_mismatch: '映射与签署记录不一致，请检查私有库或从备份恢复。',
                            job_id_invalid: '请填写有效的任务编号。', job_not_found: '找不到任务，请核对编号及使用的资料库。',
                            map_handle_invalid: '请填写领取时提供的映射文件名。', map_unavailable: '找不到本机映射，请核对文件名及资料库。',
                            text_too_long: '单次最多处理 20 万字，请分段处理。', delivery_blocked: '交付检查未通过，请返回复核页处理提示。',
                            anonymizer_root_not_configured: '请先在插件设置中选择本地引擎目录。',
                            anonymizer_engine_dist_missing: '未找到本地引擎，请检查安装目录。',
                        };
                        setMessage(errors[data.error] ?? '未完成，请检查本地引擎、资料库及任务状态。');
                        return;
                    }
                    if (restore && localLink(data.restoreUrl, '')) {
                        setRestored(data);
                        setMessage('请在 15 分钟内打开本机还原稿。');
                        return;
                    }
                    if (data.status === 'review_required' && data.deliveryAvailable === false && localLink(data.reviewUrl, '')) {
                        setMode('resume');
                        setText('');
                        setJob(data.jobId);
                        setReview(data.reviewUrl);
                        setMessage('请打开复核页逐项核对并签署，随后回到这里领取。');
                        return;
                    }
                    if (mode === 'resume' && data.status === 'done' && data.jobId === job.trim() && typeof data.sanitizedText === 'string') {
                        setSigned({ text: data.sanitizedText, file: '脱敏稿-' + crypto.randomUUID().slice(0, 8) + '.txt' });
                        setText(data.sanitizedText);
                        setMapping(data.mapHandle);
                        setMode('restore');
                        setReview('');
                        setMessage('已领取签署稿。请保存签署稿和映射文件名，本任务仅可领取一次。');
                        return;
                    }
                    setMessage('收到意外结果，请核对本机引擎版本。');
                }
                catch {
                    setMessage('未收到本机响应，请确认服务仍在运行。');
                }
                finally {
                    setPending(false);
                }
            }
            if (!local)
                return h('section', { style }, '请在本机打开宿主后处理材料。远程页面不可提交文书。');
            const invalid = mode === 'resume' ? !job.trim() : !text.trim() || text.length > 200000 || (mode === 'restore' && !mapping.trim());
            return h('section', { 'data-slot-ui': 'legal-cn-anonymizer-page', 'aria-label': '隐私脱敏', 'aria-busy': pending, style: { ...style, fontSize: 14, overflowWrap: 'anywhere' } }, h('h2', { style: { fontSize: 18, marginTop: 0, marginBottom: 6 } }, '隐私脱敏'), h('p', { style: { marginTop: 0 } }, mode === 'resume' ? '核对并签署后，回到这里领取副本。' : mode === 'restore' ? '还原结果仅在本机打开，请勿转发本机链接。' : '粘贴文字，确认遮盖范围，然后另存副本。'), signed && button('保存签署稿', saveSigned, true), mode === 'resume' ? h('label', null, '本机任务编号', h('input', { style: field, value: job, disabled: pending,
                autoComplete: 'off', spellCheck: false, onChange: (e) => { setJob(e.target.value); setReview(''); setMessage(''); } }))
                : h('label', null, mode === 'restore' ? '脱敏稿或含代号的回复' : '粘贴待处理的文书', h('textarea', { style: { ...field, resize: 'vertical', minHeight: 150 }, value: text, disabled: pending,
                    autoComplete: 'off', spellCheck: false, onChange: (e) => { setText(e.target.value); setRestored(null); setMessage(''); } })), mode === 'restore' && h('label', null, '本机映射文件名', h('input', { style: field, value: mapping, disabled: pending, autoComplete: 'off',
                spellCheck: false, onChange: (e) => { setMapping(e.target.value); setRestored(null); setMessage(''); } })), h('p', { role: 'status' }, text.length > 200000 ? '单次最多处理 20 万字，请分段处理。' : message), review && h('p', null, localLink(review, '打开本地复核 ↗')), restored && restoreCard({ value: restored }), button(({ start: '开始识别', resume: '领取签署稿', restore: '生成本机还原稿' })[mode], submit, true, invalid), mode === 'start' ? button('继续任务', () => { if (!text || confirm('继续已有任务会清空输入框。确认继续吗？'))
                reset('resume'); }) : button('清空并新建', () => {
                if ((!text && !signed) || confirm('清空后请用已保存的副本继续。确认清空吗？'))
                    reset('start');
            }), mode === 'start' && button('还原代号', () => { setMode('restore'); setMessage(''); }), h('div', null, notice()));
        };
        return { name: 'legal-cn-anonymizer', inject: ['slots'], apply(ctx) {
                ctx.slots.inject('sidebar.pages', () => ctx.slots.register({ name: 'sidebar.pages', key: 'legal-cn-anonymizer', id: 'legal-cn-anonymizer-page', order: 40, label: () => '隐私脱敏' }, page));
                ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({ name: 'tool.call.toolview', key: 'pii_scrub_text', id: 'legal-cn-anonymizer-toolview', order: 40 }, scrubCard));
                ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({ name: 'tool.call.toolview', key: 'pii_rehydrate_text', id: 'legal-cn-anonymizer-restore-toolview', order: 40 }, restoreCard));
            } };
    } });
