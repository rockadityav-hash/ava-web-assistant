"""Inspect recorded audio before transcription to avoid sending digital silence."""
import io
import math
import sys
from array import array

import av


def signal_levels(data: bytes):
    """Return peak and loudest decoded frame RMS, or None for an undecodable file."""
    try:
        peak = 0
        loudest_rms = 0.0
        count = 0
        resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
        with av.open(io.BytesIO(data)) as container:
            for frame in container.decode(audio=0):
                for converted in resampler.resample(frame):
                    samples = array("h")
                    samples.frombytes(bytes(converted.planes[0])[:converted.samples * 2])
                    if sys.byteorder != "little":
                        samples.byteswap()
                    if samples:
                        peak = max(peak, max(abs(s) for s in samples))
                        loudest_rms = max(loudest_rms, math.sqrt(sum(s * s for s in samples) / len(samples)))
                        count += len(samples)
                if count >= 16000 * 65:
                    break
        return (peak / 32768, loudest_rms / 32768) if count else None
    except (ValueError, OSError, av.error.FFmpegError):
        return None


def is_silent(levels):
    return levels is not None and levels[0] < 0.0015 and levels[1] < 0.00015


def likely_weak_hallucination(text, levels):
    phrase = (text or "").strip().lower().strip(" .,!?")
    return (levels is not None and levels[0] < 0.03 and levels[1] < 0.004
            and phrase in {"thank you", "thanks", "you"})
