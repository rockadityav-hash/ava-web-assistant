"""Single-instance safeguards for the public demo. Limits reset on restart."""
import hashlib
import hmac
import json
import os
import secrets
import time
from collections import deque
from http.cookies import SimpleCookie, CookieError


class PublicLimits:
    def __init__(self, app):
        self.app = app
        self.secret = secrets.token_bytes(32)
        self.day = int(time.time() // 86400)
        self.requests = self.characters = self.active = 0
        self.visitors = {}
        self.daily_limit = int(os.getenv('AVA_DAILY_REQUEST_LIMIT', '300'))
        self.char_limit = int(os.getenv('AVA_DAILY_SPEECH_CHAR_LIMIT', '50000'))

    def sign(self, value):
        return hmac.new(self.secret, value.encode(), hashlib.sha256).hexdigest()

    def visitor(self, headers):
        try:
            cookies = SimpleCookie()
            cookies.load(headers.get(b'cookie', b'').decode('latin1'))
            token, signature = cookies['ava_visitor'].value.split('.', 1)
            if len(token) == 32 and hmac.compare_digest(signature, self.sign(token)):
                return token
        except (KeyError, ValueError, CookieError):
            pass
        return None

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http':
            return await self.app(scope, receive, send)
        headers = dict(scope['headers'])
        path, method = scope['path'], scope['method']
        visitor = self.visitor(headers)

        async def reject(code, detail):
            data = json.dumps({'detail': detail}).encode()
            await send({'type': 'http.response.start', 'status': code,
                        'headers': [(b'content-type', b'application/json'), (b'cache-control', b'no-store')]})
            await send({'type': 'http.response.body', 'body': data})

        if method == 'GET' and path == '/' and not visitor:
            token = secrets.token_hex(16)
            cookie = f'ava_visitor={token}.{self.sign(token)}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=86400'

            async def with_cookie(message):
                if message['type'] == 'http.response.start' and message['status'] == 200:
                    message['headers'] = list(message['headers']) + [(b'set-cookie', cookie.encode())]
                await send(message)

            return await self.app(scope, receive, with_cookie)

        if method != 'POST' or path not in ('/api/chat', '/api/transcribe', '/api/speech', '/api/speech/stream', '/api/analyze', '/api/files/bundle', '/api/files/generate'):
            return await self.app(scope, receive, send)
        if not visitor:
            return await reject(403, 'Reload Ava to start a session.')
        limit = (10 * 1024 * 1024 if path in ('/api/transcribe', '/api/analyze') else
                 3 * 1024 * 1024 if path in ('/api/files/bundle', '/api/files/generate') else 64 * 1024)
        try:
            if int(headers.get(b'content-length', b'0')) > limit:
                return await reject(413, 'Request is too large.')
        except ValueError:
            return await reject(400, 'Invalid content length.')
        now = time.time()
        day = int(now // 86400)
        if day != self.day:
            self.day, self.requests, self.characters = day, 0, 0
        if len(self.visitors) > 5000:
            self.visitors = {key: value for key, value in self.visitors.items() if value and value[-1] > now - 60}
        recent = self.visitors.get(visitor, deque())
        while recent and recent[0] <= now - 60:
            recent.popleft()
        if len(recent) >= 24 or self.requests >= self.daily_limit or self.active >= 8:
            return await reject(429, 'Ava has reached its usage limit. Please try again later.')

        # Bound incoming data before FastAPI parses JSON or multipart uploads.
        self.active += 1
        try:
            data = bytearray()
            while True:
                message = await receive()
                if message['type'] == 'http.disconnect':
                    return
                data.extend(message.get('body', b''))
                if len(data) > limit:
                    return await reject(413, 'Request is too large.')
                if not message.get('more_body', False):
                    break
            # Other requests may have completed while this body was arriving.
            if self.requests >= self.daily_limit:
                return await reject(429, 'Ava has reached its daily usage limit.')
            if path in ('/api/speech', '/api/speech/stream'):
                try:
                    payload = json.loads(data)
                    size = len(payload.get('text', ''))
                except (ValueError, TypeError, AttributeError):
                    return await reject(400, 'Invalid speech request.')
                if self.characters + size > self.char_limit:
                    return await reject(429, 'Ava has reached its daily voice limit.')
                self.characters += size
            self.requests += 1
            recent.append(now)
            self.visitors[visitor] = recent
            delivered = False

            async def replay():
                nonlocal delivered
                if not delivered:
                    delivered = True
                    return {'type': 'http.request', 'body': bytes(data), 'more_body': False}
                return await receive()

            await self.app(scope, replay, send)
        finally:
            self.active -= 1
