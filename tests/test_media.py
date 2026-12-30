import io
import sys
import unittest
import zipfile
from pathlib import Path

import httpx
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app as ava
from media_tools import extract_document, make_bundle


class MediaTests(unittest.IsolatedAsyncioTestCase):
    async def test_text_upload_and_bundle(self):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=ava.app), base_url="http://localhost") as client:
            response = await client.post("/api/analyze", files={"file": ("notes.txt", b"Hello world")})
            self.assertEqual(response.json()["results"][0]["text"], "Hello world")
            response = await client.post("/api/files/bundle", json={"files": [{"name": "site/index.html", "content": "<h1>Hello</h1>"}]})
            with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
                self.assertEqual(archive.read("site/index.html"), b"<h1>Hello</h1>")

    def test_documents_and_paths(self):
        from docx import Document
        doc = Document()
        doc.add_paragraph("Sample document")
        data = io.BytesIO()
        doc.save(data)
        self.assertIn("Sample document", extract_document("sample.docx", data.getvalue()))
        with self.assertRaises(Exception):
            make_bundle([{"name": "../escape.txt", "content": "bad"}])
