"""Operate the local studio on five synthetic inputs. Run on a test PC using Playwright and a temporary private vault."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import traceback
from tempfile import TemporaryDirectory
from threading import Thread, Event
import time
from zipfile import ZipFile

import psutil
from playwright.sync_api import sync_playwright


def report_error(kind, exc, trace):
    frames = [f.lineno for f in traceback.extract_tb(trace) if Path(f.filename).parent == Path(__file__).parent]
    if os.getenv('GITHUB_ACTIONS'):
        print(f"::error title=Batch review::{kind.__name__} at {frames}", flush=True)
    else:
        sys.__excepthook__(kind, exc, trace)

sys.excepthook = report_error

def ms(t):
    return int(round(1000 * (time.perf_counter() - t)))


def digest(data):
    return sha256(data).hexdigest()


class Monitor:
    """Sample studio and descendants only, excluding Chromium and test driver."""
    def __init__(self, process):
        self.root = psutil.Process(process.pid)
        self.peak = self.maximum = self.samples = 0
        self.used = {}
        self.stop = Event()
        self.thread = Thread(target=self.poll, daemon=True)
        self.thread.start()

    def poll(self):
        while not self.stop.is_set():
            total = alive = 0
            try:
                processes = [self.root, *self.root.children(recursive=True)]
            except (psutil.NoSuchProcess,psutil.AccessDenied):
                return
            for proc in processes:
                try:
                    with proc.oneshot():
                        cpu, rss = proc.cpu_times(), proc.memory_info().rss
                        self.used[proc.pid,proc.create_time()] = cpu.user + cpu.system
                        total += rss
                        alive += 1
                except (psutil.NoSuchProcess,psutil.AccessDenied):
                    pass
            self.samples += 1
            self.peak = max(total,self.peak)
            self.maximum = max(alive,self.maximum)
            self.stop.wait(.05)

    def snapshot(self):
        return dict(sampledCpuMs=round(sum(self.used.copy().values())*1000),
                    peakTreeMiB=round(self.peak/2**20), peakProcesses=self.maximum,
                    sampledProcesses=len(self.used), samples=self.samples)


def fixtures(lease):
    doc = lease.read_bytes()
    assert digest(doc) == 'd436b797d940086347492331b74c0ca70fe8105f2ca65c0afe2766b033d8eb02'
    return {
        '合成起诉记录.txt': '原告张三与被告李四签订租赁合同。\n签订日为2025年4月12日，租金 4500 元。\n联系电话：13812345678。'.encode(),
        '合成欠款清单.md': '# 租金明细\n\n原告张三，被告李四。\n\n- 截至2026年1月5日\n- 尚欠 9000 元\n'.encode(),
        '合成催收通知.txt': '原告张三要求被告李四于2026年2月1日前支付租金 9000 元。\n联系邮箱：notice42@example.net。'.encode(),
        '合成证据目录.md': '# 证据目录\n\n原告张三提交租赁合同。被告李四提交收据。\n\n收据日期为2026年1月8日，金额 2700 元。\n'.encode(),
        '合成租赁卷.docx': doc,
    }


def receiver(out, originals):
    """Check downloaded files only, without engine or local approval data."""
    from docx import Document
    targets = ['张三','李四','13812345678','notice42@example.net','110105199003074210',
               '北京宏图科技有限公司','林晓梅','江州市临江区幸福路八十八号三栋二单元','HT-2024-0317']
    facts = ['2025年4月12日','4500 元','2026年1月5日','9000 元','2026年2月1日',
             '2026年1月8日','2700 元','月租金四千五百元','（2026）海民初1024号']
    seen = {role: set() for role in ['原告', '被告']}
    reads=[]
    for index,(name, source) in enumerate(originals.items(),1):
        ext=Path(name).suffix
        path=out/('copy-'+str(index)+ext)
        result=path.read_bytes()
        def text(data):
            if ext=='.docx':
                blocks=Document(BytesIO(data)).paragraphs
                assert len(blocks)==24
                return '\n'.join(p.text for p in blocks)
            return data.decode('utf-8-sig')
        a,b=text(source),text(result)
        word=False
        if ext=='.docx':
            with ZipFile(path) as z:
                assert not z.testzip()
                word=all(('第'+str(j)+'节。') in b for j in range(1,25))
                assert not any(t.encode() in z.read(s) for s in z.namelist() for t in targets)
        token=r'[：: ]*(<[^<>\n]+>)'
        hits={role:re.findall(role+token,b) for role in seen}
        if ext=='.docx':
            # The employer in the second clause is not a second defendant.
            pairs=re.findall('原告'+token+'与被告'+token+'签订房屋租赁合同',b)
            hits={role:[pair[k] for pair in pairs] for k,role in enumerate(seen)}
        for role in seen:
            seen[role].update(hits[role])
        reads.append(dict(number=index,outputSha256=digest(result),bytes=len(result),
                          expected=sum(a.count(t) for t in targets),residuals=sum(b.count(t) for t in targets),
                          facts=sum(a.count(t) for t in facts),changed=sum(abs(b.count(t)-a.count(t)) for t in facts),
                          roleAliases=[len(hits[role]) for role in seen],
                          changedEmployerVerbs=abs(a.count('被告为')-b.count('被告为')),
                          structure=(word if ext=='.docx' else b.count('\n')==a.count('\n'))))
    return dict(copies=reads, sameAliases=all(len(s)==1 for s in seen.values()) and
                seen['原告'].isdisjoint(seen['被告']))


def run(kit,out,samples,report,restore=False):
    with TemporaryDirectory() as directory,sync_playwright() as driver:
        tmp=Path(directory)
        files=[]
        for name,data in samples.items():
            f=tmp/name
            f.write_bytes(data)
            files.append(f)
        browser=driver.chromium.launch(executable_path=os.getenv('LCA_CHROMIUM','/usr/bin/chromium'))
        page=browser.new_page(viewport=dict(width=1340,height=840),locale='zh-CN')
        page.set_default_timeout(90000)
        errors,external=[],[]
        page.on('pageerror',lambda e: errors.append(1))
        page.on('request',lambda r:external.append(1) if r.url.startswith('http') and not r.url.startswith('http://127.0.0.1:') else None)
        page.on('dialog',lambda d:d.accept())
        t0=time.perf_counter()
        runner=[str(kit/'node.exe')] if os.name=='nt' else ['taskset','-c','0,1',str(kit/'node')]
        env={k:v for k,v in os.environ.items() if k.upper()!='PSMODULEPATH'}
        proc=subprocess.Popen([*runner,str(kit/'app/dist/cli/lca.js'),'studio'],
               env=dict(env,LCA_NO_BROWSER='1',LCA_VAULT_ROOT=str(tmp/'vault'),LCA_RELEASE_CHANNEL=str(kit/'models')),
               stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
        meter=Monitor(proc)
        def shot(name):
            page.screenshot(path=out/(name+'.png'))
        rows=report['rows']
        try:
            url=proc.stdout.readline().decode().strip().split()[-1]
            assert url.startswith('http://127.0.0.1:')
            page.goto(url)
            page.locator('#jobs > *').first.wait_for()
            assert not page.locator('.row').count()
            report.update(browser=browser.version,studioReadyMs=ms(t0))
            page.select_option('#project','new')
            page.fill('#projectName','合成租赁争议')
            frame=page.frame_locator('iframe')
            # Read the first visible job state from the rendered rows, not the database.
            page.evaluate("""names=>{
              window.ready = {};
              const start = performance.now();
              new MutationObserver(()=>{
                for(const row of document.querySelectorAll('#jobs .row')){
                  const i=names.indexOf(row.querySelector('strong')?.textContent);
                  if(i>=0 && row.querySelector('.pill.review')) window.ready[i] ??= Math.round(performance.now()-start);
                }
              }).observe(document.querySelector('#jobs'),{childList:true,subtree:true});
            }""",list(samples))
            start=time.perf_counter()
            page.locator('#picker').set_input_files(files)
            names=list(samples)
            for sequence in range(5):
                prior=ms(start)
                if sequence:
                    page.locator('#nextReview:visible').click()
                frame.locator('#srcDoc').wait_for()
                label=page.locator('#label').inner_text()
                i=next(j for j,name in enumerate(names) if name in label)
                name=names[i]
                assert not any(r['number']==i+1 for r in rows)
                ready=page.evaluate('(n)=>window.ready[n]',i)
                rec=dict(number=i+1,ext=Path(name).suffix,inputSha256=digest(samples[name]),readyMs=ready,
                         nextWaitMs=ms(start)-prior,openedMs=ms(start))
                rows.append(rec)
                print('opened',rec,flush=True)
                if not sequence or name.endswith('docx'):
                    shot('first' if not sequence else 'word')
                rec['factPages']=[]
                for step in range(50):
                    if frame.locator('[data-act="sign"]').is_enabled():
                        break
                    keep=frame.locator('[data-act="confirmFacts"]:visible')
                    grouped=keep.count()>0
                    if grouped:
                        links=frame.locator('.fact-link')
                        size=links.count()
                        assert 2 <= size <= 4 and str(size) in keep.inner_text()
                        if not any(r['factPages'] for r in rows):
                            keep.scroll_into_view_if_needed()
                            shot('facts')
                            (out/'facts-ax.txt').write_text(frame.locator('.fact-check').aria_snapshot(),encoding='utf8')
                        rec['factPages'].append(size)
                    with page.expect_response(lambda r:r.url.endswith('/api/decision')) as resp:
                        if grouped:
                            keep.press('Space')
                        else:
                            frame.locator('[data-act="confirm"]:enabled').click()
                    if grouped:
                        assert len(resp.value.json()['confirmedIndices'])==size
                    assert resp.value.ok
                    frame.locator('[data-act="confirm"]:enabled,[data-act="sign"]:enabled').first.wait_for()
                rec.update(confirmations=step,confirmMs=ms(start))
                frame.locator('[data-act="sign"]').click()
                with page.expect_response(lambda r:r.url.endswith('/api/apply')) as result:
                    frame.locator('[data-act="doExport"]').click()
                assert result.value.ok
                rec['signedMs']=ms(start)
                row=page.locator('.row').filter(has_text=name)
                button=row.get_by_text('下载副本',exact=True)
                button.wait_for()
                rec['availableMs']=ms(start)
                with page.expect_download() as save:
                    button.click()
                dl=save.value
                rec['normalizedName']=not any(n in dl.suggested_filename for n in ['合成','租赁','张三','李四'])
                dl.save_as(out/('copy-'+str(i+1)+Path(name).suffix))
                rec.update(claimedMs=ms(start),**meter.snapshot())
                print('saved',rec,flush=True)
            report.update(elapsedMs=ms(start),failedRows=page.locator('#jobs .pill.failed,#jobs .pill.invalid').count(),
                          originalsUnchanged=all(f.read_bytes()==samples[f.name] for f in files))
            shot('complete')
            if restore:
                report['restored']=[]
                for i,name in enumerate(samples,1):
                    page.locator('.row').filter(has_text=name).get_by_text('还原代号',exact=True).click()
                    page.locator('#submit').click()
                    page.locator('#text[readonly]').wait_for(timeout=8000)
                    ok=page.locator('#text').input_value()==samples[name].decode('utf-8').replace('\r\n','\n')
                    report['restored'].append(ok)
                    page.locator('#dismiss').click()
                assert all(report['restored'])
            page.locator('#exit').click()
            if os.name=='nt':
                proc.wait(timeout=40)
            else:
                _,status,usage=os.wait4(proc.pid,0)
                proc.returncode=os.waitstatus_to_exitcode(status)
                report['lifetimeCpuMs']=round(1000*(usage.ru_utime+usage.ru_stime))
            report.update(studioExit=proc.returncode,studioLifetimeMs=ms(t0),**meter.snapshot())
        except BaseException:
            shot('failure')
            raise
        finally:
            meter.stop.set()
            meter.thread.join()
            if proc.poll() is None:proc.terminate();proc.wait(timeout=15)
            browser.close()
            report.update(externalHTTP=len(external),pageErrors=len(errors))


if __name__=='__main__':
    arg=argparse.ArgumentParser()
    arg.add_argument('kit',type=Path)
    arg.add_argument('out',type=Path)
    arg.add_argument('--lease',type=Path, default=Path('docs/field-trials/desktop/machine/lease.docx'))
    arg.add_argument('--audit-only',action='store_true')
    a=arg.parse_args()
    info=json.loads((a.kit/'PORTABLE.json').read_text())
    report=dict(revision=info['sourceRevision'],rows=[],passed=False)
    sample=fixtures(a.lease)
    if a.audit_only:
        print(json.dumps(receiver(a.out,sample),indent=2))
        raise SystemExit(0)
    a.out.mkdir(parents=True)
    try:
        run(a.kit,a.out,sample,report)
        report['receiver']=receiver(a.out,sample)
        assert report['receiver']['sameAliases']
        assert not (report['externalHTTP'] or report['pageErrors'] or report['failedRows'] or report['studioExit'])
        assert report['originalsUnchanged']
        for row,read in zip(sorted(report['rows'],key=lambda r:r['number']),report['receiver']['copies']):
            assert row['normalizedName'] and row['readyMs'] is not None
            assert not (read['residuals'] or read['changed']) and read['structure']
            assert read['roleAliases']==([24,24] if row['ext']=='.docx' else [1,1])
        report['workflowPassed']=True
        assert not any(read['changedEmployerVerbs'] for read in report['receiver']['copies']), 'employer verb removed'
        report['passed']=True
    finally:
        (a.out/'result.json').write_text(json.dumps(report,indent=2)+'\n')
