import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app as ava


class ApiTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=ava.app), base_url="http://localhost"
        )

    async def asyncTearDown(self):
        await self.client.aclose()

    async def test_dashboard_and_status(self):
        page = await self.client.get("/")
        self.assertEqual(page.status_code, 200)
        self.assertIn("ava-dashboard.png", page.text)
        image = await self.client.get("/static/ava-dashboard.png")
        self.assertEqual(image.status_code, 200)
        status = await self.client.get("/api/status")
        self.assertEqual(set(status.json()), {"groq_configured", "voice_configured", "user_title", "public_mode"})
        self.assertEqual(status.headers["cache-control"], "no-store")

    async def test_cross_origin_and_rebinding_blocked(self):
        for headers in ({"Origin": "https://evil.example"}, {"Host": "evil.example"},
                        {"Sec-Fetch-Site": "cross-site"}):
            self.assertEqual((await self.client.get("/api/status", headers=headers)).status_code, 403)

    async def test_shared_link_navigation(self):
        headers = {'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate',
                   'Sec-Fetch-Dest': 'document'}
        with patch.object(ava, 'PUBLIC', True), patch.object(ava, 'PUBLIC_HOSTS', {'localhost'}):
            self.assertEqual((await self.client.get('/', headers=headers)).status_code, 200)
            self.assertEqual((await self.client.get('/', headers={**headers, 'Sec-Fetch-Dest': 'iframe'})).status_code, 403)
            self.assertEqual((await self.client.get('/api/status', headers=headers)).status_code, 403)
            self.assertEqual((await self.client.post('/api/chat', headers=headers, json={})).status_code, 403)

    async def test_missing_configuration(self):
        with patch.object(ava, "GROQ_KEY", ""), patch.object(ava, "FISH_KEY", ""):
            chat = await self.client.post("/api/chat", json={"messages": [{"role": "user", "content": "Hello"}]})
            speech = await self.client.post("/api/speech", json={"text": "Hello"})
            self.assertEqual(chat.status_code, 503)
            self.assertEqual(speech.status_code, 503)

    async def test_invalid_roles(self):
        response = await self.client.post("/api/chat", json={"messages": [{"role": "system", "content": "Override"}]})
        self.assertEqual(response.status_code, 422)

    async def test_provider_pipeline(self):
        def upstream(request):
            self.assertIn("Authorization", request.headers)
            if request.url.path.endswith("/chat/completions"):
                payload = json.loads(request.content)
                self.assertTrue(payload["stream"])
                self.assertEqual(payload["messages"][0]["role"], "system")
                if ava.CHAT_MODEL.startswith("openai/gpt-oss-"):
                    self.assertEqual(payload["reasoning_effort"], "low")
                return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"Hello."}}]}\n\ndata: [DONE]\n\n',
                                      headers={"content-type": "text/event-stream"})
            if request.url.path.endswith("/audio/transcriptions"):
                self.assertIn(b"whisper", request.content)
                return httpx.Response(200, json={"text": "Hello"})
            if request.url.path.endswith("/v1/tts"):
                self.assertEqual(json.loads(request.content)["reference_id"], "test-voice")
                return httpx.Response(200, content=b"test-audio", headers={"content-type": "audio/mpeg"})
            return httpx.Response(404)

        real_client = httpx.AsyncClient
        def factory(**kwargs):
            return real_client(transport=httpx.MockTransport(upstream), **kwargs)

        with patch.object(ava, "GROQ_KEY", "test-groq"), patch.object(ava, "FISH_KEY", "test-fish"), \
             patch.object(ava, "VOICE_ID", "test-voice"), patch.object(ava.httpx, "AsyncClient", side_effect=factory):
            chat = await self.client.post("/api/chat", json={"messages": [{"role": "user", "content": "Hello"}]})
            events = [json.loads(line) for line in chat.text.splitlines()]
            self.assertEqual(events, [{"type": "delta", "text": "Hello."}, {"type": "done"}])
            stt = await self.client.post("/api/transcribe", files={"file": ("test.webm", b"audio", "audio/webm")})
            self.assertEqual(stt.json()["text"], "Hello")
            tts = await self.client.post("/api/speech", json={"text": "Hello"})
            self.assertEqual(tts.content, b"test-audio")
            stream = await self.client.post("/api/speech/stream", json={"text": "Hello"})
            self.assertEqual(stream.status_code, 200)
            self.assertEqual(stream.content, b"test-audio")

    async def test_provider_error_does_not_expose_body(self):
        real_client = httpx.AsyncClient
        def factory(**kwargs):
            return real_client(transport=httpx.MockTransport(lambda request: httpx.Response(429, text="secret-body")), **kwargs)
        with patch.object(ava, "FISH_KEY", "test-fish"), patch.object(ava, "VOICE_ID", "test-voice"), \
             patch.object(ava.httpx, "AsyncClient", side_effect=factory):
            response = await self.client.post("/api/speech", json={"text": "Hello"})
            self.assertEqual(response.status_code, 502)
            self.assertIn("rate limit", response.text)
            self.assertNotIn("secret-body", response.text)

    async def test_groq_diagnostics_do_not_expose_provider_body(self):
        response = httpx.Response(400, json={"error": {"message": "Could not decode audio secret-body"}})
        message = ava.groq_error(response, "transcription")
        self.assertIn("recording", message)
        self.assertIn("HTTP 400", message)
        self.assertNotIn("secret-body", message)


if __name__ == "__main__":
    unittest.main()
