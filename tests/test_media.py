import io
import sys
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import httpx
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app as ava
from media_tools import analyze_files, extract_document, make_bundle
from starlette.datastructures import UploadFile


class MediaTests(unittest.IsolatedAsyncioTestCase):
    async def test_image_uses_vision_and_reports_errors(self):
        calls = []
        def handler(request):
            import json
            body = json.loads(request.content)
            calls.append(body)
            return httpx.Response(200, json={"choices": [{"message": {"content": "A blue circle."}}]})
        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        with patch("media_tools.httpx.AsyncClient", return_value=client):
            result = await analyze_files([UploadFile(io.BytesIO(b"image"), filename="photo.jpg")],
                                         "What is this?", "test-key", "test-stt")
        self.assertEqual(result[0]["text"], "A blue circle.")
        self.assertTrue(calls[0]["messages"][0]["content"][1]["image_url"]["url"].startswith("data:image/jpeg;base64,"))

        client = httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(401)))
        with patch("media_tools.httpx.AsyncClient", return_value=client):
            result = await analyze_files([UploadFile(io.BytesIO(b"image"), filename="photo.jpg")],
                                         "What is this?", "test-key", "test-stt")
        self.assertIn("API key", result[0]["error"])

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
