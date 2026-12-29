"""Offline recipient check for the synthetic copies. Requires python-docx, openpyxl,
xlrd and pypdf. Optionally pass a local directory of LibreOffice print PDFs."""
from pathlib import Path
from subprocess import check_output
from zipfile import ZipFile
from hashlib import sha256
from io import StringIO
import json
import sys
import docx
import openpyxl
import xlrd
import pypdf
from PIL import Image

copies = Path(__file__).resolve().parent / "copies"
marker = "CaseField_0479"
day = "2025年9月8日"
amount = 17540.34
proof = {}
for ext in ("docx", "xlsx", "doc", "xls", "pdf"):
    path = copies / ("synthetic." + ext)
    data = path.read_bytes()
    assert marker.encode() not in data and marker.encode("utf-16le") not in data
    checks = {"sha256": sha256(data).hexdigest(), "bytes": len(data)}
    if ext in ("docx", "xlsx"):
        with ZipFile(path) as package:
            assert package.testzip() is None and marker.encode() not in package.comment
            for part in package.infolist():
                assert marker not in part.filename and marker.encode() not in part.comment
                assert marker.encode() not in package.read(part)
            checks["parts"] = len(package.infolist())
    if ext == "docx":
        doc = docx.Document(path)
        text = "".join(p.text for p in doc.paragraphs)
        assert day in text and str(amount) in text and len(doc.inline_shapes) == 1
    if ext == "xlsx":
        book = openpyxl.load_workbook(path)
        sheet = book.active
        assert sheet["A2"].value == amount and sheet["B2"].value == day
        assert sheet["A3"].value == "=SUM(A2)" and marker not in sheet["A4"].value
        assert book.worksheets[1].sheet_state == "veryHidden"
        assert len(sheet._images) == 1 and len(sheet.data_validations.dataValidation) == 1
    if ext == "xls":
        sheet = xlrd.open_workbook(path, logfile=StringIO()).sheet_by_index(0)
        assert sheet.cell_value(1, 1) == amount and sheet.cell_value(1, 2) == day
    if ext == "pdf":
        pdf = pypdf.PdfReader(path)
        assert not pdf.attachments and not pdf.metadata and len(pdf.pages) == 2
        assert all(not p.extract_text() and not p.get("/Annots") for p in pdf.pages)
    elif len(sys.argv) > 1:
        printed = Path(sys.argv[1]) / ext / "synthetic.pdf"
        text = "".join(check_output(["pdftotext", str(printed), "-"]).decode().split())
        assert marker not in text and day in text and str(amount) in text
        checks["printFacts"] = True
    proof[ext] = checks
for filename in ("jpeg-copy.png", "png-copy.png", "chat-copy.png"):
    path = copies / filename
    with Image.open(path) as image:
        assert image.format == "PNG" and not image.getexif() and not image.info.get("xmp")
        blocks = 8 if filename == "chat-copy.png" else 1
        for n in range(blocks):
            x, y = 250 + (n % 2) * 86, 125 + 490 * n
            assert image.getpixel((x, y))[:3] == (0, 0, 0)
        proof[filename] = {"sha256": sha256(path.read_bytes()).hexdigest(), "blocks": blocks}
print(json.dumps(proof, indent=2))
