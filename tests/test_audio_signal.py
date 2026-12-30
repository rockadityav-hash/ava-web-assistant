import io
import math
import struct
import sys
import unittest
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from audio_signal import signal_levels, is_silent, likely_weak_hallucination


def wav_bytes(amplitude):
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(b"".join(struct.pack("<h", int(amplitude * math.sin(2 * math.pi * 440 * i / 16000)))
                                 for i in range(16000)))
    return output.getvalue()


class AudioSignalTests(unittest.TestCase):
    def test_silence_and_speech_level(self):
        self.assertTrue(is_silent(signal_levels(wav_bytes(0))))
        self.assertFalse(is_silent(signal_levels(wav_bytes(4000))))
        self.assertIsNone(signal_levels(b"not an audio file"))

    def test_only_weak_common_hallucinations_are_suppressed(self):
        self.assertTrue(likely_weak_hallucination("Thank you.", (0.01, 0.002)))
        self.assertFalse(likely_weak_hallucination("Thank you.", (0.2, 0.08)))
        self.assertFalse(likely_weak_hallucination("Hello Ava", (0.01, 0.002)))
