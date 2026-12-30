"""Compare the two orders of the desktop/machine synthetic replay only."""

from hashlib import sha256
import json
from pathlib import Path
import sys
from zipfile import ZipFile


def key(data):
    return sha256(data).hexdigest()


def docx(path):
    with ZipFile(path) as package:
        assert not package.testzip()
        assert len(package.namelist()) == len(set(package.namelist()))
        return {name: key(package.read(name)) for name in package.namelist()}


assert len(sys.argv) == 3, "pass the two result-... directories"
parts, records = None, []
for directory in map(Path, sys.argv[1:]):
    result = json.loads((directory / "report.json").read_bytes())
    assert result["passed"] == 8 and result["failures"] == 0
    for run in result["runs"]:
        assert [row["kind"] for row in run["rows"]] == ["txt", "docx", "pdf"]
        entry = {"revision": run["revision"], "files": {}}
        for row in run["rows"]:
            ext = row["kind"]
            p = directory / (run["label"] + "-合成副本." + ext)
            assert row["passed"] and row["sourceIntact"]
            digest = key(p.read_bytes())
            assert digest == row["outputHash"]
            if ext == "docx":
                members = docx(p)
                if parts is None:
                    parts = members
                assert parts == members
            entry["files"][ext] = digest
        records.append(entry)
assert len(records) == 4
versions = [e["revision"] for e in records]
assert versions[0] != versions[1] and versions == versions[::-1]
for k in ("txt", "pdf"):
    assert len({e["files"][k] for e in records}) == 1
print(json.dumps({"records": records, "identicalDocxParts": parts}, indent=2))
