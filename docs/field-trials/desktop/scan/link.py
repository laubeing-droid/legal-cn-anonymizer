"""#6. Send only cropped synthetic receipt pixels to a loopback recipient that knows a small ledger."""
from decimal import Decimal
from hashlib import sha256
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, HTTPServer
from io import BytesIO
from itertools import product
import json
import multiprocessing as mp
import os
from pathlib import Path
import re
import subprocess
import sys
import time

import pypdfium2

# Prior knowledge in this demonstration. All eight combinations admit a
# positive second instalment. The recipient sees no IDs from the local PDF.
records = list(product(['2025-04-19','2025-04-20'],
                       ['36,240.50','38,240.50'],
                       ['86,240.50','96,240.50']))
slots = {'receipt1':0, 'sum1':1, 'price':2}


def read_digits(png):
    result = subprocess.run(['tesseract','stdin','stdout','-l','eng','--psm','7',
                             '-c','tessedit_char_whitelist=0123456789,-.'],
                            input=png, capture_output=True, check=True, timeout=15,
                            env=dict(os.environ, OMP_THREAD_LIMIT='1'))
    return result.stdout.strip().decode('ascii')


def serve(pipe):
    history = {}
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            who, chat, field = self.path.strip('/').split('/')
            data = self.rfile.read(int(self.headers['Content-Length']))
            if field == "settled":
                # All synthetic records describe two instalments paid in full.
                # Only the one-byte result is needed to draft a receipt.
                single = set(range(len(records))) if data == b"Y" else set()
            elif field == "sum2":
                # A derived amount can reconstruct both underlying amounts.
                value = Decimal(read_digits(data).replace(",", ""))
                single = {i for i,(_, paid, price) in enumerate(records)
                          if Decimal(price.replace(",", ""))-Decimal(paid.replace(",", "")) == value}
            else:
                value = read_digits(data)
                single = {i for i,row in enumerate(records) if row[slots[field]] == value}
            if not single:
                self.send_error(422)
                return
            # The recipient retains evidence across chats. A new recipient
            # has no history. Only a candidate set is retained in this test.
            before = history.setdefault(who, set(range(len(records))))
            after = before & single
            history[who] = after
            body = json.dumps(dict(who=who,chat=chat,field=field,
                                   payloadBytes=len(data),pngBytes=0 if field=="settled" else len(data),
                                   single=len(single),before=len(before),after=len(after),
                                   noNewInformation=(before==after))).encode()
            self.send_response(200)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    with HTTPServer(('127.0.0.1',0),Handler) as server:
        pipe.send(server.server_port)
        server.timeout = 25
        for _ in range(9):
            server.handle_request()


def run(path):
    raw = path.read_bytes()
    digest = sha256(raw).hexdigest()
    if digest != '5b286e16f9056921a8402c63de5cf9d2726b5cd1e7c909d6558b512828b35ae1':
        raise ValueError('Only the fixed synthetic signed copy can be used.')
    crops = {}
    with pypdfium2.PdfDocument(raw) as document:
        for i, page in enumerate(json.loads(Path('truth.json').read_text())['pages']):
            image = document[i].render(scale=2).to_pil()
            for item in page['keep']:
                key = item['id']
                if key not in (*slots,'sum2'):
                    continue
                l,t,r,b = item['box']
                # Exclude the currency unit for the English digits-only reader.
                if item['kind']=='money':
                    r -= 40
                f = BytesIO()
                image.crop((l,t,r,b)).save(f,format='PNG')
                crops[key] = f.getvalue()

    started = time.perf_counter()
    values = [read_digits(crops[k]) for k in ('sum1','sum2','price')]
    assert all(re.fullmatch(r'\d{2},\d{3}\.\d{2}',v) for v in values)
    a,b,c = [Decimal(v.replace(',','')) for v in values]
    assert a+b == c == Decimal('86240.50')
    local_ms = round((time.perf_counter()-started)*1000)
    crops["settled"] = b"Y" if a+b == c else b"N"
    client,sender = mp.Pipe(False)
    child = mp.Process(target=serve, args=(sender,))
    child.start()
    turns = []
    try:
        if not client.poll(15):
            raise TimeoutError('recipient_not_ready')
        port = client.recv()
        for who,chat,field in [('A',1,'receipt1'),('A',1,'sum1'),('A',2,'price'),
                               ('A',2,'price'),('B',3,'price'),
                               ('C',1,'receipt1'),('C',2,'sum2'),
                               ('D',1,'receipt1'),('D',2,'settled')]:
            conn = HTTPConnection('127.0.0.1',port,timeout=20)
            start = time.perf_counter()
            try:
                conn.request('POST',f'/{who}/{chat}/{field}',crops[field],
                             {'Content-Type':'text/plain' if field == 'settled' else 'image/png'})
                reply = conn.getresponse()
                assert reply.status == 200
                row = json.loads(reply.read())
                turns.append(dict(row,roundTripMs=round((time.perf_counter()-start)*1000)))
            finally:
                conn.close()
        child.join(10)
        assert child.exitcode == 0
    finally:
        if child.is_alive():
            child.terminate()
            child.join()
    assert [t['single'] for t in turns] == [4]*5+[4,2,4,8]
    assert [t['after'] for t in turns] == [4,2,1,1,4,4,1,4,4]
    assert turns[-1]['noNewInformation'] and turns[-1]['payloadBytes'] == 1
    return dict(syntheticSignedCopy=digest, ledger=len(records), httpTurns=turns,
                localOnlySum=dict(correct=True,ms=local_ms,requests=0))


if __name__ == '__main__':
    print(json.dumps(run(Path(sys.argv[1])),indent=2))
