import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from public_limits import PublicLimits


async def ok(request):
    return JSONResponse({'ok': True})


class PublicLimitTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        app = Starlette(routes=[Route('/', ok), Route('/api/speech', ok, methods=['POST'])])
        with patch.dict('os.environ', {'AVA_DAILY_REQUEST_LIMIT': '2', 'AVA_DAILY_SPEECH_CHAR_LIMIT': '5'}):
            app.add_middleware(PublicLimits)
            app.middleware_stack = app.build_middleware_stack()
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='https://example.com')

    async def asyncTearDown(self):
        await self.client.aclose()

    async def test_session_and_budgets(self):
        self.assertEqual((await self.client.post('/api/speech', json={'text': 'Hi'})).status_code, 403)
        page = await self.client.get('/')
        self.assertIn('HttpOnly', page.headers['set-cookie'])
        self.assertEqual((await self.client.post('/api/speech', json={'text': 'Hello'})).status_code, 200)
        self.assertEqual((await self.client.post('/api/speech', json={'text': 'x'})).status_code, 429)
        self.assertEqual((await self.client.post('/api/speech', content=b'x' * 65537)).status_code, 413)
