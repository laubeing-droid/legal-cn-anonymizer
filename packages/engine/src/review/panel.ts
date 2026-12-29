import { adjustmentWindow } from "./adjust.ts";
import { patchRanges } from "./patch-ranges.ts";
import { imageLabelScript, familyStyle, familyScript, coordinateScript } from "./family.ts";
// Review panel page (ticket 36): the standalone local review UI, landed from
// the audited 脱敏复核台 prototype (Juscite v3 tokens, entity-granular
// review). Single self-contained HTML page (no external assets, offline) —
// served by the local review server at "/"; it talks to the same-origin JSON
// API only and mutating posts carry the write-origin guard header.
//
// Mapping from the prototype to this page (decisions recorded in ticket 36):
//   确认粒度   by entity, expandable per occurrence (ticket-29 confirm_group
//              is the backend; the card confirms the entity, the expanded
//              rows address single occurrences).
//   默认处置   identity information defaults to codes — the page only renders
//              the machine default the session already proposes (ticket 28).
//   一键全部确认 not built (deliberately absent, as in the prototype).
//   来源标签   the page shows 规则/模型/默认遮/同写法传播/人工 directly from
//              the provenance field (writingPropagation is the new value).
//   落地形态   this standalone local page; the DSH panel comes later and
//              dsh.ts is untouched.
// The prototype's entry/processing stages belong to the CLI run (the review
// server starts with detection already done), so the page opens in review;
// the honest in-page processing window is the apply/export step, which can
// be stopped (server closes the session fail-closed before publishing).
// Walkthrough additions landed here: per-type default disposition, the code
// table as a table, resizable panes, stop during processing. Search-to-mark
// and change-type are deliberately deferred; historical matter codes are not
// in scope. Ticket-30 interception detail (banner + jump), ticket-32 embedded
// images and box-select patching keep their contracts verbatim.

