"""Linux, synthetic trial, no document data. Run in packages/browser after building."""
import json
import os
import subprocess
import time
from pathlib import Path
import psutil

output = Path(os.environ["LCA_SCREENSHOTS"])
output.mkdir(parents=True, exist_ok=True)
start = time.perf_counter()
samples = 0
peak_pss = peak_rss = 0
cpu = {}
with subprocess.Popen(["node", "browser.test.mjs"]) as run:
    root = psutil.Process(run.pid)
    while run.poll() is None:
        rss = pss = 0
        for p in [root, *root.children(recursive=True)]:
            try:
                times = p.cpu_times()
                cpu[p.pid] = times.user + times.system
                info = p.memory_full_info()
                rss += info.rss
                pss += info.pss
            except (psutil.AccessDenied, psutil.NoSuchProcess):
                continue
        samples += 1
        peak_pss = max(peak_pss, pss)
        peak_rss = max(peak_rss, rss)
        time.sleep(0.25)
    if run.returncode:
        raise SystemExit(run.returncode)

report = dict(
    cpus=sorted(os.sched_getaffinity(0)), samples=samples,
    peakPssMiB=round(peak_pss/1048576), peakSummedRssMiB=round(peak_rss/1048576),
    sampledCpuSeconds=round(sum(cpu.values()), 2), elapsedSeconds=round(time.perf_counter()-start, 2),
    extractedBytes=sum(f.stat().st_size for f in Path('dist').rglob('*') if f.is_file()),
)
(output/'usage.json').write_text(json.dumps(report,indent=2)+'\n')
print(report)
