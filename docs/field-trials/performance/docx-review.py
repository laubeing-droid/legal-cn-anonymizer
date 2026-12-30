"""Linux, synthetic 24-section DOCX only. Every child inherits core affinity."""
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from urllib.request import Request, build_opener, ProxyHandler
from xml.etree import ElementTree as ET
from zipfile import ZipFile
import json
import os
import resource
import subprocess
import sys

root = Path(sys.argv[1]).resolve()
data = Path(sys.argv[2]).read_bytes()
digest = sha256(data).hexdigest()
if not __debug__ or len(os.sched_getaffinity(0)) != 1 or digest != 'd436b797d940086347492331b74c0ca70fe8105f2ca65c0afe2766b033d8eb02':
    raise SystemExit('Expected pinned synthetic DOCX under single CPU affinity')
client = build_opener(ProxyHandler({}))

with TemporaryDirectory() as temp:
    source, output = Path(temp, 'contract.docx'), Path(temp, 'copy.docx')
    source.write_bytes(data)
    env = dict(os.environ, LCA_VAULT_ROOT=str(Path(temp, 'vault')), LCA_NO_BROWSER='1')
    command = ['node', 'src/cli/lca.ts', 'review', '--in', str(source), '--out', str(output),
               '--matter', 'performance', '--mode', 'alias']
    start = perf_counter()
    child = subprocess.Popen(command, cwd=root, env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        first = child.stdout.readline().decode().strip()
        if not first.startswith('review panel: http://127.0.0.1:'):
            raise RuntimeError('no review page')
        origin = first.split()[-1]

        def call(endpoint, body=None):
            payload = None if body is None else json.dumps(body).encode()
            request = Request(origin + '/api/' + endpoint, data=payload,
                              headers={'x-lca-review': '1', 'content-type': 'application/json'})
            with client.open(request, timeout=90) as reply:
                return json.load(reply)

        state = call('state')
        ready = perf_counter()
        assert len(state['groups']) == 10 and len(state['spans']) == 240
        spans = json.dumps(state['spans'], sort_keys=True).encode()
        revision = state['eventCount']
        for group in state['groups']:
            change = call('decision', dict(op='confirm_group', surface=group['surface'], role=group['role'],
                                          compact=True, revisionId=revision))
            assert sorted(change['confirmedIndices']) == sorted(group['indices'])
            revision = change['eventCount']
        signed = call('apply', dict(revisionId=revision))
        done = perf_counter()
        assert signed['ner']['available'] and signed['verify']['status'] == 'pass'
        call('shutdown', {})
        assert child.wait(timeout=30) == 0
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    assert source.read_bytes() == data
    with ZipFile(output) as saved:
        assert not saved.testzip()
        parts = {name: sha256(saved.read(name)).hexdigest() for name in sorted(saved.namelist()) if not name.endswith('/')}
        xml = ET.fromstring(saved.read('word/document.xml'))
    ns = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
    paragraphs = xml.findall('.//w:p', ns)
    assert len(paragraphs) == 24
    for i, p in enumerate(paragraphs, 1):
        value = ''.join(t.text or '' for t in p.findall('.//w:t', ns))
        assert value.startswith(f'第{i}节。') and '月租金四千五百元' in value
        assert '13812345678' not in value and '110105199003074210' not in value
    print(json.dumps(dict(readyMs=round(1000*(ready-start)), signedMs=round(1000*(done-start)),
                          cpuMs=round(1000*(usage.ru_utime+usage.ru_stime)), peakMiB=round(usage.ru_maxrss/1024),
                          spans=sha256(spans).hexdigest(), parts=parts, paragraphs=len(paragraphs), input=digest)))
