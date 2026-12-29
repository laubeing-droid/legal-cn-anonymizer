"""Score frozen synthetic inputs through the desktop review process. No training or network."""
import argparse, hashlib, json, os, subprocess, time
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import build_opener, ProxyHandler, Request
from urllib.error import HTTPError

client = build_opener(ProxyHandler({}))

def score(case, state):
    text = case['text']
    assert state['text'] == text and len(text.encode('utf-16-le')) == len(text) * 2
    required, chosen, missing, over, protected = set(), set(), [], [], 0
    cursor, draft = 0, ''
    for s in sorted(state['spans'], key=lambda s:s['start']):
        if s['status'] != 'active': continue
        a,b = s['start'], s['end']
        assert cursor <= a and text[a:b] == s['surface']
        draft += text[cursor:a] + s['preview']
        cursor = b
        if s['preview'] != text[a:b]: chosen.update(range(a,b))
    draft += text[cursor:]
    for i,t in enumerate(case['targets']):
        a,b = t['start'],t['end']
        assert text[a:b] == t['surface']
        needed = {p for p in range(a,b) if not text[p].isspace()}
        assert not needed.intersection(required)
        required.update(needed)
        if needed - chosen: missing.append(i)
    for phrase in case.get('preserve', case.get('keep',[])):
        pos = text.index(phrase)
        while pos >= 0:
            span = set(range(pos,pos+len(phrase)))
            assert not span.intersection(required)
            protected += bool(span.intersection(chosen))
            pos = text.find(phrase, pos + len(phrase))
    over = sorted(p for p in chosen - required if not text[p].isspace())
    return dict(expected=len(case['targets']), missed=missing, over=over, changed=protected), draft

def run(case, args, i):
    with TemporaryDirectory() as d:
        src,out = Path(d)/'in.txt',Path(d)/'out.txt'
        src.write_bytes(case['text'].encode())
        start = time.monotonic()
        child = subprocess.Popen([args.node, str(args.cli.resolve()), 'review','--in',str(src),'--out',str(out),
            '--mode','alias','--matter','frozen','--no-transcript'], stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
            env=dict(os.environ,LCA_NO_BROWSER='1',LCA_VAULT_ROOT=str(Path(d)/'v')))
        try:
            first = child.stdout.readline().decode().strip()
            assert first.startswith('review panel: http://127.0.0.1:')
            def api(route, data=None):
                body = None if data is None else json.dumps(data).encode()
                req = Request(first.split()[-1]+'/api/'+route, data=body,
                    headers={'x-lca-review':'1','content-type':'application/json'})
                with client.open(req, timeout=90) as reply: return json.load(reply)
            state = api('state')
            result,draft = score(case,state)
            result['readyMs'] = round(1000*(time.monotonic()-start))
            # Synthetic diagnostic only. Accept all proposals exactly as offered.
            rev = state['eventCount']
            for g in state['groups']:
                rev = api('decision',dict(op='confirm_group',surface=g['surface'],role=g['role'],
                        compact=True,revisionId=rev))['eventCount']
            try:
                r = api('apply',dict(revisionId=rev))
                result['applied'] = r['verify']['status']
                result['ner'] = r['ner']['available']
                result['matchesPreview'] = out.read_bytes().decode() == draft
                assert src.read_bytes() == case['text'].encode()
                if args.outputs:
                    args.outputs.mkdir(parents=True,exist_ok=True)
                    (args.outputs/f'{i+1}.txt').write_bytes(out.read_bytes())
            except HTTPError as e:
                result['applyError'] = e.code
            api('shutdown',{})
            child.wait(timeout=15)
            return result
        finally:
            if child.poll() is None: child.kill(); child.wait()

if __name__ == '__main__':
    p=argparse.ArgumentParser()
    p.add_argument('frozen',type=Path)
    p.add_argument('--node',default='node')
    p.add_argument('--cli',type=Path,default=Path('packages/engine/dist/cli/lca.js'))
    p.add_argument('--outputs',type=Path)
    args=p.parse_args()
    data=args.frozen.read_bytes()
    print(json.dumps(dict(sha256=hashlib.sha256(data).hexdigest())),flush=True)
    for i,c in enumerate(json.loads(data)):
        print(json.dumps(run(c,args,i)),flush=True)
