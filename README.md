# Ava assistant

**Live website:** [Open Ava AI Assistant](https://ava-web-assistant.onrender.com/)

A responsive voice and text assistant with an animated blue orb, a conversation sheet, Groq chat and transcription, and Fish Audio speech. The interface is built with HTML, CSS and SVG.

## Hosted on Render

The web service runs `uvicorn app:app --host 0.0.0.0 --port $PORT --no-proxy-headers` after installing `requirements.txt`. Render sets the public hostname automatically. Add the provider keys and voice ID in the service's Environment settings. For an additional custom domain, set `AVA_PUBLIC_HOSTS` to the comma-separated hostnames.

Public mode limits requests and speech characters in memory. The defaults are 300 requests and 50,000 speech characters per UTC day. Limits reset when the process restarts and apply per instance. Set `AVA_DAILY_REQUEST_LIMIT` and `AVA_DAILY_SPEECH_CHAR_LIMIT` to adjust them. Provider-side billing limits are recommended for production.

## Requirements

- Python 3.11 or newer
- A current Chrome, Edge, or Firefox browser with microphone access
- A Groq API key for AI chat and transcription
- A Fish Audio API key and the ID of a voice you can use for spoken replies
- Internet access for the provider APIs

## Set up on Windows

Open PowerShell in this project folder. If you extracted the ZIP, open the extracted `ava-assistant` folder first.

```powershell
python -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env
notepad .env
```

In Notepad, enter your values after the equals signs. Keep the model names initially unless your account requires a different supported model.

```dotenv
GROQ_API_KEY=your_groq_key
GROQ_CHAT_MODEL=openai/gpt-oss-120b
GROQ_STT_MODEL=whisper-large-v3-turbo
FISH_API_KEY=your_fish_key
FISH_VOICE_ID=your_voice_model_id
FISH_TTS_MODEL=s2.1-pro-free
USER_TITLE=Boss
```

1. Get a key from the [Groq console](https://console.groq.com/keys).
2. Get a key from [Fish Audio](https://fish.audio/) and choose an authorized voice in its voice library. Copy the voice ID into `FISH_VOICE_ID`. The synthesis engine belongs in `FISH_TTS_MODEL`.
3. Save `.env` in the project folder, close Notepad, and start Ava with the command below.

Never paste keys into chat or the dashboard. Keep `.env` private and out of version control. It is ignored by Git. If a key has been exposed, revoke it with the provider and create a replacement.

The default `s2.1-pro-free` model was selected for faster speech startup. Model availability and fair-use limits depend on your Fish Audio account. Paid models may require API credit, which is separate from subscription credits.

## Run

```powershell
& .\.venv\Scripts\python.exe run.py
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000) in your browser. Stop the server with Ctrl+C in PowerShell. Restart it after editing `.env` or `personality.txt`. The server binds to 127.0.0.1 only.

For macOS or Linux, use `python3 -m venv .venv`, then `.venv/bin/python -m pip install -r requirements.txt`, `cp .env.example .env`, edit `.env`, and run `.venv/bin/python run.py`.

## First use

Use **＋** beside the input to attach files or a folder. Ava accepts up to 12 files of 8 MB each. Supported types include images, MP4/WebM video, audio, PDF, DOCX, PPTX, XLSX, text and source code. ZIP archives support text and document files within the displayed size limits. Scanned PDFs without a text layer may need to be uploaded as images. Video analysis samples up to three frames and attempts an audio transcript for MP4/WebM.

Ask Ava to create a file or a website. Completed fenced file blocks show download buttons. Multiple files can be downloaded as a ZIP. PDF, DOCX, PPTX and XLSX downloads are generated from text, slide sections or CSV as appropriate. Code requests are displayed without automatic voice narration.

- Open the **•••** menu for conversation history, voice, tools, settings and privacy information.
- Click the bottom input to type a message. Replies open in the conversation sheet.
- Hold the waveform button or hold Space to record. Release to transcribe and send. Allow microphone access when your browser asks. If the permission dialog interrupts the first hold, hold again afterward.
- Press the talk button while Ava is speaking to interrupt. Use **Stop** to cancel output, **Mute** to silence future speech, and **Clear memory** to clear the current conversation.
- Browser autoplay rules may require a click before audio can play. Use **Play voice** if prompted.
- Ask “What time is it?”, “What is the date?”, or “Set a timer for 5 minutes.” Timers and clock answers run locally. Timer alerts require the page to remain open and may be delayed when the browser suspends a background tab.
- The **Tools** panel lists timers and opens a web search in a separate tab. Ava cannot read search results or the current browser page automatically. For “Summarize this page,” paste the text into the provided panel.
- Press **Escape** to stop output and close the panel.

## How it works

The browser sends chat messages and recordings to the local FastAPI server. The server sends chat and recordings to Groq, and sends reply segments to Fish Audio for synthesis. Supported browsers play incoming MP3 chunks while the remaining reply streams in. Other browsers buffer each segment before playback. Startup time depends on provider and network latency. API credentials stay on the server and are never sent to the browser. Chat content and audio are transmitted to the respective providers when you use those features. Provider usage may incur charges.

Conversation history is kept in browser memory for the current page session. Recent messages are trimmed to a conservative character budget before sending to Groq. Timers are also in memory. Refreshing or closing the page clears both.

The assistant can answer questions and use the local clock and timers. It has no computer-control or file-access capability. Model errors and voice failures are surfaced in the interface, and text remains available when speech fails.

## Project files

```text
ava-assistant/
  app.py                 FastAPI routes and provider integration
  run.py                 Loopback-only server launcher
  personality.txt        Editable system prompt
  requirements.txt       Python dependencies
  .env.example           Configuration template
  .gitignore             Excludes secrets and local environments
  static/
    index.html           Home screen and conversation panel
    style.css            Orb animation and responsive layout
    app.js               Interaction, audio and local tools
  tests/
    test_app.py          Backend tests with simulated provider responses
```

## Verify

```powershell
& .\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

If Node.js is installed, run `node tests/test_frontend.cjs` for the optional frontend logic checks.

The tests use simulated provider responses and require no credentials. To verify the full voice pipeline, configure your keys, start Ava, and hold the talk button to ask a question. The actual voice and account permissions can only be verified with your credentials.

## API documentation

- [Groq API reference](https://console.groq.com/docs/api-reference)
- [Groq speech to text](https://console.groq.com/docs/speech-to-text)
- [Groq supported models](https://console.groq.com/docs/models)
- [Groq model deprecations](https://console.groq.com/docs/deprecations)
- [Fish Audio text to speech](https://docs.fish.audio/features/text-to-speech)