export const PANEL_HTML = `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>材料脱敏 · 复核台</title>
<style>
/* 令牌取自 design-system/juscite.md（Juscite v3 · 2026-11-28） */
:root{
  color-scheme:light;
  --font-ui:MiSans,"MiSans L3","Microsoft YaHei UI","PingFang SC","Noto Sans CJK SC",ui-sans-serif,system-ui,sans-serif;
  --font-mono:SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono","Courier New",MiSans,"MiSans L3","Microsoft YaHei UI","PingFang SC","Noto Sans CJK SC",ui-monospace,monospace;
  --accent:var(--primary);
  --fs-base:14px; --fs-sm:12px; --fs-xs:10px; --fs-caption:13px; --fs-lg:16px; --fs-xl:18px;
  --sp-unit:4px; --sp-inline:8px; --sp-compact:12px; --sp-panel:16px; --sp-section:20px; --sp-section-wide:24px;
  --radius-sm:4px; --radius-md:6px; --radius-lg:8px; --radius-xl:12px; --radius-2xl:16px;
  --motion-control:150ms; --motion-float:100ms;
  --ease-control:cubic-bezier(0.4,0,0.2,1);
  --primary:#000000; --primary-foreground:#FFFFFF;
  --background:#F8F8F8; --header:#FFFFFF; --sidebar:#F0F0F0;
  --surface:rgba(13,13,13,0.03); --hover:rgba(13,13,13,0.05); --card:#FFFFFF; --secondary:#E6E6E6;
  --text:#171717; --text-muted:rgba(23,23,23,0.70); --text-faint:rgba(23,23,23,0.40);
  --border:rgba(13,13,13,0.10); --border-hover:rgba(13,13,13,0.15);
  --tag:#E6E6E6;
  --confirmation:#EAF7EE; --on-confirmation:#166B32;
  --success:#1E8A3E;
  --warning-surface:rgba(224,123,0,0.12); --on-warning-surface:#914E00;
  --danger:#E03131; --danger-surface:rgba(224,49,49,0.10); --on-danger-surface:#B42020;
  --find-highlight:#FFF4EB; --find-highlight-active:#FFB26B;
  --tooltip:#F0F0F0; --tooltip-text:#0D0D0D;
  --shadow-xs:0 1px 2px 0 rgb(0 0 0 / 5%);
  --shadow-md:0 4px 6px -1px rgb(0 0 0 / 10%),0 2px 4px -2px rgb(0 0 0 / 10%);
  --scrim:rgb(0 0 0 / 30%);
}
html[data-theme="dark"]{
  color-scheme:dark;
  --primary:#FFFFFF; --primary-foreground:#000000;
  --background:#161616; --header:#202020; --sidebar:#161616;
  --surface:rgba(255,255,255,0.05); --hover:rgba(255,255,255,0.05); --card:#2B2B2B; --secondary:#363636;
  --text:#F5F5F5; --text-muted:rgba(212,212,212,0.60); --text-faint:rgba(212,212,212,0.30);
  --border:rgba(255,255,255,0.10); --border-hover:rgba(255,255,255,0.15);
  --tag:#363636;
  --confirmation:rgba(70,191,114,0.16); --on-confirmation:#87D9A4;
  --success:#46BF72;
  --warning-surface:rgba(255,138,48,0.16); --on-warning-surface:#FFA159;
  --danger:#FF5C5C; --danger-surface:rgba(255,92,92,0.16); --on-danger-surface:#FF8585;
  --find-highlight:#542500; --find-highlight-active:#FF8A30;
  --tooltip:#2B2B2B; --tooltip-text:#F8F8F8;
  --shadow-md:0 4px 6px -1px rgb(0 0 0 / 10%),0 2px 4px -2px rgb(0 0 0 / 10%);
}
*,*::before,*::after{box-sizing:border-box}
html,body{height:100%}
body{margin:0;background:var(--background);color:var(--text);font-family:var(--font-ui);font-size:var(--fs-base);line-height:1.5;-webkit-font-smoothing:antialiased}
h1,h2,h3,p,ul,ol,dl,dd,figure{margin:0}
ul,ol{padding:0;list-style:none}
button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer}
button:disabled{cursor:not-allowed}
svg{flex:none;display:block}
:focus-visible{outline:2px solid var(--text);outline-offset:2px;border-radius:var(--radius-sm)}
.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}

/* ── 按钮 ── */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:var(--sp-unit);height:28px;padding:0 var(--sp-inline);border-radius:var(--radius-lg);font-size:var(--fs-base);font-weight:400;letter-spacing:.02em;white-space:nowrap;transition:background-color var(--motion-control) var(--ease-control),color var(--motion-control) var(--ease-control),border-color var(--motion-control) var(--ease-control),opacity var(--motion-control) var(--ease-control)}
.btn svg{width:16px;height:16px}
.btn:disabled{opacity:.5}
.btn-primary{background:var(--primary);color:var(--primary-foreground)}
.btn-primary:hover:not(:disabled){background:color-mix(in srgb,var(--primary) 80%,transparent)}
.btn-secondary{background:var(--secondary);color:var(--text)}
.btn-secondary:hover:not(:disabled){background:color-mix(in srgb,var(--secondary) 80%,var(--card))}
.btn-outline{border:1px solid var(--border)}
.btn-outline:hover:not(:disabled){border-color:var(--border-hover);background:color-mix(in srgb,var(--card) 50%,transparent)}
.btn-ghost{color:var(--text)}
.btn-ghost:hover:not(:disabled){background:var(--hover)}
.btn-lg{height:32px;padding:0 var(--sp-compact)}
.btn-danger{color:var(--on-danger-surface)}
.btn-danger:hover:not(:disabled){background:var(--danger-surface)}
.icon-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:var(--radius-lg);color:var(--text-muted);transition:background-color var(--motion-control) var(--ease-control),color var(--motion-control) var(--ease-control)}
.icon-btn svg{width:16px;height:16px}
.icon-btn:hover:not(:disabled){background:var(--hover);color:var(--text)}
.icon-btn:disabled{opacity:.4}

/* ── 标签与文字 ── */
.tag{display:inline-flex;align-items:center;height:20px;padding:0 var(--sp-unit);border-radius:var(--radius-sm);background:var(--tag);color:var(--text);font-size:var(--fs-sm);line-height:1;letter-spacing:.01em;white-space:nowrap}
.tag-wait{background:var(--confirmation);color:var(--on-confirmation)}
.tag-warn{background:var(--warning-surface);color:var(--on-warning-surface)}
.muted{color:var(--text-muted)}
.small{font-size:var(--fs-sm);letter-spacing:.01em}
.mono{font-family:var(--font-mono)}
kbd{display:inline-block;min-width:20px;padding:0 var(--sp-unit);border-radius:var(--radius-sm);background:var(--tag);font-family:var(--font-mono);font-size:var(--fs-sm);line-height:20px;text-align:center;color:var(--text)}
.dot{display:inline-block;width:8px;height:8px;border-radius:9999px;background:var(--success)}

/* ── 分段控件与输入 ── */
.seg{display:inline-flex;flex-wrap:wrap;gap:var(--sp-unit);padding:var(--sp-unit);border-radius:var(--radius-lg);background:var(--sidebar)}
.seg button{display:inline-flex;align-items:center;gap:var(--sp-unit);height:24px;padding:0 var(--sp-inline);border-radius:var(--radius-md);border:1px solid transparent;font-size:var(--fs-sm);letter-spacing:.01em;color:var(--text-muted);white-space:nowrap;transition:background-color var(--motion-control) var(--ease-control),color var(--motion-control) var(--ease-control)}
.seg button:hover{background:var(--hover);color:var(--text)}
.seg button[aria-checked="true"],.seg button[aria-pressed="true"]{background:var(--header);border-color:var(--border);color:var(--text)}
.seg .num{color:var(--text-muted);font-variant-numeric:tabular-nums}
.input{height:28px;padding:0 var(--sp-inline);border:1px solid var(--border);border-radius:var(--radius-lg);background:var(--card);color:var(--text);font:inherit;font-size:var(--fs-sm);letter-spacing:.01em;transition:border-color var(--motion-control) var(--ease-control)}
.input::placeholder{color:var(--text-muted)}
.input:hover{border-color:var(--border-hover)}
.input:focus{outline:none;border-color:var(--border-hover)}
.search{position:relative;display:flex;align-items:center}
.search svg{position:absolute;left:var(--sp-inline);width:16px;height:16px;color:var(--text-muted);pointer-events:none}
.search .input{width:100%;padding-left:32px}
select.input{padding-right:var(--sp-inline)}

/* ── 应用框架 ── */
.app{height:100vh;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:auto auto minmax(0,1fr) auto;overflow:hidden}
#main{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr);min-width:0;min-height:0;position:relative}
#main>*{min-height:0}
.app-head{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--sp-section);padding:var(--sp-panel) var(--sp-section-wide) var(--sp-compact)}
.head-main{display:flex;align-items:flex-start;gap:var(--sp-compact);min-width:0}
.head-main>svg{width:20px;height:20px;margin-top:2px;color:var(--text-muted)}
.title-row{display:flex;align-items:center;flex-wrap:wrap;gap:var(--sp-inline)}
.head-main h1{font-size:var(--fs-lg);font-weight:600;line-height:1.25;letter-spacing:0;overflow-wrap:anywhere}
.meta{margin-top:var(--sp-unit);color:var(--text-muted);font-size:var(--fs-sm);letter-spacing:.01em}
.head-actions{display:flex;align-items:flex-start;gap:var(--sp-inline);flex:none}
.status{display:inline-flex;align-items:center;gap:var(--sp-inline);height:28px;padding:0 var(--sp-inline);color:var(--text-muted);font-size:var(--fs-sm);letter-spacing:.01em;white-space:nowrap}
.primary-wrap{display:flex;flex-direction:column;align-items:flex-end;gap:var(--sp-unit)}
.hint{color:var(--text-muted);font-size:var(--fs-sm);letter-spacing:.01em}
.spin{width:16px;height:16px;border:2px solid var(--primary-foreground);border-right-color:transparent;border-radius:9999px;animation:turn 800ms linear infinite}
@keyframes turn{to{transform:rotate(360deg)}}

.toolbar{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-compact);padding:0 var(--sp-section-wide) var(--sp-panel);flex-wrap:wrap}
.toolbar-right{display:flex;align-items:center;gap:var(--sp-inline);flex-wrap:wrap}
.lbl{color:var(--text-muted);font-size:var(--fs-sm);letter-spacing:.01em;margin-left:var(--sp-compact)}
.lbl:first-child{margin-left:0}

/* ── 工作区（窗格可拖宽） ── */
.work{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) 356px;gap:var(--sp-panel);padding:0 var(--sp-section-wide);min-height:0}
.work[data-view="result"]{grid-template-columns:minmax(0,1fr) 356px}
.work[data-view="result"] .pane-src{display:none}
.pane{display:flex;flex-direction:column;min-height:0;background:var(--card);border:1px solid var(--border);border-radius:var(--radius-xl)}
.pane-head{display:flex;align-items:center;gap:var(--sp-inline);padding:var(--sp-compact) var(--sp-panel);border-bottom:1px solid var(--border)}
.pane-head h2{font-size:var(--fs-base);font-weight:500}
.pane-head .spacer{flex:1}
.pane-body{flex:1;min-height:0;overflow:hidden}
.pane-body>.scroll{height:100%;overflow:auto;padding:var(--sp-panel) var(--sp-section-wide) var(--sp-section-wide)}
#block-banner{position:absolute;top:8px;left:var(--sp-section-wide);right:var(--sp-section-wide);z-index:6;margin:0;padding:var(--sp-inline) var(--sp-compact);background:var(--danger-surface);color:var(--on-danger-surface);border:1px solid color-mix(in srgb,var(--danger) 40%,transparent);border-radius:var(--radius-lg);display:flex;flex-direction:column;gap:var(--sp-unit);font-size:var(--fs-sm);box-shadow:var(--shadow-md)}
#block-banner .brow{display:flex;align-items:flex-start;gap:var(--sp-inline)}
#block-banner .btitle{font-weight:500;flex:1}
#block-banner a.cand{color:inherit;cursor:pointer;text-decoration:underline;width:fit-content}
.mt4{margin-top:4px}
.doc{font-size:var(--fs-base);line-height:1.9;overflow-wrap:anywhere;white-space:pre-wrap;font-family:var(--font-ui)}
.hit{background:transparent;color:inherit;border-radius:var(--radius-sm);padding:0 2px;cursor:pointer;transition:background-color var(--motion-control) var(--ease-control)}
.tx{border-radius:var(--radius-sm)}
.work[data-view="result"] .doc,.done-grid .doc{max-width:48rem}
.tx-sel{background:var(--find-highlight)}
.hit-pending{background:var(--find-highlight);text-decoration:underline dotted var(--text-muted);text-underline-offset:4px}
.hit-confirmed{text-decoration:underline dotted var(--text-faint);text-underline-offset:4px}
.hit-active{background:var(--find-highlight-active);text-decoration-color:var(--text)}
.hit-plain{cursor:inherit}
.rangemark{background:var(--find-highlight-active)}
.out{border-radius:var(--radius-sm);padding:0 2px;cursor:pointer}
.out-pending{background:var(--find-highlight)}
.out-keep{text-decoration:underline dotted var(--text-faint);text-underline-offset:4px}
.out-active{background:var(--find-highlight-active)}
.code{display:inline-block;padding:0 var(--sp-unit);border-radius:var(--radius-sm);background:var(--tag);font-family:var(--font-mono);font-size:var(--fs-sm);line-height:1.5;white-space:nowrap}
.masked{font-family:var(--font-mono);letter-spacing:.04em}

/* ── 右栏 ── */
.side{display:flex;flex-direction:column;min-height:0;background:var(--card);border:1px solid var(--border);border-radius:var(--radius-xl)}
.tabs{display:flex;gap:var(--sp-unit);padding:var(--sp-compact) var(--sp-compact) 0}
.tabs button{flex:1;height:28px;padding:0 var(--sp-inline);border-radius:var(--radius-lg);color:var(--text-muted);font-size:var(--fs-base);letter-spacing:.02em;transition:background-color var(--motion-control) var(--ease-control),color var(--motion-control) var(--ease-control)}
.tabs button:hover{background:var(--hover);color:var(--text)}
.tabs button[aria-selected="true"]{background:var(--hover);color:var(--text);font-weight:500}
.side-body{flex:1;min-height:0;overflow:hidden}
.side-body>.scroll{height:100%;overflow:auto;padding:var(--sp-compact)}
.side-body[data-tab="codes"]>.scroll,.side-body[data-tab="log"]>.scroll{padding:var(--sp-panel)}
.progress{display:grid;grid-template-columns:auto minmax(0,1fr);gap:var(--sp-inline);align-items:center;margin-bottom:var(--sp-inline)}
.progress-text{font-size:var(--fs-sm);letter-spacing:.01em;color:var(--text-muted);font-variant-numeric:tabular-nums}
.bar{height:4px;border-radius:9999px;background:var(--surface);overflow:hidden}
.bar>i{display:block;width:100%;height:100%;background:var(--text-muted);border-radius:9999px;transform-origin:left center;transition:transform var(--motion-control) var(--ease-control)}

/* 走查增补：按类型默认处置 */
.type-default{display:flex;align-items:center;gap:var(--sp-unit);flex-wrap:wrap;padding:var(--sp-compact);border:1px solid var(--border);border-radius:var(--radius-lg);margin-top:var(--sp-compact)}
.type-default .input{height:24px;font-size:var(--fs-sm)}
.type-default .msg{width:100%;color:var(--text-muted);font-size:var(--fs-sm)}

.review-card{margin-top:var(--sp-compact);padding:var(--sp-compact);border:1px solid var(--border);border-radius:var(--radius-2xl);background:var(--card);box-shadow:var(--shadow-xs)}
.rc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--sp-inline)}
.rc-value{font-size:var(--fs-base);font-weight:500;overflow-wrap:anywhere}
.rc-meta{margin-top:var(--sp-unit);display:flex;flex-wrap:wrap;gap:var(--sp-unit) var(--sp-inline);color:var(--text-muted);font-size:var(--fs-sm);letter-spacing:.01em}
.rc-pager{display:inline-flex;align-items:center;gap:var(--sp-unit);color:var(--text-muted);font-size:var(--fs-sm);font-variant-numeric:tabular-nums;white-space:nowrap}
.rc-pager .icon-btn{width:24px;height:24px}
.rc-pager .icon-btn svg{width:14px;height:14px}
.opts{display:grid;gap:var(--sp-unit);margin-top:var(--sp-compact)}
.opt{display:grid;grid-template-columns:16px minmax(0,1fr) auto;gap:var(--sp-inline) var(--sp-compact);align-items:start;padding:var(--sp-inline) var(--sp-compact);border:1px solid transparent;border-radius:var(--radius-xl);text-align:left;transition:background-color var(--motion-control) var(--ease-control),border-color var(--motion-control) var(--ease-control)}
.opt:hover{background:var(--hover)}
.opt[aria-checked="true"]{background:var(--hover);border-color:var(--border-hover)}
.radio{width:16px;height:16px;margin-top:2px;border:1px solid var(--border-hover);border-radius:9999px;position:relative}
.opt[aria-checked="true"] .radio{border-color:var(--text)}
.opt[aria-checked="true"] .radio::after{content:"";position:absolute;inset:3px;border-radius:9999px;background:var(--text)}
.opt-label{grid-column:2}
.opt-desc{grid-column:2;color:var(--text-muted);font-size:var(--fs-sm);letter-spacing:.01em}
.fact-check{margin-top:var(--sp-inline);padding:var(--sp-inline);background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg)}
.fact-check .fact-link{display:block;color:var(--accent);padding:4px 0;text-decoration:underline;text-underline-offset:3px;overflow-wrap:anywhere;text-align:left}
.fact-check .btn{margin-top:var(--sp-unit)}
.rc-note{margin-top:var(--sp-inline);padding:var(--sp-inline) var(--sp-compact);border-radius:var(--radius-lg);background:var(--warning-surface);color:var(--on-warning-surface);font-size:var(--fs-sm);letter-spacing:.01em}
.rc-actions{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-inline);margin-top:var(--sp-compact);flex-wrap:wrap}
.rc-actions .group{display:flex;gap:var(--sp-unit)}

/* 实体列表：按实体，可展开逐处改 */
.groups{margin-top:var(--sp-section)}
.group>summary{display:flex;align-items:center;gap:var(--sp-inline);height:28px;padding:0 var(--sp-inline);border-radius:var(--radius-lg);cursor:pointer;color:var(--text-muted);font-size:var(--fs-sm);letter-spacing:.01em;list-style:none}
.group>summary::-webkit-details-marker{display:none}
.group>summary:hover{background:var(--hover);color:var(--text)}
.group>summary .count{font-variant-numeric:tabular-nums}
.group>summary svg{width:16px;height:16px;transition:transform var(--motion-control) var(--ease-control)}
.group[open]>summary svg{transform:rotate(90deg)}
.entity{margin-top:var(--sp-unit)}
.entity>summary{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:var(--sp-inline);min-height:32px;padding:var(--sp-inline) var(--sp-compact);border-radius:var(--radius-lg);cursor:pointer;list-style:none;transition:background-color var(--motion-control) var(--ease-control)}
.entity>summary::-webkit-details-marker{display:none}
.entity>summary:hover{background:var(--hover)}
.entity>summary[aria-current="true"]{background:var(--hover);box-shadow:inset 0 0 0 1px var(--border-hover)}
.entity>summary .row-text{min-width:0;display:flex;align-items:center;gap:var(--sp-inline)}
.entity>summary .v{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.entity>summary .x{color:var(--text-muted);font-size:var(--fs-sm);font-variant-numeric:tabular-nums}
.entity>summary .side-tags{display:flex;gap:var(--sp-unit);align-items:center}
.entity>summary .chev{width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;border-radius:var(--radius-md);color:var(--text-muted)}
.entity>summary .chev svg{width:14px;height:14px;transition:transform var(--motion-control) var(--ease-control)}
.entity[open]>summary .chev svg{transform:rotate(90deg)}
.entity>.occs{display:grid;gap:2px;padding:0 var(--sp-compact) var(--sp-compact)}
.entity>.occs .occ{display:flex;align-items:center;gap:var(--sp-inline);min-height:26px;padding:var(--sp-unit) var(--sp-inline);border-radius:var(--radius-md);font-size:var(--fs-sm);color:var(--text-muted);cursor:pointer;text-align:left}
.entity>.occs .occ:hover{background:var(--hover)}
.entity.is-done summary .v{color:var(--text-muted)}
.empty{padding:var(--sp-panel);color:var(--text-muted);font-size:var(--fs-sm);text-align:center}

.table{width:100%;border-collapse:collapse;font-size:var(--fs-sm);overflow-wrap:anywhere}
.table .code{white-space:normal;overflow-wrap:anywhere}
.table th:first-child,.table td:first-child{width:36%;padding-inline:6px}
.table td:last-child,.table th:last-child{padding-inline:4px}
.table td:last-child{width:1%}
.table .loc{padding:4px;border:0;background:none;font:inherit;color:inherit;cursor:pointer;text-decoration:underline}
.table th,.table td{padding:var(--sp-inline) var(--sp-compact);border-bottom:1px solid var(--border);text-align:left;font-weight:400;vertical-align:middle}
.table th{color:var(--text-muted);letter-spacing:.01em}
.log{display:grid;gap:var(--sp-unit)}
.log li{display:grid;grid-template-columns:56px minmax(0,1fr);gap:var(--sp-compact);padding:var(--sp-inline);border-radius:var(--radius-lg);font-size:var(--fs-sm);letter-spacing:.01em}
.log li:nth-child(odd){background:var(--surface)}
.log time{color:var(--text-muted);font-variant-numeric:tabular-nums}

/* ── 图片区（票32 嵌图复核，规则与逐页视觉轨一致） ── */
.work.picture-review{grid-template-columns:minmax(0,1fr)}
.work.picture-review>.pane{display:none}
.work.picture-review>.side{grid-column:1;min-width:0}
.picture-review .tabs{max-width:660px;width:100%}
.image-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.image-pair figure{min-width:0;margin:0}
.image-pair figcaption{font-weight:500;margin-bottom:6px}
.image-pair .placeholder{display:grid;place-items:center;min-height:74px;color:var(--text-muted);background:var(--surface);border:1px dashed var(--border);border-radius:8px}
@media(max-width:820px){.image-pair{grid-template-columns:minmax(0,1fr)}}
#images-panel .imgblock{border:1px solid var(--border);border-radius:var(--radius-lg);padding:var(--sp-inline);margin-bottom:var(--sp-compact);background:var(--card)}
#images-panel canvas{width:100%;height:auto;display:block;border:1px solid var(--border);background:#fff;touch-action:none;cursor:crosshair}
#images-panel img.cand{width:100%;height:auto;display:block;border:1px solid var(--border);background:#fff;margin-top:var(--sp-unit)}
#images-panel .imgmeta label{max-width:100%}
#images-panel .imgfocus{max-width:100%;margin:0 6px;font:inherit;color:var(--text);background:var(--card);border:1px solid var(--border);border-radius:6px;padding:5px 8px}
#images-panel .imgmeta{display:flex;gap:var(--sp-unit);align-items:center;flex-wrap:wrap;margin:var(--sp-unit) 0;font-size:var(--fs-sm);color:var(--text-muted)}

/* ── 状态条 ── */
.statusbar{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-compact);padding:var(--sp-compact) var(--sp-section-wide);color:var(--text-muted);font-size:var(--fs-sm);letter-spacing:.01em;flex-wrap:wrap}
.statusbar .nav{display:flex;align-items:center;gap:var(--sp-inline)}
.keys{display:flex;align-items:center;gap:var(--sp-inline);flex-wrap:wrap}

/* ── 划词补标与对话框 ── */
.patch{max-height:calc(100vh - 16px);overflow:auto;position:fixed;z-index:20;display:flex;flex-direction:column;gap:var(--sp-unit);width:min(424px,calc(100vw - 16px));padding:12px;border:1px solid var(--border);border-radius:var(--radius-lg);background:var(--card);box-shadow:var(--shadow-md);animation:float var(--motion-float) ease}
.patch-head{display:flex;align-items:center;justify-content:space-between;padding:var(--sp-unit) var(--sp-inline);color:var(--text-muted);font-size:var(--fs-sm)}
.patch .chips{display:flex;flex-wrap:wrap;gap:var(--sp-unit)}
.patch .chips button{height:24px;padding:0 var(--sp-inline);border:1px solid var(--border);border-radius:var(--radius-md);background:var(--card);font-size:var(--fs-sm);transition:border-color var(--motion-control) var(--ease-control),background-color var(--motion-control) var(--ease-control)}
.patch .chips button:hover,.patch .chips button[aria-pressed="true"]{border-color:var(--border-hover);background:var(--hover)}
.patch-foot{display:flex;flex-wrap:wrap;align-items:center;gap:var(--sp-inline)}
.patch .seg{flex-wrap:nowrap;background:var(--surface)}
.patch select.input{height:32px;max-width:130px}.patch .chips button{height:30px}.patch small{line-height:1.5;color:var(--muted-foreground)}
@keyframes float{from{opacity:0;transform:scale(.95)}to{opacity:1;transform:scale(1)}}
.scrim{position:fixed;inset:0;z-index:30;display:flex;align-items:center;justify-content:center;padding:var(--sp-section-wide);background:var(--scrim)}
.dialog{width:min(32rem,100%);padding:var(--sp-panel);border:1px solid var(--border);border-radius:var(--radius-2xl);background:var(--card);box-shadow:var(--shadow-md);animation:float var(--motion-float) ease}
.dialog-head{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--sp-inline)}
.dialog h2{font-size:var(--fs-lg);font-weight:600;line-height:1.25}
.dialog p{margin-top:var(--sp-inline);color:var(--text-muted);font-size:var(--fs-sm)}
.dialog dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:var(--sp-inline) var(--sp-compact);margin-top:var(--sp-panel);font-size:var(--fs-sm)}
.dialog dt{color:var(--text-muted);letter-spacing:.01em}
.dialog dd{overflow-wrap:anywhere}
.dialog-foot{display:flex;justify-content:flex-end;gap:var(--sp-inline);margin-top:var(--sp-panel)}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}

/* ── 已导出 / 已停止 / 载入 ── */
.done-grid{display:grid;grid-template-columns:minmax(0,1fr) 356px;gap:var(--sp-panel);padding:0 var(--sp-section-wide);min-height:0}
@media (max-width:1180px){.done-grid{grid-template-columns:minmax(0,1fr) 320px}}
.summary{display:grid;gap:var(--sp-compact);align-content:start}
.summary h2{font-size:var(--fs-lg);font-weight:600;line-height:1.25}
.summary dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:var(--sp-inline) var(--sp-compact);font-size:var(--fs-sm)}
.summary dt{color:var(--text-muted);letter-spacing:.01em}
.summary dd{overflow-wrap:anywhere}
.center{display:grid;place-items:start center;padding:var(--sp-section-wide);min-height:0;overflow:auto}
.card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius-xl);padding:var(--sp-panel)}
.card-flow{width:min(40rem,100%)}
.split{position:absolute;z-index:10;width:12px;top:0;bottom:0;cursor:col-resize}
.split:hover,.split.on{background:color-mix(in srgb,var(--primary) 8%,transparent)}
.err{color:var(--on-danger-surface);font-size:var(--fs-sm)}
@media (max-width:820px){
  .app{height:auto;min-height:100vh}
  .app-head{flex-direction:column}
  .head-actions{width:100%;flex-wrap:wrap}
  .primary-wrap{flex:1;align-items:flex-start}
  .work,.work[data-view="result"],.done-grid{grid-template-columns:minmax(0,1fr);grid-template-rows:none}
  .work .side,.work .pane-src,.work .pane-out{grid-column:1;grid-row:auto}
  .work[data-view="result"] .pane-src{display:none}
  #main{display:block}
  .pane,.work .side{min-height:60vh}
  .statusbar .keys{display:none}
  .split{display:none}
}
dialog{padding:20px;border:1px solid var(--edge);border-radius:12px;color:var(--ink);background:var(--paper)}dialog input,dialog button{padding:6px 10px;border:1px solid var(--edge);border-radius:6px;color:inherit;background:var(--soft)}
.doc{overflow-wrap:anywhere;line-height:2;font-size:16px}
.pane,.side,.head-main,.rc-value{min-width:0;overflow-wrap:anywhere}
.pane-head,.rc-actions,.rc-actions .group{flex-wrap:wrap}
.side .review-card{border-color:var(--border);border-radius:10px}
.scroll{overscroll-behavior:contain}
@media(max-width:1050px){.status,.pane-head .muted:last-child{display:none}.toolbar,.app-head{padding-inline:12px}.work{padding-inline:10px;gap:8px}}
@media(max-width:820px){.work .pane,.work .side{height:60vh;min-height:330px}.dialog,.patch{max-width:96vw;overflow:auto}.patch-foot{flex-wrap:wrap}.head-actions{gap:4px}}
[hidden]{display:none!important}
#block-banner{max-height:40vh;overflow:auto}
@media(max-width:820px){.toolbar-right{margin:0!important}.app-head{gap:10px}.statusbar{padding:8px}.pane-head{padding:10px}}
.doc .locator{display:block;white-space:normal;color:var(--text-muted);font-size:13px;font-weight:500;line-height:1.5;letter-spacing:.01em;margin:calc(14px + var(--align,0px)) 0 3px;border-top:1px solid var(--border);padding-top:11px;user-select:none}
.doc .locator:first-child{margin-top:0;border-top:0;padding-top:0}
.doc{tab-size:4}
@media(min-width:821px) and (max-height:810px){
  .side-body>.scroll{padding-block:7px}
  .review-card{margin-top:7px;padding-block:8px}
  .opts,.rc-actions{gap:3px;margin-top:7px}
  .opt{min-height:32px;gap:2px 8px;padding:4px 8px}
  .opt:not([data-action="code"]){grid-template-columns:16px auto minmax(0,1fr) auto;align-items:center}
  .opt:not([data-action="code"]) .opt-desc{grid-column:3;grid-row:1}
  .opt:not([data-action="code"]) kbd{grid-column:4;grid-row:1}
  .opt .opt-desc{overflow-wrap:anywhere}
}
.jump{display:none}
@media(max-width:820px){
  .app{overflow:visible;display:block;padding-bottom:52px}
  .work>.pane,.work>.side{height:68vh}
  .work .scroll{overscroll-behavior:auto}
  .jump{position:fixed;bottom:0;left:0;right:0;display:flex;justify-content:space-evenly;padding:6px;background:var(--card);border-top:1px solid var(--border);z-index:5}
  .jump button{font-size:14px;min-height:38px}
  .work,.toolbar,.statusbar{max-width:100%}
  .rc-actions,.rc-actions .group{gap:5px}
}
${familyStyle}
#phoneReview{margin:auto;width:min(760px,94vw);max-height:92vh;overflow:auto;line-height:1.6}
#adjustReview{margin:auto;width:min(510px,94vw);max-height:92vh;overflow:auto;line-height:1.65;overflow-wrap:anywhere}
#adjustReview h2{font-size:18px;font-weight:600}
#adjustReview p{margin:8px 0}
#adjustExample{padding:12px;border:1px solid var(--border);border-radius:8px;font-size:18px}
#adjustExample mark,.hit-active,.rangemark,.out-active{color:#171717;background:var(--find-highlight-active);text-decoration-color:currentColor}
.out-active .code{color:var(--text)}
#adjustExample mark{text-decoration:underline 2px;text-underline-offset:3px;border-radius:3px}
#adjustReview .dialog-foot{flex-wrap:wrap}
#adjustReview .endpoints{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0;align-items:center}
#adjustReview .endpoints .btn{min-height:34px}
#adjustReview::backdrop,#phoneReview::backdrop{background:var(--scrim)}
#phoneReview h2{font-size:18px}
#phoneReview p{margin-block:10px}
#phoneReview .phone-head,#phoneReview .phone-foot{display:flex;gap:10px;align-items:center;flex-wrap:wrap;justify-content:space-between}
#phoneReview .phone-foot{justify-content:flex-end;margin-top:12px}
.phone-fields{display:grid;grid-template-columns:2fr 1fr 1fr 1.4fr;gap:10px;margin-block:12px}
.phone-fields label{min-width:0;display:grid;gap:4px}
.phone-fields select,.phone-fields input{width:100%;min-width:0;border:1px solid var(--border-hover);background:var(--background);color:inherit;border-radius:6px;padding:8px;font:inherit}
.phone-list{max-height:32vh;overflow:auto;border:1px solid var(--border);border-radius:6px;margin-top:8px}
.phone-list table{width:100%;text-align:left;border-collapse:collapse;font-variant-numeric:tabular-nums}
.phone-list th{position:sticky;top:0;background:var(--background)}
.phone-list td,.phone-list th{padding:6px 12px;border-bottom:1px solid var(--border);overflow-wrap:anywhere}
@media(max-width:650px){.phone-fields{grid-template-columns:repeat(2,minmax(0,1fr))}.phone-fields label:first-child,.phone-fields label:last-child{grid-column:1/-1}}
</style>
</head>
<body>
<svg xmlns="http://www.w3.org/2000/svg" style="display:none" aria-hidden="true">
  <symbol id="i-file" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></symbol>
  <symbol id="i-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></symbol>
  <symbol id="i-x" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></symbol>
  <symbol id="i-undo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/></symbol>
  <symbol id="i-redo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"/></symbol>
  <symbol id="i-search" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></symbol>
  <symbol id="i-left" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></symbol>
  <symbol id="i-right" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></symbol>
  <symbol id="i-down" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></symbol>
  <symbol id="i-copy" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></symbol>
  <symbol id="i-shield" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></symbol>
  <symbol id="i-pencil" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/></symbol>
</svg>

<div class="app">
  <header class="app-head" id="appHead"></header>
  <div id="toolbarSlot"></div>
  <main id="main"><div id="block-banner" hidden></div><div id="workHost" style="display:contents"></div></main>
  <div id="statusSlot"></div>
</div>
<div id="layer"></div>
<dialog id="adjustReview" aria-labelledby="adjustTitle"></dialog>
<dialog id="phoneReview" aria-labelledby="phoneTitle"></dialog>

<script>
"use strict";
// ── 基础 ──
const icon = (n) => \`<svg aria-hidden="true" width="16" height="16"><use href="#i-\${n}"></use></svg>\`;
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clock = () => new Date().toTimeString().slice(0, 8);
const ACTIONS = [
  ["code", "代号（可还原）", "替换为代号，可凭本机代号表还原"],
  ["fullMask", "完全掩码", "替换为等长星号，不可还原"],
  ["partialMask", "部分掩码", "保留首尾，中间用星号"],
  ["erase", "擦除", "从副本中删除，不可还原"],
  ["keep", "保留不动", "原样保留在副本中"],
];
const ACTION_LABEL = Object.fromEntries(ACTIONS.map(([id, label]) => [id, label]));
// 票36 来源标签：面板直接显示来源（状态里已有 provenance 字段）
const PROV = { ruleOverride: "规则", modelConfirmed: "模型", defaultMasked: "默认遮", checksumCandidate: "校验候选", writingPropagation: "同写法传播", manual: "人工" };
const KEEP_CONFLICT_REASON = "keep_rule_conflict";

let data = null;          // 服务端复核状态（含 images / outPath）
let ents = null;          // 实体视图缓存（数据变更时置空）
const ui = {
  phase: "loading",       // loading | error | review | exporting | done | stopped
  view: "both",           // both | result
  tab: "items",           // items | codes | images | log
  query: "",
  sel: null, selOcc: 0,   // 选中实体（列表序）与第几处
  bulk: "code",
  typeSel: "", typeAction: "code", typeMsg: "",
  dialog: null,           // "sign" | null
  patch: null,            // 划词补标
  blockDetail: null,      // 票30：拦截明细（重绘后原样复挂，直到人工关闭）
  stopped: false,         // 处理中可停止：已请求停止
  applyInfo: null,        // 导出回执（done 摘要用）
  errText: "",
};

const studioToken = new URLSearchParams(location.hash.slice(1)).get("studio");
function request(path, init = {}) {
  if (studioToken) init.headers = { ...init.headers, "x-lca-token": studioToken };
  return fetch(path, init);
}
function post(path, body) {
  return request(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lca-review": "1" },
    body: JSON.stringify({...body, revisionId:data.eventCount}),
  }).then(async (res) => {
    const out = await res.json().catch(() => ({}));
    if(res.status===409 && out.error==="review_revision_stale"){ alert("其他窗口已修改这份文书。请核对更新后的决定再操作。"); location.reload(); }
    if (!res.ok) throw Object.assign(new Error(out.error || ("HTTP " + res.status)), { detail: out });
    return out;
  });
}

function isPending(span) {
  // fail-closed：确认标记缺失按未确认处理
  return span.status === "active" && span.confirmed !== true;
}

// ── 实体视图（清单按「写法 + 角色」分组，服务端已给 groups） ──
function buildEnts() {
  ents = data.groups.map((g, gi) => {
    const indices = [...g.indices].sort((a, b) => data.spans[a].start - data.spans[b].start);
    const spans = indices.map((i) => data.spans[i]);
    return {
      ...g, gi, indices, spans,
      pendCount: spans.filter(isPending).length,
      firstStart: spans[0].start,
      manual: spans.every((s) => s.provenance === "manual"),
      track: (data.types.find((t) => t.key === spans[0].type) || {}).track || "replace",
    };
  }).sort((a, b) => a.firstStart - b.firstStart);
  return ents;
}
function entsOf() { return ents || buildEnts(); }
function invalidate() { ents = null; }
function current() {
  // ui.sel carries the entity's gi (stable group id), not its position in the
  // first-occurrence-sorted list — the two diverge whenever a propagated or
  // patched group sorts ahead of its original index.
  const e = entsOf().find((c) => c.gi === ui.sel) || null;
  if (!e) return null;
  const occ = Math.min(ui.selOcc, e.indices.length - 1);
  return { e, occ, span: data.spans[e.indices[occ]] };
}
function entityOfSpan(index) {
  return entsOf().find((e) => e.indices.includes(index)) || null;
}
const counts = () => {
  const list = entsOf();
  let pending = 0, occ = 0, occPending = 0;
  const by = { code: 0, fullMask: 0, partialMask: 0, erase: 0, keep: 0 };
  for (const e of list) for (const s of e.spans) {
    occ++;
    if (isPending(s)) occPending++;
    if (s.status === "active" && by[s.action] !== undefined) by[s.action]++;
  }
  return { total: list.length, pending: list.filter(e => e.pendCount > 0).length, occ, occPending, by };
};
function statLine() {
  const by = counts().by;
  const parts = [];
  if (by.code) parts.push(\`代号 \${by.code} 处\`);
  if (by.fullMask + by.partialMask) parts.push(\`掩码 \${by.fullMask + by.partialMask} 处\`);
  if (by.erase) parts.push(\`擦除 \${by.erase} 处\`);
  if (by.keep) parts.push(\`保留 \${by.keep} 处\`);
  return parts.join(" · ") || "没有需要处理的内容";
}
const modeLabel = (m) => ({ alias: "代号模式", partial: "部分遮模式", full: "完全遮模式" })[m] || (m ? m + " 模式" : "");

// ── 渲染：窗格 ──
function segHtml(pane, s, activeSelection) {
  const cur = activeSelection;
  const isActive = cur !== null && cur.span.index === s.index && ui.phase !== "done";
  const on = \` data-i="\${s.index}"\`;
  if (pane === "src") {
    const st = s.status === "dropped" || s.status === "exempt" ? "hit-plain"
      : isPending(s) ? "hit-pending" : "hit-confirmed";
    return \`<mark class="hit \${st}\${isActive ? " hit-active" : ""}"\${on}>\${esc(s.surface)}</mark>\`;
  }
  if (s.status === "exempt" || s.status === "dropped") return \`<span class="hit hit-plain"\${on}>\${esc(s.surface)}</span>\`;
  const open = \`<span class="out \${isPending(s) && s.action !== "keep" ? "out-pending" : ""}\${s.action === "keep" ? " out-keep" : ""}\${isActive ? " out-active" : ""}"\${on}>\`;
  if (s.action === "code") return \`\${open}<span class="code">\${esc(s.preview ?? s.code ?? "")}</span></span>\`;
  if (s.action === "fullMask") return \`\${open}<span class="masked">\${esc(s.preview)}</span></span>\`;
  if (s.action === "partialMask") return \`\${open}<span class="masked">\${esc(s.preview)}</span></span>\`;
  if (s.action === "erase") return "";
  return \`\${open}\${esc(s.surface)}</span>\`;
}
// Page by the actual parser boundaries, never by text that happens to
// resemble a locator. This keeps selection offsets absolute in huge sheets.
const pageSize=120;
let part=0;
function pageBounds(){
  const headings=data.headings||[];
  return [headings[part*pageSize]?.start||0, headings[(part+1)*pageSize]?.start??data.text.length];
}
function reveal(offset){
  if(!data.headings)return;
  const index=data.headings.findLastIndex(h=>h.start<=offset);
  part=Math.max(0, Math.floor(index/pageSize));
}
function pageControls(){
  const count=Math.ceil((data.headings?.length||0)/pageSize);
  if(count<=1)return "";
  return '<div class="toolbar-right"><button class="btn btn-outline" data-page="-1" '+(part?"":"disabled")+'>上段</button>第 '+(part+1)+' / '+count+' 段<button class="btn btn-outline" data-page="1" '+(part+1<count?"":"disabled")+'>下段</button></div>';
}
// Only parser-owned locator text is translated. Selection and signing
// continue to use original absolute UTF-16 positions.
const fieldLabels = new Map(Object.entries({
  creator:"作者",lastModifiedBy:"最后修改者",title:"标题",subject:"主题",
  description:"说明",keywords:"关键词",category:"类别",company:"公司",manager:"负责人",
  oddHeader:"奇数页页眉",oddFooter:"奇数页页脚",evenHeader:"偶数页页眉",
  evenFooter:"偶数页页脚",firstHeader:"首页页眉",firstFooter:"首页页脚"
}));
function locatorHtml(value) {
  const label=value.trim().replace(/^【(.*)】$/, "$1")
    .replace(/^(工作簿属性|工作表 [0-9]+) ([a-zA-Z]+)$/, (_,part,name)=>part+" · "+(fieldLabels.get(name)||name))
    .replace(/^(工作表 [0-9]+)!/, "$1 · ");
  return '<span class="locator" data-units="'+value.length+'">'+esc(label)+'</span>';
}
function docHtml(pane) {
  const [from,to]=pageBounds();
  const headings=(data.headings||[]).slice(part*pageSize,(part+1)*pageSize);
  function plain(start,end){
    if(!headings.length)return esc(data.text.slice(start,end));
    let text="";
    for(const h of headings){
      if(h.end<=start||h.start>=end)continue;
      if(start<h.start)text+=esc(data.text.slice(start,h.start));
      text+=locatorHtml(data.text.slice(Math.max(start,h.start),Math.min(end,h.end)));
      start=Math.min(end,h.end);
    }
    return text+esc(data.text.slice(start,end));
  }
  const active = data.spans.filter((s) => s.status !== "dropped" && s.start>=from && s.end<=to).sort((a, b) => a.start - b.start);
  const mark = window.__rangeMark;
  const items = active.slice();
  if (mark && mark.start>=from && mark.end<=to && pane === "src" && !active.some((s) => s.start < mark.end && mark.start < s.end)) {
    items.push({ mark: true, start: mark.start, end: mark.end });
    items.sort((a, b) => a.start - b.start);
  }
  let html = "", cursor = from;
  const activeSelection = current();
  for (const s of items) {
    if (!s.mark && s.start < cursor) continue; // 与保留框重叠的候选不重复渲染（显示边界：以卡片与偏移为准）
    if (s.start > cursor) html += plain(cursor,s.start);
    if (s.mark) html += \`<mark class="rangemark" id="rangemark">\${esc(data.text.slice(s.start, s.end))}</mark>\`;
    else html += segHtml(pane, s, activeSelection);
    cursor = s.end;
  }
  html += plain(cursor,to);
  return \`<div class="doc" id="\${pane === "src" ? "srcDoc" : "outDoc"}">\${html}</div>\`;
}

// ── 渲染：右栏 ──
function rowHtml(e) {
  const cur = ui.sel === e.gi;
  const pend = e.pendCount;
  let tag;
  const exempt = e.spans.every((s) => s.status === "exempt");
  if (pend === e.spans.length && !exempt) tag = \`<span class="tag tag-wait">等待确认</span>\`;
  else if (pend > 0) tag = \`<span class="tag tag-wait">待确认 \${pend}/\${e.spans.length}</span>\`;
  else if (exempt) tag = \`<span class="tag">已加白名单</span>\`;
  else tag = \`<span class="tag">已确认</span>\`;
  const first = e.spans.find((s) => isPending(s)) || e.spans[0];
  const codeChip = first.status === "active" && first.action === "code" && first.code ? \`<span class="code">\${esc(first.code)}</span>\` : "";
  const sub = \`\${esc(first.typeLabel)} · 来源 \${esc(PROV[first.provenance] || first.provenance)}\`;
  const offset = cur ? Math.floor(ui.selOcc / 40) * 40 : 0;
  const slice = e.spans.slice(offset, offset+40);
  const occRows = (offset ? '<button class="btn btn-ghost" data-occ="'+(offset-1)+'">上一组位置</button>' : '') + slice.map((s, idx) => {
    const j=offset+idx;
    const st = s.status === "exempt" ? "已豁免" : s.status === "dropped" ? "已移除" : isPending(s) ? "等待确认" : "已确认";
    const act = s.status === "active"
      ? (s.action === "code" && s.code ? \`<span class="code">\${esc(s.code)}</span>\` : esc(ACTION_LABEL[s.action] || s.action))
      : "—";
    return \`<button type="button" class="occ" data-occ="\${j}"><span>第 \${j + 1} 处 · [\${s.start},\${s.end})</span><span>\${st}</span><span>\${act}</span></button>\`;
  }).join("") + (offset+40<e.spans.length ? '<button class="btn btn-ghost" data-occ="'+(offset+40)+'">下一组位置</button>' : '');
  return \`<details class="entity\${pend === 0 ? " is-done" : ""}" data-e="\${e.gi}"\${cur ? " open" : ""}>
    <summary data-goto="\${e.gi}" aria-current="\${cur}">
      <span class="row-text"><span class="v">\${esc(e.surface)}</span>\${e.spans.length > 1 ? \`<span class="x">×\${e.spans.length}</span>\` : ""}</span>
      <span class="side-tags">\${tag}<span class="chev" data-chev="\${e.gi}" title="展开逐处">\${icon("right")}</span></span>
      <span class="row-sub" style="grid-column:1 / -1;display:flex;gap:4px 8px;flex-wrap:wrap;align-items:center;color:var(--text-muted);font-size:12px">\${codeChip}<span>\${sub}</span></span>
    </summary>
    <div class="occs">\${occRows}</div>
  </details>\`;
}
function factCheck(span) {
  const page = data.factPages?.find(group => group.includes(span.index) && group.every(i => isPending(data.spans[i])));
  if (!page) return "";
  const rows = page.map(i => {
    const v = data.spans[i];
    return '<button type="button" class="fact-link" data-i="'+i+'" title="定位到原文">'+(v.type==="date"?"日期":"金额")+"　"+esc(v.surface)+"</button>";
  });
  return '<section class="fact-check" aria-label="核对保留项"><p class="small">以下内容将原样显示。点选可查看原文。</p>'+rows.join("")+
    '<button type="button" class="btn btn-secondary" data-act="confirmFacts" data-page-id="'+page.join("-")+'">确认保留这 '+page.length+' 项</button></section>';
}
function reviewCardHtml() {
  const cur = current();
  const c = counts();
  if (!cur) {
    return c.pending
      ? \`<section class="review-card"><p class="small muted">在原文或结果里点一处标记，或从下面的列表选一项开始。</p></section>\`
      : \`<section class="review-card"><div class="rc-value">全部确认完毕</div><p class="small muted mt4">检查没有问题就可以签署导出。</p></section>\`;
  }
  const { e, occ, span } = cur;
  const off = span.status === "exempt" || span.status === "dropped";
  const adjust = canAdjust(span)
    ? '<button type="button" class="btn btn-outline" data-act="adjust">调整范围</button>' : "";
  const opts = ACTIONS.map(([id, label, desc], i) => {
    const d = id === "code" && span.code ? \`替换为 <span class="code">\${esc(span.code)}</span>，可还原\` : desc;
    return \`<button type="button" class="opt" role="radio" aria-checked="\${span.action === id}" data-action="\${id}"><span class="radio" aria-hidden="true"></span><span class="opt-label">\${label}</span><kbd aria-hidden="true">\${i + 1}</kbd><span class="opt-desc">\${d}</span></button>\`;
  }).join("");
  const warn = span.reason === KEEP_CONFLICT_REASON
    ? \`<p class="rc-note">与保留规则冲突：同一写法处有保留框（常见于出生日期与法律事件日期同串）。默认保留原样；确认改为遮/代号将越过保留框，其余法律事件日期不受影响。</p>\`
    : e.track === "keep" && span.action !== "keep" && !off
      ? \`<p class="rc-note">金额和日期默认保留。改动后，交付检查会拦截导出。</p>\`
      : "";
  const where = \`第 \${occ + 1} 处，共 \${e.spans.length} 处\`;
  const pager = e.spans.length > 1
    ? \`<div class="rc-pager"><button type="button" class="icon-btn" aria-label="上一处" data-act="occPrev">\${icon("left")}</button><span>\${occ + 1}/\${e.spans.length}</span><button type="button" class="icon-btn" aria-label="下一处" data-act="occNext">\${icon("right")}</button></div>\`
    : "";
  const stateTag = span.status === "exempt" ? \`<span class="tag">已加白名单</span>\`
    : span.status === "dropped" ? \`<span class="tag">已移除</span>\`
    : isPending(span) ? \`<span class="tag tag-wait">等待确认</span>\` : \`<span class="tag">已确认</span>\`;
  const left = e.pendCount;
  const footer = span.status === "exempt"
    ? \`<div class="rc-actions"><span class="small muted">副本中保留原文</span><button type="button" class="btn btn-secondary" data-act="unexempt">解除豁免</button></div>\`
    : span.status === "dropped"
      ? \`<div class="rc-actions"><span class="small muted">标注已移除；恢复请用撤销</span><span></span></div>\`
      : \`<div class="rc-actions">
          <div class="group"><button type="button" class="btn btn-ghost" data-act="exempt" title="本事项中相同写法都将原样保留，包括不同角色；可撤销">保留全部同写法</button><button type="button" class="btn btn-ghost btn-danger" data-act="drop">移除此处</button></div>
          <div class="group">\${left > 1 ? \`<button type="button" class="btn btn-ghost" data-act="confirmOne">只确认这一处</button>\` : ""}\${left ? \`<button type="button" class="btn btn-primary" data-act="confirm">\${left > 1 ? \`确认 \${left} 处并下一项\` : "确认并下一项"}</button>\` : \`<span class="small muted">已确认</span>\`}</div>
        </div>\`;
  return \`<section class="review-card" tabindex="-1" aria-label="复核当前项">
    <div class="rc-head"><div><div class="rc-value">\${esc(span.surface)} \${stateTag}</div><div class="rc-meta"><span>\${esc(span.typeLabel)}</span><span>来源 \${esc(PROV[span.provenance] || span.provenance)}</span><span>\${where}</span>\${adjust}</div></div>\${pager}</div>
    \${factCheck(span)}\${off ? "" : \`<div class="opts" role="radiogroup" aria-label="处置方式">\${opts}</div>\`}\${warn}\${footer}</section>\`;
}
function typeDefaultHtml() {
  const keys = data.types.map((t) => t.key);
  if (!keys.includes(ui.typeSel)) ui.typeSel = keys[0] || "";
  const options = data.types.map((t) => \`<option value="\${esc(t.key)}"\${t.key === ui.typeSel ? " selected" : ""}>\${esc(t.label)}</option>\`).join("");
  const actions = ACTIONS.filter(([id]) => id !== "keep").map(([id, label]) => \`<option value="\${id}"\${id === ui.typeAction ? " selected" : ""}>\${label}</option>\`).join("");
  return \`<div class="type-default" aria-label="按类型默认处置">
    <span class="lbl" style="margin-left:0">按类型默认处置</span>
    <label class="visually-hidden" for="td-type">类型</label><select class="input" id="td-type">\${options}</select>
    <label class="visually-hidden" for="td-action">处置</label><select class="input" id="td-action">\${actions}</select>
    <button type="button" class="btn btn-outline" data-act="typeApply">应用到该类型未确认处</button>
    \${ui.typeMsg ? \`<span class="msg">\${esc(ui.typeMsg)}</span>\` : \`<span class="msg">只改该类型还没确认的处；已确认的不动。</span>\`}
  </div>\`;
}
function itemsHtml() {
  const c = counts();
  const pct = c.total ? Math.round((c.total - c.pending) / c.total * 100) : 100;
  let html = \`<div class="progress"><span class="progress-text">待确认 \${c.pending} 项 · 共 \${c.total} 项 · \${c.occ} 处</span><div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="\${pct}" aria-label="复核进度"><i style="transform:scaleX(\${(pct / 100).toFixed(2)})"></i></div></div>
  <div class="search">\${icon("search")}<input class="input" id="q" type="search" aria-label="搜索脱敏项" placeholder="搜索原文、类型或代号" value="\${esc(ui.query)}" autocomplete="off"></div>\`;
  if (data.draftNote) html += '<p role="status" style="padding:0 12px;margin:0 0 6px">'+esc(data.draftNote)+'</p>';
  html += reviewCardHtml();
  html += typeDefaultHtml();
  return html+'<div id="matches">'+matchesHtml()+'</div>';
}
function matchesHtml() {
  const q=ui.query.trim().toLowerCase();
  const all=entsOf().filter(e=>!q||(e.surface+" "+e.spans[0].typeLabel+" "+(e.spans[0].code||"")).toLowerCase().includes(q));
  const limit=60;
  const max=Math.max(1,Math.ceil(all.length/limit));
  ui.page=Math.max(0,Math.min(ui.page||0,max-1));
  const visible=all.slice(ui.page*limit,(ui.page+1)*limit);
  let html="";
  if(q){
    const pos=data.text.indexOf(ui.query.trim());
    if(pos>=0)html+='<button type="button" class="btn btn-outline" data-act="findText">在原件中查找下一处</button> <button type="button" class="btn btn-outline" data-act="markSearch" data-command="补标搜索文字">补标未识别处</button>';
  }
  if(!all.length)return html+'<p class="empty">'+(q?"没有匹配的脱敏项":"尚未识别到脱敏项，请检查原件。")+'</p>';
  if(max>1)html+='<div class="rc-actions"><button class="btn" data-act="listPrev" '+(ui.page?"":"disabled")+'>上一组</button>'+(ui.page+1)+' / '+max+'<button class="btn" data-act="listNext" '+(ui.page+1<max?"":"disabled")+'>下一组</button></div>';
  for (const [label,pick] of [
    ["身份信息",e=> !e.manual && e.track!=="keep"],
    ["保留的事实",e=> !e.manual && e.track==="keep"],
    ["人工补标",e=>e.manual],
  ]) {
    const rows=visible.filter(pick);
    if(rows.length)html+='<details class="group" open><summary>'+icon("right")+label+' · '+rows.length+'</summary>'+rows.map(rowHtml).join("")+'</details>';
  }
  return html;
}
function codesHtml() {
  const rows = data.codeTable.filter(row => row.inDocument > 0);
  if (!rows.length) return \`<p class="empty">还没有使用代号的项目。</p>\`;
  return \`<table class="table"><caption class="visually-hidden">代号表</caption><thead><tr><th scope="col">代号</th><th scope="col">原文</th><th scope="col"><span class="visually-hidden">定位与改名</span></th></tr></thead><tbody>\` +
    rows.map((row) => \`<tr>
      <td><span class="code">\${esc(row.code)}</span><div class="small muted">\${esc(row.prefix)} · <span data-count>\${row.inDocument}</span> 处</div></td>
      <td>\${esc(row.surface)}</td>
      <td style="white-space:nowrap">\${row.firstOffset !== null ? \`<button type="button" class="loc" data-locate="\${row.firstOffset}" aria-label="定位代号 \${esc(row.code)}">定位</button>\` : ""} <button type="button" class="icon-btn" style="width:24px;height:24px" aria-label="修改代号 \${esc(row.code)}" title="修改代号" data-rename="\${esc(row.code)}">\${icon("pencil")}</button></td>
    </tr>\`).join("") +
    \`</tbody></table><p class="small muted mt12" style="margin-top:12px">这里列出本份正在使用的代号，折行算一次。改名会更新本份同一代号的所有位置。已签署的副本不会跟着改变。</p>\`;
}
const eventLabels={session_open:"打开复核",confirm:"确认位置",confirm_group:"确认同组",patch_add:"手工补标",annotate:"修改处置",exempt:"保留同写法",unexempt:"取消保留",drop:"移除标记",rename_code:"修改代号",undo:"撤销",redo:"重做",apply:"签署导出"};
function logHtml() {
  const events = data.events || [];
  return events.length
    ? \`<ol class="log">\${events.slice().reverse().map((evt) => \`<li><time>\${esc(evt.ts.slice(11, 19))}</time><span>#\${evt.seq} \${esc(evt.detail?.operation==="adjust"?"调整范围":eventLabels[evt.kind]||"复核操作")}\${evt.actor === "engine" ? "（系统）" : ""}</span></li>\`).join("")}</ol>\`
    : \`<p class="empty">还没有操作记录。</p>\`;
}
function sideHtml() {
  const hasImages = (data.images || []).length > 0;
  const tabs = [["items", "脱敏项"], ["codes", "代号表"], ...(hasImages ? [["images", "图片"]] : []), ["log", "记录"]]
    .map(([id, label]) => \`<button type="button" role="tab" aria-selected="\${ui.tab === id}" data-tab="\${id}">\${label}</button>\`).join("");
  let body;
  if (ui.tab === "codes") body = codesHtml();
  else if (ui.tab === "images") body = imagesHtml();
  else if (ui.tab === "log") body = logHtml();
  else body = itemsHtml();
  return \`<div class="tabs" role="tablist" aria-label="复核面板">\${tabs}</div><div class="side-body" data-tab="\${ui.tab}" role="tabpanel"><div class="scroll" id="sideScroll">\${body}</div></div>\`;
}
function workHtml() {
  return \`<div class="work\${ui.tab==="images"?" picture-review":""}" data-view="\${ui.view}" id="work">
    <section class="pane pane-src" aria-labelledby="h-src"><div class="pane-head"><h2 id="h-src">原件</h2><span class="small muted">只读</span><span class="spacer"></span><span class="small muted">选中文字可补标</span></div><div class="pane-body" id="srcBody"><div class="scroll">\${docHtml("src")}</div></div></section>
    <section class="pane pane-out" aria-labelledby="h-out"><div class="pane-head"><h2 id="h-out">脱敏结果</h2><span class="small muted">随确认实时更新</span><span class="spacer"></span><span class="small muted">签署前仅供核对</span></div><div class="pane-body" id="outBody"><div class="scroll">\${docHtml("out")}</div></div></section>
    <aside class="side" aria-label="复核面板" id="images-panel-wrap">\${sideHtml()}</aside>
  </div>\`;
}

// ── 图片区（票32：每张图都要看原图、看实际遮盖预览，才能确认） ──
const blobs = new Map();
${imageLabelScript}
function onDisplayed(canvas, img) {
  const block=canvas.closest("[data-imgblock]");
  if (!block || !canvas.isConnected) return;
  const preview=block.querySelector("[data-imgcand]");
  block.querySelector("[data-imgconfirm]").disabled=img.confirmed || !canvas.__image || preview.hidden;
}
function imgOp(body) {
  return post("/api/decision", body).then((next) => { data = next; invalidate(); }).catch((e) => alert("图片操作失败：" + e.message));
}
async function blobUrl(key, path) {
  let u = blobs.get(key);
  if (!u) {
    const r = await request(path);
    if (!r.ok) { const out = await r.json().catch(() => ({})); throw new Error(out.error || ("HTTP " + r.status)); }
    u = URL.createObjectURL(await r.blob());
    blobs.set(key, u);
  }
  return u;
}
function dropStaleBlobUrls() {
  for (const [key, u] of blobs) {
    const i = Number(key.split(":")[0]), rev = Number(key.split(":")[1]);
    const img = (data.images || []).find((x) => x.index === i);
    if (!img || (!key.endsWith(":original") && img.revision !== rev)) { URL.revokeObjectURL(u); blobs.delete(key); }
  }
}
function paintImage(canvas, image, boxes, drag) {
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  ctx.lineWidth = Math.max(2, canvas.width / 400);
  ctx.font = Math.max(12, canvas.width / 70) + "px system-ui";
  const focus = canvas.closest("[data-imgblock]").querySelector("[data-imgfocus]")?.value;
  for (const box of boxes) {
    if (focus && (focus === "codes" ? box.kind !== "barcode" : String(box.id) !== focus)) continue;
    ctx.strokeStyle = box.decision === "mask" ? "#c45d0b" : "#148245";
    ctx.strokeRect(box.x, box.y, box.width, box.height);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fillText("#" + box.id, box.x + 3, Math.max(16, box.y - 3));
  }
  if (drag) { ctx.strokeStyle = "#185b9a"; ctx.strokeRect(drag.x, drag.y, drag.ex - drag.x, drag.ey - drag.y); }
}
async function viewOriginal(img, canvas, quiet) {
  try {
    const url = await blobUrl(img.index + ":0:original", "/api/image?image=" + img.index + "&view=original");
    const image = await new Promise((resolve, reject) => { const im = new Image(); im.onload = () => resolve(im); im.onerror = () => reject(new Error("image_load_failed")); im.src = url; });
    canvas.__image = image;
    canvas.hidden = false;
    canvas.previousElementSibling.hidden = true;
    onDisplayed(canvas, img);
    paintImage(canvas, image, img.boxes, null);
  } catch (e) { if (!quiet) alert("原图加载失败：" + e.message); }
}
async function viewPreview(img, cand, canvas, quiet) {
  try {
    const url = await blobUrl(img.index + ":" + img.revision + ":preview", "/api/image?image=" + img.index + "&revision=" + img.revision);
    await new Promise((resolve, reject) => { cand.onload = () => resolve(); cand.onerror = () => reject(new Error("preview_load_failed")); cand.src = url; });
    cand.hidden = false;
    cand.previousElementSibling.hidden = true;
    onDisplayed(canvas, img);
    const cur = (data.images || []).find((x) => x.index === img.index);
    if (cur && canvas.__image) paintImage(canvas, canvas.__image, cur.boxes, null);
  } catch (e) { if (!quiet) alert("预览加载失败：" + e.message); }
}
async function focusImage(img, canvas) {
  if (!canvas.__image) await viewOriginal(img, canvas);
  if (!canvas.isConnected || !canvas.__image) return;
  paintImage(canvas, canvas.__image, img.boxes, null);
  const selected = canvas.closest("[data-imgblock]").querySelector("[data-imgfocus]")?.value;
  const box = img.boxes.find(b => String(b.id) === selected);
  const scroll = canvas.closest(".scroll");
  const rect = canvas.getBoundingClientRect(), view = scroll.getBoundingClientRect();
  const y = rect.top + (box ? (box.y + box.height / 2) / img.height : 0) * rect.height;
  if (y < view.top || y > view.bottom) scroll.scrollTop += y - view.top - (box ? view.height / 2 : 60);
}
function attachImageDrag(canvas, img) {
  let drag = null;
  const point = (event) => {
    if (!canvas.__image) return null;
    const rect = canvas.getBoundingClientRect();
    return { x: Math.max(0, Math.min(canvas.width, (event.clientX - rect.left) * canvas.width / rect.width)), y: Math.max(0, Math.min(canvas.height, (event.clientY - rect.top) * canvas.height / rect.height)) };
  };
  canvas.addEventListener("pointerdown", (event) => { const p = point(event); if (!p) return; drag = { x: p.x, y: p.y, ex: p.x, ey: p.y }; canvas.setPointerCapture(event.pointerId); });
  canvas.addEventListener("pointermove", (event) => { if (!drag) return; const p = point(event); if (!p) return; drag.ex = p.x; drag.ey = p.y; paintImage(canvas, canvas.__image, img.boxes, drag); });
  canvas.addEventListener("pointerup", (event) => {
    if (!drag) return;
    const p = point(event); const start = drag; drag = null;
    if (!p) { if (canvas.__image) paintImage(canvas, canvas.__image, img.boxes, null); return; }
    const x = Math.floor(Math.min(start.x, p.x)), y = Math.floor(Math.min(start.y, p.y)),
      width = Math.min(canvas.width, Math.ceil(Math.max(start.x, p.x))) - x, height = Math.min(canvas.height, Math.ceil(Math.max(start.y, p.y))) - y;
    if (canvas.__image) paintImage(canvas, canvas.__image, img.boxes, null);
    if (width > 0 && height > 0) imgOp({ op: "add", image: img.index, revision: img.revision, box: { x, y, width, height, shape: "rect" } }).then(render);
  });
  canvas.addEventListener("pointercancel", () => { drag = null; if (canvas.__image) paintImage(canvas, canvas.__image, img.boxes, null); });
}
function imagesHtml() {
  const images = data.images || [];
  if (!images.length) return \`<p class="empty">这份文书没有嵌入图片。</p>\`;
  dropStaleBlobUrls();
  const blocks = images.map((img) => {
    const title = box => "#" + box.id + " " + (KIND_LABEL[box.category] || KIND_LABEL[box.kind] || "待核区域") + " · " + (box.decision === "mask" ? "遮盖" : "已移除");
    const codes = img.boxes.filter(box => box.kind === "barcode").length;
    const picker = img.boxes.length > 1 ? \`<label>原图定位
      <select class="imgfocus" aria-label="图 \${img.index + 1} 原图标记" data-imgfocus="\${img.index}">
        <option value="">全部 \${img.boxes.length} 处\${codes ? "（含 " + codes + " 处码）" : ""}</option>
        \${codes ? '<option value="codes">二维码或条码 ' + codes + ' 处</option>' : ""}
        \${img.boxes.map(box => '<option value="' + box.id + '">' + esc(title(box)) + '</option>').join("")}
      </select></label><span>仅切换标记，遮盖效果以预览为准</span>\` : "";
    const boxRows = img.boxes.map((box) => \`<div class="imgmeta">
      <button type="button" class="btn btn-ghost" data-imgview="locate" data-img="\${img.index}" data-boxid="\${box.id}">定位 \${esc(title(box))}</button>
      <button type="button" class="btn btn-ghost" data-img="\${img.index}" data-rev="\${img.revision}" data-boxop="\${box.decision === "mask" ? "remove" : "restore"}" data-boxid="\${box.id}" aria-label="图 \${img.index+1} 第 \${box.id} 处\${box.decision === "mask" ? "移除此框" : "恢复遮盖"}">\${box.decision === "mask" ? "移除此框" : "恢复遮盖"}</button>
    </div>\`).join("");
    return \`<div class="imgblock" data-imgblock="\${img.index}">
      <div class="imgmeta"><b>图 \${img.index + 1}</b><span>\${img.width}×\${img.height} · \${esc(img.part.split("/").pop())}</span><span class="tag\${img.confirmed ? "" : " tag-wait"}">\${img.confirmed ? "已确认" : "待确认"}</span></div>
      \${picker ? '<div class="imgmeta">' + picker + '</div>' : ""}
      <div class="image-pair">
        <figure><figcaption>原图 · 可拖框补遮</figcaption>
          <span class="placeholder">点「看原图」载入</span>
          <canvas hidden aria-label="原图和遮盖位置" data-imgcanvas="\${img.index}"></canvas></figure>
        <figure><figcaption>实际遮盖预览</figcaption>
          <span class="placeholder">点「看预览」检查本次结果</span>
          <img hidden class="cand" alt="实际遮盖预览" data-imgcand="\${img.index}"></figure>
      </div>
      <div class="imgmeta">
        <button type="button" class="btn btn-outline" data-imgview="both" data-img="\${img.index}">对照查看</button>
        <button type="button" class="btn btn-ghost" data-imgview="original" data-img="\${img.index}">看原图</button>
        <button type="button" class="btn btn-ghost" data-imgview="preview" data-img="\${img.index}">看预览</button>
        <button type="button" class="btn btn-outline" data-act="rectangle" data-img="\${img.index}">按坐标补框</button>
        <button class="btn" data-img="\${img.index}" data-rev="\${img.revision}" data-boxop="undo" \${img.canUndo?"":"disabled"}>撤销补改</button>
        <button class="btn" data-img="\${img.index}" data-rev="\${img.revision}" data-boxop="redo" \${img.canRedo?"":"disabled"}>重做补改</button>
        <button type="button" class="btn btn-secondary" data-imgconfirm="\${img.index}" data-rev="\${img.revision}" disabled>确认本图</button>
      </div>
      \${boxRows}
    </div>\`;
  }).join("");
  return \`<div id="images-panel"><p class="small muted" style="margin-bottom:8px">\${images.length} 张（每张都要看原图、看预览并确认；未确认任何一张图都不能定稿）</p>\${blocks}</div>\`;
}
async function mountImages() {
  if (ui.tab !== "images") return;
  for (const img of data.images || []) {
    const canvas = document.querySelector(\`[data-imgcanvas="\${img.index}"]\`);
    const cand = document.querySelector(\`[data-imgcand="\${img.index}"]\`);
    if (!canvas || !cand) continue;
    attachImageDrag(canvas, img);
    if (blobs.has(img.index + ":0:original")) viewOriginal(img, canvas, true);
    if (blobs.has(img.index + ":" + img.revision + ":preview")) viewPreview(img, cand, canvas, true);
  }
}

// ── 票30：页内拦截条（原因、门名、残留计数与可跳转的框序号，绝不含原文） ──
// 壳层静态元素；明细暂存在 ui.blockDetail，任何重绘后由 render 原样复挂，
// 直到人工关闭。
function mountBanner() {
  const banner = document.getElementById("block-banner");
  if (!banner) return;
  if (!ui.blockDetail || ui.phase !== "review") { banner.hidden = true; return; }
  banner.hidden = false;
  showBlock(ui.blockDetail);
}
function showBlock(detail) {
  const banner = document.getElementById("block-banner");
  if (!banner) return;
  banner.textContent = "";
  const row = document.createElement("div");
  row.className = "brow";
  const title = document.createElement("div");
  title.className = "btitle";
  if (detail.error === "delivery_blocked") {
    if ((detail.residuals?.ledgerSurfaceResidual ?? 0) > 0) {
      const n = (detail.candidates && detail.candidates.length) || detail.residuals.ledgerSurfaceResidual;
      title.textContent = "交付检查：同名漏处 " + n + " 处";
    } else if ((detail.residuals?.ruleResidual ?? 0) > 0) {
      title.textContent = "交付检查：规则残留 " + detail.residuals.ruleResidual + " 处";
    } else {
      title.textContent = "交付检查未通过";
    }
    if ((detail.residuals?.moneyInvariantFailures ?? 0) > 0) title.textContent += "，金额变动 " + detail.residuals.moneyInvariantFailures + " 处";
    if ((detail.residuals?.legalDateInvariantFailures ?? 0) > 0) title.textContent += "，法律事件日期变动 " + detail.residuals.legalDateInvariantFailures + " 处";
  } else if (detail.error === "review_confirmation_required") {
    title.textContent = "复核未完成：还有 " + (detail.candidates ? detail.candidates.length : 0) + " 处未确认";
  } else {
    const hints={
      xlsx_sheet_name_sensitive_review_required:"更改工作表名可能使公式失效。请检查工作表名称的标记。误标可改为保留，确需遮盖请在本机另存副本并改名后重新导入。",
      xlsx_chart_review_required:"图表的文字或引用无法原样保留。请检查图表标题、数据源和外部链接。",
      review_xlsx_required_term_remaining:"重开副本时仍找到必遮内容。请检查隐藏工作表、相邻单元格和公式结果。",
      review_package_required_term_remaining:"副本中仍有指定内容。请检查批注、图表、链接和文档属性。",
      review_adjust_invalid:"范围涉及其他标记、保留内容或已失效。请核对当前标记，重新选择范围。",review_phone_range_invalid:"选定的范围或预览已失效，请重新选择工作表和行号再预览。",review_revision_stale:"材料已改变，请刷新并重新核对。",review_semantic_findings_require_resolution:"复扫仍发现敏感内容，请检查结果并在原件选中文字补标。",visual_all_pages_must_be_confirmed:"请先在图片页核对并确认每张图片。",review_document_part_verification_failed:"文档局部检查失败，请核对表格、页眉及页脚。"};
    title.textContent = hints[detail.error] || "导出未完成，请核对标注后重试。错误代码 " + (detail.error || "未知原因");
    if (detail.reasons && detail.reasons.length) title.textContent += "（" + detail.reasons.join("；") + "）";
  }
  const close = document.createElement("button");
  close.type = "button";
  close.className = "icon-btn";
  close.setAttribute("aria-label", "关闭提示");
  close.setAttribute("data-block-close", "1");
  close.innerHTML = icon("x");
  row.append(title, close);
  banner.append(row);
  if (detail.gates && Object.keys(detail.gates).length) {
    const gates = document.createElement("div");
    gates.className = "cand";
    gates.textContent = "门：" + Object.entries(detail.gates).map(([k, v]) => k + "=" + v).join("，");
    banner.append(gates);
  }
  for (const cand of detail.candidates || []) {
    const a = document.createElement("a");
    a.className = "loc cand";
    a.textContent = cand.index !== undefined
      ? "定位第 " + cand.index + " 框 [" + cand.start + "," + cand.end + ")"
      : "定位 [" + cand.start + "," + cand.end + ")";
    a.onclick = () => { if (cand.index !== undefined) focusHit(cand.index); else focusRange(cand.start, cand.end); };
    banner.append(a);
  }
}

// 票30：跳到无框残留位置——交付检查报的是输出文本里的漏处，没有命中行可
// 定位，就在原文原位高亮区间。
function focusRange(start, end) {
  reveal(start); ui.view="both";
  window.__rangeMark = { start, end };
  render();
  const mark = document.getElementById("rangemark");
  if (mark) mark.scrollIntoView({ block: "center" });
}
function focusHit(index) {
  const e = entityOfSpan(index);
  if (!e) return;
  select(e.gi, e.indices.indexOf(index));
}
function select(gi, occ) {
  ui.sel = gi;
  ui.selOcc = Math.max(0, occ || 0);
  ui.tab = "items";
  const hit=current();if(hit)reveal(hit.span.start);
  render({ scroll: true, focusCard: true });
}

// ── 操作 ──
async function op(body) {
  if (body.op==="undo"&&!data.canUndo || body.op==="redo"&&!data.canRedo || ui.saving) return false;
  ui.saving=true;
  try {
    const next = await post("/api/decision", {...body, compact:true});
    ui.columnMsg="";
    if(next.confirmationEvents){
      data.draftNote = next.draftNote;
      if(next.annotations.length){
        for(const span of data.spans)span.confirmed=span.status!=="active";
        for(const span of next.annotations)data.spans[span.index]=span;
      }
      for(const index of next.confirmedIndices)data.spans[index].confirmed=true;
      for(const event of next.confirmationEvents)data.events.push(event);
      data.eventCount=next.eventCount;data.canUndo=next.canUndo;data.canRedo=next.canRedo;
    }else data=next;
    invalidate();
    // Undo may remove the selected manual mark. Leave the next pending
    // decision reachable without a click back into the text.
    if ((body.op==="undo"||body.op==="redo") && !current()) {
      const pending=entsOf().find(e=>e.pendCount>0);
      if(pending) {
        ui.sel=pending.gi;
        ui.selOcc=firstPending(pending);
        reveal(pending.spans[ui.selOcc].start);
      }
    }
    return true;
  } catch (e) {
    ui.blockDetail={error:e.message};
    render();
    return false;
  } finally {ui.saving=false;}
}
// Scope choices use native parser locations only. One-use authorization is
// returned by the server for exactly this preview and archive revision.
function openColumn(fact) {
  const box=document.getElementById("phoneReview");
  const field=id=>box.querySelector("#"+id);
  const choices=data.reviewColumns.filter(c=>(c.type!=="phone")===fact);
  const title=fact?"按列保留金额或法律日期":"按列核对手机号";
  const hint=fact?"只保留与列标题一致、无疑点且独占一格的金额或法律日期。请核对用途，确保所选日期不是生日。":"只处理独占一格的 11 位手机号。范围外的行、混合内容和疑点仍需逐项核对。";
  const label=c=>c.type==="money"?"金额":c.type==="date"?"法律日期":"手机号";
  const header=c=>c.header&&c.header!==label(c)?c.header+"（"+label(c)+"）":label(c);
  box.innerHTML='<div class="phone-head"><h2 id="phoneTitle">'+title+'</h2><button type="button" class="btn" id="phoneClose">关闭</button></div>'+
    '<p>'+hint+'</p>'+
    '<div class="phone-fields"><label>工作表和列<select id="phoneColumn"><option value="">请选择</option>'+
    choices.map((c,i)=>'<option value="'+i+'">工作表 '+c.sheet+' · '+esc(c.title)+' · '+esc(c.column)+' 列 · '+esc(header(c))+'</option>').join("")+
    '</select></label><label>从第几行<input id="phoneFrom" type="number" step="1" required></label>'+
    '<label>到第几行<input id="phoneTo" type="number" step="1" required></label>'+
    (fact?'<label>处置<select id="phoneAction" disabled><option value="keep">原样保留</option></select></label>':
    '<label>手机号的处置<select id="phoneAction">'+(data.mode==="alias"?'<option value="code">使用各自代号</option>':'')+
    '<option value="fullMask">遮盖全部数字</option></select></label>')+'</div>'+
    '<button class="btn btn-outline" id="phonePreview" disabled>预览影响范围</button>'+
    '<p id="phoneSummary" role="status"></p><div id="phoneRows"></div>'+
    '<div class="phone-foot"><button type="button" class="btn btn-primary" id="phoneApply" disabled>确认选定范围</button></div>';
  const select=field("phoneColumn"),from=field("phoneFrom"),to=field("phoneTo"),action=field("phoneAction"),
    preview=field("phonePreview"),apply=field("phoneApply"),summary=field("phoneSummary"),rows=field("phoneRows");
  const choice=()=>choices[select.value];
  let currentPreview=null,page=0,issues=false,requestNo=0;
  function clear() {
    requestNo++;currentPreview=null;apply.disabled=true;apply.textContent="确认选定范围";
    preview.disabled=!choice();summary.textContent="";rows.replaceChildren();
  }
  select.onchange=()=>{
    const c=choice();
    for(const control of [from,to]){
      control.min=c?.first??1;control.max=c?.last??1048576;
      control.value=c?(control===from?c.first:c.last):"";
    }
    clear();
  };
  from.oninput=to.oninput=action.onchange=clear;
  function list(){
    const r=currentPreview,source=issues?r.issues:r.selected,limit=40;
    const views=source.slice(page*limit,(page+1)*limit);
    rows.innerHTML='<div class="phone-head"><button type="button" id="phoneToggle" class="btn btn-outline" '+(!r.selected.length||!r.issues.length?"disabled":"")+'>'+
      (issues?'查看待处理行':'查看跳过的行')+'</button><span>'+ (issues?'跳过':'待处理')+' · 第 '+(page+1)+' / '+Math.max(1,Math.ceil(source.length/limit))+' 页</span>'+
      '<button type="button" id="phonePrev" class="btn" '+(!page?'disabled':'')+'>上一页</button>'+
      '<button type="button" id="phoneNext" class="btn" '+((page+1)*limit>=source.length?'disabled':'')+'>下一页</button></div>'+
      '<div class="phone-list" tabindex="0" aria-label="单元格预览"><table><thead><tr><th>单元格</th>'+
      (issues?'<th>跳过原因</th>':'<th>原件</th><th>处理后</th>')+'</tr></thead><tbody>'+
      views.map(item=>'<tr><td>'+choice().column+item.row+(item.last>item.row?' – '+choice().column+item.last:'')+'</td>'+
        (issues?'<td>'+esc(item.reason)+'</td>':'<td>'+esc(data.spans[item.index].surface)+'</td><td>'+esc(item.replacement)+'</td>')+'</tr>').join("")+
      '</tbody></table></div>';
    field("phoneToggle").onclick=()=>{issues=!issues;page=0;list();field("phoneToggle").focus();};
    field("phonePrev").onclick=()=>{page--;list();field("phonePrev").focus();};
    field("phoneNext").onclick=()=>{page++;list();field("phoneNext").focus();};
  }
  preview.onclick=async()=>{
    clear();
    const c=choice(),start=from.valueAsNumber,end=to.valueAsNumber;
    if(!from.reportValidity()||!to.reportValidity())return;
    if(start>end){summary.textContent="起始行应在结束行之前或与其相同。";return;}
    const id=requestNo;
    preview.disabled=true;summary.textContent="正在核对这列中的号码…";
    try{
      const r=await post("/api/decision",{op:fact?"preview_fact_column":"preview_phone_column",sheet:c.sheet,column:c.column,from:start,to:end,type:c.type,action:action.value});
      if(id!==requestNo||!box.open)return;
      currentPreview=r;page=0;issues=!r.selected.length;
      const n=r.selected.length;
      summary.textContent=c.title+" · "+header(c)+" · "+c.column+start+" 至 "+c.column+end+"，将"+(fact?"原样保留":"处理")+" "+r.groups+" 组"+label(c)+"、共 "+n+" 格，跳过 "+(end-start+1-n)+" 格。"+
        (action.value==="fullMask"?"副本中的星号不能用代号表还原。":"")+
        (r.reset?"改变处置后，先前确认的 "+r.reset+" 处也需重新核对。":"")+
        "签署前可以撤销，撤销后需重新核对这份材料。";
      list();
      apply.disabled=!n;apply.textContent=n?(fact?"确认原样保留 ":"确认按此处置 ")+n+" 格":"没有符合条件的单元格";
    }catch{if(id===requestNo)summary.textContent="预览失败，请检查行号和处置后重试。";}
    finally{if(id===requestNo)preview.disabled=false;}
  };
  field("phoneClose").onclick=()=>box.close();
  apply.onclick=async()=>{
    const r=currentPreview;
    if(!r||ui.saving)return;
    for(const control of box.querySelectorAll("button,select,input"))control.disabled=true;
    summary.textContent="正在保存逐项决定…";
    const ok=await op({op:fact?"confirm_fact_column":"confirm_phone_column",previewId:r.previewId});
    box.close();
    if(ok){
      ui.columnMsg=(fact?"已原样保留 ":"已处理 ")+r.selected.length+" 格"+label(choice())+"。"+(data.spans.some(isPending)?"其他项目仍需核对。":"请核对结果后签署。");
      step(1);
    }
  };
  box.showModal();select.focus();
}

function firstPending(e) { const i = e.spans.findIndex(isPending); return i < 0 ? 0 : i; }
function step(dir) {
  const list = entsOf();
  if (!list.length) return;
  const i = Math.max(0, list.findIndex((e) => e.gi === ui.sel));
  for (let k = 1; k <= list.length; k++) {
    const cand = list[(i + dir * k + list.length * 2) % list.length];
    if (cand.pendCount > 0) { select(cand.gi, firstPending(cand)); return; }
  }
  ui.sel = null; render({ focusCard: true });
}
async function confirmEntity(oneOcc) {
  const cur = current();
  if (!cur) return;
  const { e, span } = cur;
  if (oneOcc) {
    if (!isPending(span)) return;
    if (await op({ op: "confirm", index: span.index })) { step(1); }
    return;
  }
  if (e.pendCount === 0) return;
  // 票29 按实体确认：一次请求，组内每个有效框各记一条人工确认事件
  if (await op({ op: "confirm_group", surface: e.surface, role: e.role })) { step(1); }
}
async function setAction(action) {
  const cur = current();
  if (!cur || cur.span.action === action) return;
  if (await op({ op: "annotate", index: cur.span.index, action })) render({ scroll: true });
}
async function exemptEntity() {
  const cur = current();
  if (!cur) return;
  if (await op({ op: "exempt", index: cur.span.index })) render({ scroll: true, focusCard: true });
}
async function unexemptEntity() {
  const cur = current();
  if (!cur) return;
  if (await op({ op: "unexempt", index: cur.span.index })) render({ scroll: true, focusCard: true });
}
const rangeLimits = ${adjustmentWindow.toString()};
function canAdjust(span) {
  return !data.applied && rangeLimits(data.text,span,data.spans,data.headings);
}
function adjustRange() {
  const span=current()?.span;
  const bounds=span&&canAdjust(span);
  if(!bounds||ui.saving)return;
  const box=document.getElementById("adjustReview"), field=id=>box.querySelector("#"+id);
  box.innerHTML='<h2 id="adjustTitle">调整这一处的遮盖范围</h2>'+
    '<p>原标记　'+esc(span.surface)+'</p>'+
    '<div id="adjustExample"><span></span><mark></mark><span></span></div>'+
    '<p id="adjustSummary" role="status"></p>'+
    '<div class="endpoints">左端 <button class="btn btn-outline" id="leftMore">左侧多遮一字</button><button class="btn btn-outline" id="leftLess">左侧少遮一字</button></div>'+
    '<div class="endpoints">右端 <button class="btn btn-outline" id="rightLess">右侧少遮一字</button><button class="btn btn-outline" id="rightMore">右侧多遮一字</button></div>'+
    '<p class="small muted">只改这一处，其他同名位置不变。调整后需重新确认各项。若签署前退出，重开时需重新调整。</p>'+
    '<div class="dialog-foot"><button class="btn btn-secondary" id="adjustCancel">取消</button><button class="btn btn-primary" id="adjustApply">确认调整</button></div>';
  const cuts=bounds.cuts, apply=field("adjustApply");
  let left=cuts.indexOf(span.start),right=cuts.indexOf(span.end);
  const [prefix,target,suffix]=field("adjustExample").children;
  function preview(){
    const start=cuts[left],end=cuts[right];
    prefix.textContent=data.text.slice(cuts[0],start);
    target.textContent=data.text.slice(start,end);
    suffix.textContent=data.text.slice(end,cuts.at(-1));
    const retained=[prefix.textContent,suffix.textContent].filter(Boolean);
    const exempt=data.whitelist.includes(target.textContent);
    field("adjustSummary").textContent="遮盖「"+target.textContent+"」"+
      (retained.length?"，保留"+retained.map(t=>"「"+t+"」").join("和"):"")+
      (exempt?"。此写法已设为保留，请先解除豁免。":"。");
    field("leftMore").disabled=left===0;
    field("rightMore").disabled=right===cuts.length-1;
    field("leftLess").disabled=left+1>=right||cuts[left+1]>=bounds.end;
    field("rightLess").disabled=right-1<=left||cuts[right-1]<=bounds.start;
    apply.disabled=exempt||start===span.start&&end===span.end;
  }
  field("leftMore").onclick=()=>{left--;preview();};
  field("leftLess").onclick=()=>{left++;preview();};
  field("rightLess").onclick=()=>{right--;preview();};
  field("rightMore").onclick=()=>{right++;preview();};
  field("adjustCancel").onclick=()=>box.close();
  apply.onclick=async()=>{
    box.close();
    if(await op({op:"adjust",index:span.index,start:cuts[left],end:cuts[right],accepted:true}))focusHit(span.index);
  };
  preview();
  box.showModal();
}
async function dropEntity() {
  const cur = current();
  if (!cur) return;
  if (!await op({op:"drop",index:cur.span.index})) return;
  render({ scroll: true, focusCard: true });
}
async function applyBulk(v) {
  ui.bulk = v;
  const indices = entsOf().filter(e=>!e.manual && e.track!=="keep")
    .flatMap(e=>e.spans.filter(s=>isPending(s)&&s.action!==v).map(s=>s.index));
  if (indices.length) await op({op:"annotate_many",indices,action:v});
  render({ scroll:true });
}
async function applyTypeDefault() {
  const type=ui.typeSel, action=ui.typeAction;
  if (!type) return;
  const indices=data.spans.filter(s=>s.type===type&&isPending(s)&&s.action!==action).map(s=>s.index);
  if (indices.length && !await op({op:"annotate_many",indices,action})) return;
  ui.typeMsg=indices.length ? "已改 "+indices.length+" 处，请重新核对后签署。" : "没有需要修改的项。";
  render();
}
function shiftOcc(dir) {
  const cur = current();
  if (!cur) return;
  ui.selOcc = (ui.selOcc + dir + cur.e.spans.length) % cur.e.spans.length;
  render({ scroll: true });
}

// ── 代号改名 ──
function startRename(code) {
  const btn = document.querySelector(\`[data-rename="\${CSS.escape(code)}"]\`);
  if (!btn) return;
  const cell = btn.closest("td");
  cell.innerHTML = \`<label class="visually-hidden" for="renameInput">新代号</label><input class="input" id="renameInput" value="\${esc(code)}" style="width:110px">\`;
  const input = document.getElementById("renameInput");
  input.focus(); input.select();
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); finishRename(input.value.trim(), false); }
    else if (ev.key === "Escape") { ev.preventDefault(); finishRename("", true); }
  });
  input.addEventListener("focusout", () => { if (!input.dataset.saving) finishRename("", true); });
}
async function finishRename(next, cancel) {
  const input = document.getElementById("renameInput");
  if (!input) return;
  input.dataset.saving = "1";
  const old = input.defaultValue;
  if (!cancel && next && next !== old) await op({ op: "rename_code", code: old, display: next });
  render();
}

// ── 复制 ──
async function writeClipboard(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (err) { /* 回退到下面的选区复制 */ }
  const ta = document.createElement("textarea");
  ta.value = text; ta.setAttribute("readonly", ""); ta.className = "visually-hidden";
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch (err) { ok = false; }
  ta.remove();
  return ok;
}
async function copyText(kind, btn) {
  if (ui.phase !== "done" || !ui.applyInfo) return;
  const text = kind === "path" ? data.outPath : ui.applyInfo.text;
  const ok = await writeClipboard(text);
  if (btn && btn.isConnected) {
    const old = btn.innerHTML;
    btn.innerHTML = ok ? \`\${icon("check")}已复制\` : "复制失败";
    setTimeout(() => { if (btn.isConnected) btn.innerHTML = old; }, 1500);
  }
}

// ── 页面骨架 ──
function headHtml() {
  const status = \`<span class="status"><span class="dot" aria-hidden="true"></span>本地处理 · 未联网</span>\`;
  if (ui.phase === "loading") return \`<div class="head-main">\${icon("file")}<div><h1>材料脱敏 · 复核台</h1><p class="meta">正在载入复核状态…</p></div></div><div class="head-actions"><button type="button" data-palette>命令 <kbd>Ctrl K</kbd></button>\${status}</div>\`;
  if (ui.phase === "error") return \`<div class="head-main">\${icon("file")}<div><h1>材料脱敏 · 复核台</h1><p class="meta err">\${esc(ui.errText || "复核服务不可用。")}</p></div></div>\`;
  if (ui.phase === "stopped") return \`<div class="head-main">\${icon("file")}<div><h1>材料脱敏 · 复核台</h1><p class="meta">事项 \${esc(studioToken ? data.matterId.slice(0,8) : data.matterId)} · \${esc(modeLabel(data.mode))} · 已停止</p></div></div><div class="head-actions"><button type="button" data-palette>命令 <kbd>Ctrl K</kbd></button>\${status}</div>\`;
  if (ui.phase === "done") {
    const out = ui.applyInfo ? ui.applyInfo.output : (data.outPath || "");
    return \`<div class="head-main">\${icon("file")}<div><div class="title-row"><h1>\${esc(out.split(/[\\\\/]/).pop())}</h1><span class="tag">脱敏副本</span><span class="tag">已签署</span></div><p class="meta">事项 \${esc(studioToken ? data.matterId.slice(0,8) : data.matterId)} · \${esc(modeLabel(data.mode))} · \${statLine()}</p></div></div><div class="head-actions"><button type="button" data-palette>命令 <kbd>Ctrl K</kbd></button>\${status}</div>\`;
  }
  const c = counts();
  const tag = ui.phase === "exporting" ? \`<span class="tag tag-wait">正在导出</span>\` : \`<span class="tag">原件</span><span class="tag tag-wait">等待人工复核</span>\`;
  const imagesLeft=data.images?.filter(i=>!i.confirmed).length||0;
  const hint = imagesLeft ? "还有 "+imagesLeft+" 张图片待核对" : data.applied ? "已定稿" : c.pending ? \`还有 \${c.pending} 项未确认\` : "全部已确认，可以导出";
  const primary = ui.phase === "exporting"
    ? \`<span class="btn btn-primary btn-lg" aria-live="polite"><span class="spin" aria-hidden="true"></span>正在导出</span>\`
    : \`<button type="button" class="btn btn-primary btn-lg" data-act="sign" \${c.pending || imagesLeft || data.applied ? "disabled" : ""}>\${icon("check")}签署并导出</button>\`;
  return \`<div class="head-main">\${icon("file")}<div><div class="title-row"><h1>材料脱敏 · 复核台</h1>\${tag}</div><p class="meta">事项 \${esc(studioToken ? data.matterId.slice(0,8) : data.matterId)} · \${esc(modeLabel(data.mode))} · \${statLine()}</p></div></div>
    <div class="head-actions"><button type="button" data-palette>命令 <kbd>Ctrl K</kbd></button>\${status}
      <button type="button" class="icon-btn" aria-label="撤销" title="撤销最近的标注或按列核对，需重新确认" data-act="undo" \${data.applied || !data.canUndo ? "disabled" : ""}>\${icon("undo")}</button>
      <button type="button" class="icon-btn" aria-label="重做" title="重做标注修改" data-act="redo" \${data.applied || !data.canRedo ? "disabled" : ""}>\${icon("redo")}</button>
      <div class="primary-wrap">\${primary}<span class="hint" id="signHint">\${hint}</span></div>
    </div>\`;
}
function toolbarHtml() {
  if (ui.phase !== "review" && ui.phase !== "exporting") return "";
  if (ui.tab === "images") return '<div class="toolbar"><button type="button" class="btn btn-outline" data-act="returnToItems">返回文字核对</button><span role="status">'+esc(data.draftNote||"请对照原图，预览后逐张确认。")+'</span></div>';
  const right = ui.phase === "done" ? "" : \`<div class="toolbar-right">
      <span class="lbl">未确认项的处置</span>
      <div class="seg" role="radiogroup" aria-label="未确认的身份信息统一采用的处置">\${[["code", "代号"], ["fullMask", "掩码"]].map(([v, label]) => \`<button type="button" role="radio" aria-checked="\${ui.bulk === v}" data-bulk="\${v}" title="\${v === "code" ? "未确认的身份信息统一替换为代号" : "未确认的身份信息统一替换为星号"}">\${label}</button>\`).join("")}</div>
    </div>\`;
  return \`<div class="toolbar"><div class="toolbar-right" style="margin-left:0">
      <span class="lbl" style="margin-left:0">显示</span>
      <div class="seg" role="radiogroup" aria-label="显示哪些窗格">\${[["both", "原件和结果"], ["result", "只看结果"]].map(([v, label]) => \`<button type="button" role="radio" aria-checked="\${ui.view === v}" data-view="\${v}">\${label}</button>\`).join("")}</div>
    </div>\${pageControls()}\${data.reviewColumns?.some(c=>c.type==="phone")&&!data.applied?'<button type="button" class="btn btn-outline" data-act="phoneColumn">按列核对手机号</button>':''}\${data.reviewColumns?.some(c=>c.type!=="phone")&&!data.applied?'<button type="button" class="btn btn-outline" data-act="factColumn">按列保留金额或日期</button>':''}\${ui.columnMsg?'<span role="status">'+esc(ui.columnMsg)+'</span>':''}\${right}<nav class="jump" aria-label="快速定位">
    <button class="btn" data-jump="srcBody">原件</button><button class="btn" data-jump="outBody">结果</button>
    <button class="btn" data-jump="images-panel-wrap">核对</button><button class="btn" data-jump="appHead">签署</button></nav></div>\`;
}
function statusHtml() {
  if (ui.phase !== "review" || ui.tab === "images") return "";
  const list = entsOf();
  const i = list.findIndex((e) => e.gi === ui.sel);
  return \`<div class="statusbar"><div class="nav"><button type="button" class="icon-btn" aria-label="上一项" data-act="prev">\${icon("left")}</button><span>第 \${i >= 0 ? i + 1 : "–"} 项 · 共 \${list.length} 项</span><button type="button" class="icon-btn" aria-label="下一项" data-act="next">\${icon("right")}</button></div>
    <div class="keys"><span><kbd>↑</kbd><kbd>↓</kbd> 切换</span><span><kbd>1</kbd>–<kbd>5</kbd> 选择处置</span><span><kbd>Enter</kbd> 确认并下一项</span><span><kbd>Esc</kbd> 取消选择</span></div></div>\`;
}
function signDialogHtml() {
  const c = counts();
  return \`<div class="scrim"><section class="dialog" role="dialog" aria-modal="true" aria-labelledby="dlgTitle">
    <div class="dialog-head"><h2 id="dlgTitle">签署并导出</h2><button type="button" class="icon-btn" aria-label="关闭" data-dialog-close>\${icon("x")}</button></div>
    <p>将为当前文书生成脱敏副本，并签署这份复核记录。</p>
    <dl>
      <dt>处理情况</dt><dd>\${statLine()}</dd>
      <dt>输出位置</dt><dd><span class="mono">\${esc(studioToken ? "本机私有库，签署后返回列表下载副本" : data.outPath || "")}</span><br>同名文件已存在时不会覆盖</dd>
      <dt>原件</dt><dd>不会被修改</dd>
      <dt>交付检查</dt><dd>导出前核对隐私残留、金额与日期是否原样、文档能否打开。未通过时不导出，并给出页码或框序号明细。</dd>
      <dt>事项</dt><dd>\${esc(studioToken ? data.matterId.slice(0,8) : data.matterId)} · \${esc(modeLabel(data.mode))}</dd>
    </dl>
    <div class="dialog-foot"><button type="button" class="btn btn-secondary" data-dialog-close>返回修改</button><button type="button" class="btn btn-primary btn-lg" data-act="doExport">\${icon("check")}确认签署并导出</button></div>
  </section></div>\`;
}
function exportDialogHtml() {
  return \`<div class="scrim"><section class="dialog" role="dialog" aria-modal="true" aria-labelledby="dlgTitle">
    <div class="dialog-head"><h2 id="dlgTitle">正在导出</h2></div>
    <p aria-live="polite"><span class="spin" aria-hidden="true" style="display:inline-block;vertical-align:-3px;margin-right:8px"></span>交付检查与写入副本进行中，请稍候。</p>
    <div class="dialog-foot"><button type="button" class="btn btn-danger" data-act="stopExport">\${ui.stopped ? "正在停止…等待当前步骤结束" : "停止"}</button></div>
  </section></div>\`;
}
function doneHtml() {
  const info = ui.applyInfo || {};
  const gates = info.verify && info.verify.gates ? Object.entries(info.verify.gates) : [];
  const nums = Object.entries(info.counts || {}).filter(([, v]) => v > 0).map(([k, v]) => \`\${k} \${v}\`).join(" · ");
  return \`<div class="done-grid">
    <section class="pane pane-out" aria-labelledby="h-out"><div class="pane-head"><h2 id="h-out">脱敏结果</h2><span class="small muted">已导出</span><span class="spacer"></span><button type="button" class="btn btn-ghost" data-copy="out">\${icon("copy")}复制结果</button></div><div class="pane-body"><div class="scroll">\${docHtml("out")}</div></div></section>
    <aside class="side" aria-label="导出摘要"><div class="side-body"><div class="scroll summary">
      <h2>已导出脱敏副本</h2>
      <dl>
        <dt>文件</dt><dd>\${esc((info.output || "").split(/[\\\\/]/).pop())}</dd>
        <dt>位置</dt><dd><span class="mono">\${esc(info.output || "")}</span></dd>
        <dt>处理</dt><dd>\${statLine()}\${nums ? \`<br>\${esc(nums)}\` : ""}</dd>
        <dt>交付检查</dt><dd>\${gates.length ? gates.map(([k, v]) => \`\${esc(k)}=\${esc(String(v))}\`).join("；") : esc(info.verify && info.verify.status ? info.verify.status : "pass")}</dd>
        <dt>记录</dt><dd>复核决定与代号表已存入本机事项库（\${esc(studioToken ? data.matterId.slice(0,8) : data.matterId)}）</dd>
      </dl>
      <div class="rc-actions"><button type="button" class="btn btn-secondary" data-copy="path">\${icon("copy")}复制路径</button></div>
      <p class="small muted">可以关闭本页；复核服务随命令行退出。</p>
    </div></div></aside>
  </div>\`;
}
function stoppedHtml() {
  return \`<div class="center"><section class="card card-flow" role="status">
    <h2 style="font-size:var(--fs-lg);font-weight:600">已停止导出</h2>
    <p class="muted" style="margin-top:8px">本次复核没有产出交付文件。已做的决定与代号表都已存档（事项 \${esc(data ? data.matterId : "")}），重新打开可继续。</p>
  </section></div>\`;
}
function errorHtml() {
  return \`<div class="center"><section class="card card-flow" role="alert">
    <h2 style="font-size:var(--fs-lg);font-weight:600">复核状态不可用</h2>
    <p class="err" style="margin-top:8px">\${esc(ui.errText)}</p>
    <p class="muted" style="margin-top:8px">无法获取复核状态，已暂停显示内容。请确认复核命令仍在运行。</p>
  </section></div>\`;
}

// Align matching fields in the visible page only. Read all heights
// before writing spacing, even when a long comment wraps on just one side.
function alignFields() {
  if(!data?.headings?.length || ui.view!=="both" || ui.tab==="images") return;
  const a=document.querySelectorAll("#srcDoc .locator"), b=document.querySelectorAll("#outDoc .locator");
  if(!a.length || a.length!==b.length) return;
  for(const node of [...a,...b]) node.style.removeProperty("--align");
  if(window.innerWidth<=820) return;
  const gaps=[];
  for(let i=1;i<a.length;i++){
    const diff=(a[i].offsetTop-a[i-1].offsetTop)-(b[i].offsetTop-b[i-1].offsetTop);
    if(diff) gaps.push([diff>0?b[i]:a[i],Math.abs(diff)]);
  }
  for(const [node,delta] of gaps) node.style.setProperty("--align",delta+"px");
}
function pairFields(){
  if(!data?.headings?.length || ui.view!=="both" || ui.tab==="images") return;
  const left=document.querySelector("#srcBody .scroll"),right=document.querySelector("#outBody .scroll");
  if(!left||!right)return;
  for(const [from,to] of [[left,right],[right,left]]) from.onscroll=()=>{
    if(window.innerWidth>820 && Math.abs(to.scrollTop-from.scrollTop)>1)
      to.scrollTop=from.scrollTop;
  };
  alignFields();
}
const SCROLLS = ["#srcBody .scroll", "#outBody .scroll", "#sideScroll"];
function render(opts) {
  if (!data || ui.phase === "loading" || ui.phase === "error" || ui.phase === "stopped") {
    document.getElementById("appHead").innerHTML = headHtml();
    document.getElementById("toolbarSlot").innerHTML = "";
    document.getElementById("workHost").innerHTML = ui.phase === "stopped" ? stoppedHtml() : ui.phase === "error" ? errorHtml() : \`<div class="center"><p class="muted">正在载入…</p></div>\`;
    document.getElementById("statusSlot").innerHTML = "";
    document.getElementById("layer").innerHTML = "";
    mountBanner();
    return;
  }
  const kept = SCROLLS.map((s) => { const e = document.querySelector(s); return e ? e.scrollTop : null; });
  document.getElementById("appHead").innerHTML = headHtml();
  document.getElementById("toolbarSlot").innerHTML = toolbarHtml();
  document.getElementById("workHost").innerHTML = ui.phase === "done" ? doneHtml() : workHtml();
  document.getElementById("statusSlot").innerHTML = statusHtml();
  placeSplits();
  pairFields();
  SCROLLS.forEach((s, i) => { const e = document.querySelector(s); if (e && kept[i] != null) e.scrollTop = kept[i]; });
  document.getElementById("layer").innerHTML = ui.phase === "exporting" ? exportDialogHtml() : ui.dialog === "sign" ? signDialogHtml() : ui.patch ? patchHtml() : "";
  mountBanner();

  if (opts && opts.keepSearch) { const q = document.getElementById("q"); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } }
  if (opts && opts.scroll) scrollActive();
  if (opts && opts.focusCard) { const c = document.querySelector(".review-card"); if (c) c.focus({ preventScroll: true }); }
  if (ui.patch) placePatch();
  mountImages();
}
function scrollActive() {
  for (const id of ["srcBody", "outBody"]) {
    const host = document.querySelector("#"+id+" .scroll");
    const el = host && host.querySelector(".hit-active, .out-active");
    if (el) host.scrollTop += el.getBoundingClientRect().top-host.getBoundingClientRect().top-host.clientHeight/2;
  }
}

// ── 窗格可拖宽（走查增补） ──
let cols = null;
try { cols = JSON.parse(localStorage.getItem("lca-review-cols") || "null"); } catch (e) { cols = null; }
function applyCols() {
  const work = document.getElementById("work");
  if (!work) return;
  if (window.innerWidth <= 820) { work.style.gridTemplateColumns=""; return; }
  if (!cols || ui.tab === "images" || ui.view === "result") { if (work) work.style.gridTemplateColumns = ""; return; }
  const style=getComputedStyle(work);
  const width=work.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
  const gap=parseFloat(style.columnGap);
  const side = Math.max(280, Math.min(Math.round(cols.w3), Math.round(width * 0.45)));
  const rest = width - gap * 2 - side;
  const w1 = Math.min(rest-180, Math.max(180, Math.round(rest * cols.f1)));
  work.style.gridTemplateColumns = \`\${w1}px \${rest - w1}px \${side}px\`;
}
function placeSplits() {
  const main = document.getElementById("main");
  const work = document.getElementById("work");
  if (!main || !work) return;
  main.querySelectorAll(".split").forEach((n) => n.remove());
  if (ui.phase !== "review" || ui.tab === "images" || ui.view === "result" || window.innerWidth <= 820) return;
  const src = work.querySelector(".pane-src");
  const out = work.querySelector(".pane-out");
  const side = work.querySelector(".side");
  if (!src || !out || !side) return;
  if (!cols) cols = { f1: 0.5, w3: side.offsetWidth || 356 };
  applyCols();
  const mk = (key, viewportLeft) => {
    const h = document.createElement("div");
    h.className = "split";
    h.style.left = Math.round(viewportLeft - main.getBoundingClientRect().left - 6) + "px";
    h.title = "拖动调整窗格宽度";
    h.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      h.setPointerCapture(ev.pointerId);
      const onMove = (e2) => {
        if (key === "f1") {
          const srcBox = src.getBoundingClientRect();
          const sideBox = side.getBoundingClientRect();
          const restWidth = Math.max(300, sideBox.left - 16 - srcBox.left);
          cols.f1 = Math.min(0.8, Math.max(0.2, (e2.clientX - srcBox.left) / restWidth));
        } else {
          const workBox = work.getBoundingClientRect();
          cols.w3 = Math.min(workBox.width * 0.45, Math.max(280, workBox.right - e2.clientX));
        }
        applyCols();
        const target = key === "f1"
          ? out.getBoundingClientRect().left
          : side.getBoundingClientRect().left;
        h.style.left = Math.round(target - main.getBoundingClientRect().left - 6) + "px";
      };
      const onUp = () => {
        alignFields();
        h.removeEventListener("pointermove", onMove);
        h.removeEventListener("pointerup", onUp);
        try { localStorage.setItem("lca-review-cols", JSON.stringify(cols)); } catch (e3) { /* 本地持久化失败忽略，仅本次会话生效 */ }
      };
      h.addEventListener("pointermove", onMove);
      h.addEventListener("pointerup", onUp);
    });
    main.append(h);
  };
  mk("f1", out.getBoundingClientRect().left);
  mk("w3", side.getBoundingClientRect().left);
}
window.addEventListener("resize", () => { applyCols(); placeSplits(); alignFields(); if (ui.patch) placePatch(); });

// ── 划词补标 ──
const PATCH_CHIPS = ["name", "org_suffix", "address_label", "phone", "landline", "email", "id_card"];
function absOffset(node, offset) {
  const host = document.getElementById("srcDoc");
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let acc = pageBounds()[0];
  while (walker.nextNode()) {
    const n = walker.currentNode;
    const units = n.parentElement?.dataset.units;
    if (n === node) return units ? null : acc + offset;
    acc += units ? Number(units) : n.textContent.length;
  }
  return null;
}
function readSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const host = document.getElementById("srcDoc");
  if (!host || !host.contains(range.startContainer) || !host.contains(range.endContainer)) return null;
  if (range.startContainer.nodeType !== 3 || range.endContainer.nodeType !== 3) return null;
  const start = absOffset(range.startContainer, range.startOffset);
  const end = absOffset(range.endContainer, range.endOffset);
  if (start === null || end === null || start >= end || data.headings?.some(h=>start<h.end&&end>h.start)) return null;
  const rect = range.getBoundingClientRect();
  return { start, end, text: data.text.slice(start, end), rect: { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width } };
}
const literalRanges = ${patchRanges.toString()};
function patchHtml() {
  const p = ui.patch;
  if (p.count === undefined) {
    const ranges = /[\\r\\n\\t]/.test(p.text) || !p.text.trim() ? [] : literalRanges(data.text,p.text,data.spans,data.headings);
    p.count = ranges.some(r=>r.start===p.start) ? ranges.length : 0;
  }
  const chips = data.types.filter((t) => PATCH_CHIPS.includes(t.key));
  const more = data.types.filter((t) => !PATCH_CHIPS.includes(t.key));
  const known = chips.some((t) => t.key === p.type) || more.some((t) => t.key === p.type);
  if (!known) p.type = data.types[0] ? data.types[0].key : "name";
  const labelOf = (key) => { const t = data.types.find((x) => x.key === key); return t ? t.label : key; };
  return \`<div class="patch" role="dialog" aria-label="补标选中文字">
    <div class="patch-head"><span>补标「\${esc(p.text.length > 14 ? p.text.slice(0, 14) + "…" : p.text)}」</span><button type="button" class="icon-btn" aria-label="取消" data-patch-close>\${icon("x")}</button></div>
    <div class="chips" role="group" aria-label="类型">\${chips.map((t) => \`<button type="button" aria-pressed="\${p.type === t.key}" data-ptype="\${esc(t.key)}">\${esc(t.label)}</button>\`).join("")}</div>
    <div class="patch-foot">
      <label class="visually-hidden" for="patchMore">更多类型</label>
      <select class="input" id="patchMore"><option disabled value=""\${chips.some(t=>t.key===p.type)?" selected":""}>更多类型</option>\${more.map((t) => \`<option value="\${esc(t.key)}"\${p.type === t.key ? " selected" : ""}>\${esc(labelOf(t.key))}</option>\`).join("")}</select>
      <div class="seg" role="group" aria-label="处置">\${[["code", "代号"], ["fullMask", "掩码"], ["erase", "擦除"]].map(([v, label]) => \`<button type="button" aria-pressed="\${p.action === v}" data-pact="\${v}">\${label}</button>\`).join("")}</div>
      <button type="button" class="btn btn-primary" data-act="patchAdd">\${icon("pencil")}标为敏感</button>
    </div>
    \${p.count>1 ? \`<button type="button" class="btn btn-outline" data-act="patchAll">同时补标本份 \${p.count} 处</button><small>只处理写法相同的未标文字。请核对同名和角色，可一次撤销。</small>\` : ""}
  </div>\`;
}
function placePatch() {
  const p = ui.patch, el = document.querySelector(".patch");
  if (!p || !el) return;
  const half = el.offsetWidth / 2;
  const left = Math.min(Math.max(p.rect.left + p.rect.width / 2 - half, 8), Math.max(window.innerWidth - el.offsetWidth - 8, 8));
  const above = p.rect.top - el.offsetHeight - 8;
  el.style.left = left + "px";
  el.style.top = Math.max(8,Math.min(above < 8 ? p.rect.bottom + 8 : above, window.innerHeight - el.offsetHeight - 8)) + "px";
}
function closePatch() {
  ui.patch = null;
  document.getElementById("layer").innerHTML = "";
  document.querySelectorAll(".tx-sel").forEach((e) => e.classList.remove("tx-sel"));
}
async function addPatch(all = false) {
  const p = ui.patch;
  if (!p) return;
  if (data.text.slice(p.start, p.end) !== p.text) { closePatch(); return; }
  if (await op({ op: all ? "patch_all" : "patch_add", count:p.count, start: p.start, end: p.end, type: p.type, action: p.action })) {
    closePatch();
    const added = data.spans.findLast(s=>s.start===p.start && s.end===p.end);
    const e = added ? entityOfSpan(added.index) : null;
    if (e) select(e.gi, e.indices.indexOf(added.index)); else render();
  }
}

// ── 导出（处理中可停止） ──
async function doExport() {
  ui.dialog = null;
  ui.phase = "exporting";
  ui.stopped = false;
  render();
  try {
    const receipt = await post("/api/apply", {});
    ui.applyInfo = receipt;
    if (receipt.reviewState) {
      data = { ...data, applied: receipt.reviewState.applied, events: receipt.reviewState.events, eventCount: receipt.reviewState.eventCount };
      invalidate();
    }
    ui.phase = "done";
  } catch (e) {
    const detail = e.detail || {};
    if (ui.stopped && detail.error === "review_session_closed") {
      ui.phase = "stopped";
    } else {
      ui.phase = "review";
      ui.blockDetail = detail.error ? detail : { error: e.message };
      render();
      return;
    }
  }
  render();
}
async function stopExport() {
  if (ui.stopped) return;
  ui.stopped = true;
  render();
  try {
    const res = await request("/api/shutdown", { method: "POST", headers: { "content-type": "application/json", "x-lca-review": "1" }, body: "{}" });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) ui.stopped = false;
  } catch (e) { /* 服务可能已随停止关闭；导出请求的落点（done/stopped）会如实显示 */ }
  render();
}

// ── 事件 ──
document.addEventListener("click", (ev) => {
  const t = ev.target;
  const jump=t.closest("[data-jump]")?.dataset.jump;
  if(jump){
    if(jump==="srcBody" && ui.view!=="both"){ui.view="both";render()}
    const host=document.getElementById(jump);
    (host?.closest(".pane")||host)?.scrollIntoView({block:"start"});
    return;
  }
  if (t.closest("[data-page]")) {
    part+=Number(t.closest("[data-page]").dataset.page);
    ui.sel=null;ui.patch=null;window.__rangeMark=null;
    const [from,to]=pageBounds();
    const target=data.spans.find(s=>isPending(s)&&s.start>=from&&s.end<=to);
    if(target) {focusHit(target.index);return;}
    render();
    for(const host of document.querySelectorAll(".pane-body .scroll")) host.scrollTop=0;
    return;
  }
  if (t.closest("[data-patch-close]")) { closePatch(); return; }
  const hit=t.closest("[data-i]");
  if (hit && ui.phase==="review" && !window.getSelection()?.toString()) {
    window.__rangeMark=null; focusHit(Number(hit.dataset.i));
    if(window.innerWidth<=820)document.querySelector(".review-card")?.scrollIntoView({block:"center"});
    return;
  }
  if (ui.patch && !t.closest(".patch")) { closePatch(); }
  if (t.classList && t.classList.contains("scrim")) { ui.dialog = null; render();document.querySelector('[data-act="sign"]')?.focus(); return; }
  const el = t.closest("[data-view],[data-bulk],button[data-tab],[data-goto],[data-chev],[data-occ],[data-action],[data-act],[data-copy],[data-rename],[data-dialog-close],[data-ptype],[data-pact],[data-locate],[data-imgview],[data-imgconfirm],[data-boxop],[data-block-close]");
  if (!el) return;
  const d = el.dataset;
  if (d.view) { ui.view = d.view; render(); applyCols(); return; }
  if (d.bulk) { applyBulk(d.bulk); return; }
  if (d.tab) { ui.tab = d.tab; render(); document.getElementById("sideScroll").scrollTop=0; return; }
  if (d.goto !== undefined) {
    if (!t.closest(".chev")) {
      ev.preventDefault(); // 选中不折叠展开态
      const det = el.closest(".entity");
      select(Number(d.goto), firstPending(entsOf().find(e=>e.gi===Number(d.goto))));
      if (det) det.open = true;
    }
    return;
  }
  if (d.occ !== undefined) { const det = el.closest(".entity"); select(Number(det.dataset.e), Number(d.occ)); return; }
  if (d.chev !== undefined) { ev.preventDefault(); const det = el.closest(".entity"); det.open = !det.open; return; }
  if (d.blockClose) { ui.blockDetail = null; render(); return; }
  if (d.action) { setAction(d.action); return; }
  if (d.copy) { copyText(d.copy, el); return; }
  if (d.rename) { startRename(d.rename); return; }
  if (d.locate !== undefined) {
    const s=data.spans.find(s=>s.start===Number(d.locate)&&s.status!=="dropped");
    if (s) focusHit(s.index); else focusRange(Number(d.locate),Number(d.locate)+1);
    return;
  }
  if (d.dialogClose !== undefined) { ui.dialog = null; render();document.querySelector('[data-act="sign"]')?.focus(); return; }
  if (d.ptype) { ui.patch.type = d.ptype; document.getElementById("layer").innerHTML = patchHtml(); placePatch(); return; }
  if (d.pact) { ui.patch.action = d.pact; document.getElementById("layer").innerHTML = patchHtml(); placePatch(); return; }
  if (d.imgview) {
    const img = (data.images || []).find((x) => x.index === Number(d.img));
    const canvas = document.querySelector(\`[data-imgcanvas="\${d.img}"]\`);
    const cand = document.querySelector(\`[data-imgcand="\${d.img}"]\`);
    if (img && canvas && cand) {
      if (d.imgview === "locate") {
        const picker = canvas.closest("[data-imgblock]").querySelector("[data-imgfocus]");
        if (picker) { picker.value = d.boxid; picker.focus({preventScroll:true}); }
        focusImage(img, canvas);
        return;
      }
      if (d.imgview !== "preview") viewOriginal(img, canvas);
      if (d.imgview !== "original") viewPreview(img, cand, canvas);
    }
    return;
  }
  if (d.imgconfirm !== undefined) { imgOp({ op: "confirm", image: Number(d.imgconfirm), revision: Number(d.rev) }).then(render); return; }
  if (d.act==="rectangle") {
    const img=data.images.find(i=>i.index===Number(d.img));
    enterRectangle(img.width,img.height,box=>imgOp({op:"add",image:img.index,revision:img.revision,box}).then(render));return;
  }
  if (d.boxop) { imgOp({ op: d.boxop, image: Number(d.img), revision: Number(d.rev), id: Number(d.boxid) }).then(render); return; }
  switch (d.act) {
    case "listPrev": case "listNext":
      ui.page+=d.act==="listPrev"?-1:1;
      document.getElementById("matches").innerHTML=matchesHtml();
      return;
    case "returnToItems": ui.tab="items";render();return;
    case "markSearch": {
      const term=ui.query.trim();
      if(!term)return;
      for(let pos=data.text.indexOf(term);pos!==-1;pos=data.text.indexOf(term,pos+1)){
        const end=pos+term.length;
        if(data.headings?.some(h=>h.start<end&&h.end>pos))continue;
        if(data.spans.some(s=>s.status!=="dropped"&&s.start<end&&s.end>pos))continue;
        focusRange(pos,end);
        const rect=document.getElementById("q").getBoundingClientRect();
        ui.patch={start:pos,end,text:term,type:"name",action:"code",rect};
        render();document.querySelector('[data-act="patchAdd"]')?.focus();return;
      }
      el.textContent="匹配处已标注或有交叠";return;
    }
    case "findText": {
      const term=ui.query.trim();
      let pos=data.text.indexOf(term,ui.findFrom||0);
      if(pos<0)pos=data.text.indexOf(term);
      if(pos<0)return;
      ui.findFrom=pos+term.length;
      const hit=data.spans.find(s=>s.start<ui.findFrom&&s.end>pos&&s.status!=="dropped");
      if(hit)focusHit(hit.index); else focusRange(pos,ui.findFrom);
      return;
    }
    case "sign": if (!counts().pending && !data.applied) { ui.dialog = "sign"; render(); const b = document.querySelector('[data-act="doExport"]'); if (b) b.focus(); } return;
    case "doExport": doExport(); return;
    case "stopExport": stopExport(); return;
    case "confirm": confirmEntity(false); return;
    case "confirmFacts":
      op({ op:"confirm_facts", previewId:d.pageId }).then(ok => { if (ok) step(1); });
      return;
    case "confirmOne": confirmEntity(true); return;
    case "exempt": exemptEntity(); return;
    case "unexempt": unexemptEntity(); return;
    case "adjust": adjustRange(); return;
    case "drop": dropEntity(); return;
    case "prev": step(-1); return;
    case "next": step(1); return;
    case "occPrev": shiftOcc(-1); return;
    case "occNext": shiftOcc(1); return;
    case "undo": op({ op: "undo" }).then(() => render()); return;
    case "redo": op({ op: "redo" }).then(() => render()); return;
    case "phoneColumn": openColumn(false); return;
    case "factColumn": openColumn(true); return;
    case "typeApply": {
      const t = document.getElementById("td-type");
      const a = document.getElementById("td-action");
      if (t && a) { ui.typeSel = t.value; ui.typeAction = a.value; applyTypeDefault(); }
      return;
    }
    case "patchAll": addPatch(true); return;
    case "patchAdd": addPatch(); return;
    default: return;
  }
});
document.addEventListener("input", (ev) => {
  if (ev.target.id === "q") {
    ui.query=ev.target.value;ui.page=0;ui.findFrom=0;
    document.getElementById("matches").innerHTML=matchesHtml();
  }
});
document.addEventListener("change", (ev) => {
  if (ev.target.matches("[data-imgfocus]")) {
    const img = data.images.find(i => i.index === Number(ev.target.dataset.imgfocus));
    if (img) focusImage(img, ev.target.closest("[data-imgblock]").querySelector("canvas"));
  }
  if (ev.target.id === "patchMore") { ui.patch.type = ev.target.value; document.getElementById("layer").innerHTML = patchHtml(); placePatch(); }
});
document.addEventListener("keydown", (ev) => {
  if (ev.target.closest("dialog") || ev.target.closest('[data-act="adjust"]')) return;
  if (ui.dialog==="sign" && ev.key==="Tab"){
    const buttons=[...document.querySelectorAll(".dialog button:not([disabled])")];
    ev.preventDefault();buttons[(buttons.indexOf(document.activeElement)+(ev.shiftKey?-1:1)+buttons.length)%buttons.length]?.focus();return;
  }
  if (ev.isComposing || ev.repeat && ev.key === "Enter" || ev.key === "Enter" && ev.target.closest("button,summary") || ev.target.id === "renameInput") return; // 改名输入自己的键处理已挂在其上
  if (ui.tab === "images" && !ui.dialog) {
    if (ev.target.matches("[data-imgfocus]")) return;
    if (ev.key === "Escape") { ui.tab="items"; render(); }
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ["y","z"].includes(ev.key.toLowerCase())) {
      ev.preventDefault();
      const block=ev.target.closest("[data-imgblock]") || document.querySelector("[data-imgblock]:only-of-type");
      block?.querySelector(ev.shiftKey || ev.key.toLowerCase()==="y" ? "[data-boxop=redo]" : "[data-boxop=undo]")?.click();
    }
    return;
  }
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.target.closest("input, select, textarea") && ev.key.toLowerCase() === "z") { ev.preventDefault(); op({ op: ev.shiftKey ? "redo" : "undo" }).then(() => render()); return; }
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.target.closest("input, select, textarea") && ev.key.toLowerCase() === "y") { ev.preventDefault(); op({ op: "redo" }).then(() => render()); return; }
  if (ui.dialog === "sign") {
    if (ev.key === "Enter" && !ev.target.closest("button")) { ev.preventDefault(); doExport(); }
    else if (ev.key === "Escape") { ui.dialog = null; render();document.querySelector('[data-act="sign"]')?.focus(); }
    return;
  }
  if (ui.patch && ev.key === "Escape") { closePatch(); return; }
  if (ui.phase !== "review" || ui.patch || ev.target.closest("input, select, textarea")) return;
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") { ev.preventDefault(); step(ev.key === "ArrowDown" ? 1 : -1); }
  else if (ev.key === "Enter") { ev.preventDefault(); confirmEntity(false); }
  else if (ev.key === "Escape") { ui.sel = null; render(); }
  else if (/^[1-5]$/.test(ev.key) && current()) { setAction(ACTIONS[Number(ev.key) - 1][0]); }
});
let selectionTimer = 0;
document.addEventListener("selectionchange", () => {
  if (!data || ui.phase !== "review" || data.applied) return;
  clearTimeout(selectionTimer);
  selectionTimer = setTimeout(() => {
    if (ui.patch || document.querySelector("dialog[open]")) return;
    const s = readSelection();
    if (!s) return;
    // 与已有标注（含豁免）重叠的选区不开补标条——服务端会具名拒绝
    const overlaps = data.spans.some((span) => span.status !== "dropped" && s.start < span.end && span.start < s.end);
    if (overlaps) return;
    ui.patch = { ...s, type: "name", action: "code" };
    render();
  }, 250);
});
if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
  document.documentElement.dataset.theme = "dark";
}

request("/api/state").then((res) => { if (!res.ok) throw new Error("HTTP " + res.status); return res.json(); }).then((snapshot) => {
  data = snapshot;
  ui.phase = "review";
  const list = buildEnts();
  const first = list.find((e) => e.pendCount > 0);
  if (first) { reveal(first.firstStart); ui.sel = first.gi; ui.selOcc = firstPending(first); }
  if (data.applied) ui.phase = "done";
  render({scroll:true});
}).catch((e) => {
  ui.phase = "error";
  ui.errText = "载入失败：" + (e.message || "review_unreachable");
  render();
});
${familyScript}
${coordinateScript}
</script>
</body>
</html>
`;
