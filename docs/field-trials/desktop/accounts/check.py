import json,sys
from pathlib import Path
d=Path(sys.argv[1]);op=json.loads((d/'run.json').read_bytes());check=json.loads((d/'readback.json').read_bytes())
assert op['sha256']==check['copy'] and op['unchanged'] and op['same'] and not op['external'] and not op['failed']
print({k:check[k] for k in ['privacyChecked','retentionChecked','exactChanged','fragmentsChanged','aliasWidth','foldOneCodeTwoPieces','spacedSingleCode','supplementalNoteChanged']})
if not (check['privacyChecked'] and check['retentionChecked'] and check['foldOneCodeTwoPieces'] and check['spacedSingleCode']):sys.exit(3)
print(f"::notice title=Accounts {d.name}::{op['decisions']} confirmations, ready {op['readyMs']} ms, signed {op['signedMs']} ms, restarted {op['totalMs']} ms, external {op['external']}, same {op['same']}, targets {check['targetCount']}, residual {len(check['residualAtSource'])}, intact facts {check['exactCount']}, formulas {check['formulas']}, chart {check['chartCount']}")
