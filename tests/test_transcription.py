import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import parse_transcription


class TranscriptionTests(unittest.TestCase):
    def test_silence_hallucination_is_flagged(self):
        result = parse_transcription({"text": "Thank you.", "segments": [
            {"no_speech_prob": 0.95, "avg_logprob": -1.5}]})
        self.assertTrue(result["uncertain"])
        self.assertEqual(result["text"], "")

    def test_real_short_speech_is_preserved(self):
        result = parse_transcription({"text": "Thank you.", "segments": [
            {"no_speech_prob": 0.02, "avg_logprob": -0.1}]})
        self.assertFalse(result["uncertain"])
        self.assertEqual(result["text"], "Thank you.")

    def test_missing_metadata_keeps_text_for_review(self):
        self.assertEqual(parse_transcription({"text": " Hello "})["text"], "Hello")
