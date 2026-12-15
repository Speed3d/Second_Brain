# ============================================================================
# الملف: src/features/voice/listen-worker.py
# القسم: Features -> Voice (مستمع «سندوسة» الدائم، 6.0.0)
# Hint بالعربي: يشغّله listen-engine.ts حين يشغّل القائد الاستماع، ويُقتل حين يوقفه أو تُقفل الخزنة: لا ميكروفون
#               مفتوح بلا هذه العملية. ينتظر الاسم بمطابقة الصوت (بلا كتابة أي كلام)، ثم يرد بجملة النداء،
#               ثم يسمع طلباً واحداً ويحوّله إلى نص، ثم يعود إلى الانتظار.
#               - الصوت في الذاكرة فقط: لا يُكتب أي ملف.
#               - البروتوكول: سطر JSON لكل حدث على stdout: {"state": ...} أو {"text": ...} أو {"error": ...}.
#                 وعلى stdin: {"greeting": "مسار WAV"}. وإغلاق stdin (توقف الخادم) ينهي العملية.
# ============================================================================
import argparse
import collections
import json
import os
import queue
import sys
import threading
import time
import wave
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from listen_core import (  # noqa: E402
    COMMAND_SILENCE, LEAD, MODELS, NAME_SCORE, NANO, RATE, SILENCE, SPOT_BLOCKS, SPOT_EVERY, WAKE_NAME, WAKE_WORDS, WINDOW,
    Nano, command_after_name, new_vad)


def blocks(seconds):
    return round(seconds * RATE / WINDOW)


SAME_BREATH = blocks(0.7)  # كلام أطول من هذا بعد الاسم = الأمر في الجملة نفسها، لا نداء وحده
NAME_QUIET = blocks(1.2 - SILENCE)  # بعد الاسم أطول: «سندوسة… ما مهام اليوم؟» فيها سكتة طبيعية
QUIET = blocks(COMMAND_SILENCE - SILENCE)  # الكاشف ينتظر SILENCE وحده، ونزيد عليه الباقي
WAIT_COMMAND = blocks(8.0)  # بعد الرد: كم تنتظر أن يبدأ الطلب
MAX_COMMAND = blocks(12.0)  # أطول طلب؛ والتلفاز الذي لا يسكت لا يبقيها تسمع بلا نهاية


class Conversation:
    """Hint بالعربي: المنطق وحده، بلا ميكروفون: يستلم مقاطع الصوت ويقرر. waiting ← named ← (greet) ← command ← waiting."""

    def __init__(self, np, vad, spot, transcribe, greet, send):
        self.np, self.new_vad, self.spot, self.transcribe, self.greet, self.send = np, vad, spot, transcribe, greet, send
        self.wait_for_name()

    def restart(self, phase):
        self.phase = phase
        self.vad = self.new_vad()
        self.recent = collections.deque(maxlen=SPOT_BLOCKS)
        self.clip = []
        self.count = self.spotted = self.quiet = 0
        self.spoke = False

    def wait_for_name(self):
        self.restart("waiting")
        self.send({"state": "listening"})

    def feed(self, block):
        self.vad.accept_waveform(block)
        while not self.vad.empty():
            self.vad.pop()  # الجمل نتابعها بأنفسنا؛ إفراغها يمنع تراكم الصوت في الذاكرة
        speaking = self.vad.is_speech_detected()
        self.count += 1
        self.quiet = 0 if speaking else self.quiet + 1
        if self.phase == "waiting":
            self.recent.append(block)
            if speaking and self.count - self.spotted >= SPOT_EVERY:
                self.spotted = self.count
                if self.spot(self.np.concatenate(list(self.recent))) >= NAME_SCORE:
                    self.phase = "named"
                    self.clip = list(self.recent)
                    self.count = 0
        elif self.phase == "named":
            self.clip.append(block)
            if self.quiet >= NAME_QUIET or self.count >= MAX_COMMAND:
                spoken = self.count - self.quiet - blocks(SILENCE)
                command = self.understand(after_name=True) if spoken >= SAME_BREATH else ""
                if not command:
                    self.answer()
        elif self.phase == "command":
            self.clip.append(block)
            if not self.spoke:
                del self.clip[:-LEAD]
                if speaking:
                    self.spoke = True
                    self.count = 0
                elif self.count >= WAIT_COMMAND:
                    self.send({"state": "unheard"})
                    self.wait_for_name()
            elif self.quiet >= QUIET or self.count >= MAX_COMMAND:
                if not self.understand(after_name=False):
                    self.send({"state": "unheard"})
                    self.wait_for_name()

    def answer(self):
        self.send({"state": "greeting"})
        self.greet()
        self.restart("command")
        self.send({"state": "command"})

    def understand(self, after_name):
        self.send({"state": "thinking"})
        text = self.transcribe(self.np.concatenate(self.clip))
        text = command_after_name(text) if after_name else text.strip()
        if text:
            self.send({"text": text})
            self.wait_for_name()
        return text


class Microphone:
    """Hint بالعربي: الميكروفون الحقيقي وجملة النداء. أثناء الرد يُهمل الصوت، فلا تسمع نفسها."""

    def __init__(self, np):
        self.np = np
        self.audio = queue.Queue()
        self.muted = False
        self.greeting = None

    def receive(self, data, *_):
        if not self.muted:
            self.audio.put(data[:, 0].copy())

    def load_greeting(self, path):
        with wave.open(path, "rb") as file:
            if file.getsampwidth() != 2:
                raise ValueError("صيغة غير مدعومة")
            samples = self.np.frombuffer(file.readframes(file.getnframes()), dtype="<i2").reshape(-1, file.getnchannels())
            self.greeting = (samples, file.getframerate())

    def greet(self):
        if not self.greeting:
            return
        import sounddevice

        self.muted = True
        try:
            sounddevice.play(*self.greeting)
            sounddevice.wait()
        except Exception as exc:  # noqa: BLE001
            print(f"greeting: {exc}", file=sys.stderr)  # بلا سماعة: تكمل بلا رد صوتي
        finally:
            while not self.audio.empty():
                self.audio.get_nowait()
            self.muted = False


def send(message):
    sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def read_commands(microphone):
    for line in sys.stdin:
        try:
            microphone.load_greeting(json.loads(line)["greeting"])
        except Exception as exc:  # noqa: BLE001
            print(f"command: {exc}", file=sys.stderr)
    os._exit(0)  # توقف الخادم: يُغلق الميكروفون فوراً


def self_check():
    """Hint بالعربي: فحص الحوار بلا مكتبات ولا ميكروفون (يشغّله الاختبار الدائم 65). المقطع هنا حرف واحد."""
    from types import SimpleNamespace

    class Vad:
        """كاشف وهمي: كلام ما دام المقطع ليس مسافة، وينتظر SILENCE كالحقيقي"""

        def __init__(self):
            self.left = 0

        def accept_waveform(self, block):
            self.left = blocks(SILENCE) if block != " " else max(0, self.left - 1)

        def is_speech_detected(self):
            return self.left > 0

        def empty(self):
            return True

    def run(script):
        sent, heard = [], []

        def transcribe(clip):
            heard.append(clip)
            return "سندوسة افتحي المهام" if "N" in clip else "افتحي المهام" if "C" in clip else ""

        talk = Conversation(SimpleNamespace(concatenate="".join), Vad, lambda clip: -1.0 if "N" in clip else -50.0,
                            transcribe, lambda: sent.append("🔊"), lambda m: sent.append(m.get("state") or m["text"]))
        for char, seconds in script:
            for _ in range(blocks(seconds)):
                talk.feed(char)
        return sent, heard, talk

    sent, heard, talk = run([(" ", 2), ("x", 30), (" ", 2)])
    assert sent == ["listening"] and heard == [], "كلام البيت: لا نص ولا حدث"
    assert len(talk.recent) == SPOT_BLOCKS and not talk.clip, "ولا يبقى منه إلا آخر 1.3 ثانية"
    sent, heard, _ = run([("N", 0.6), (" ", 2), ("C", 2), (" ", 2)])
    assert sent == ["listening", "greeting", "🔊", "command", "thinking", "افتحي المهام", "listening"], sent
    assert len(heard) == 1 and "N" not in heard[0], "النداء وحده لا يُحوَّل إلى نص"
    sent, _, _ = run([("N", 0.6), ("C", 1.6), (" ", 2)])
    assert sent == ["listening", "thinking", "افتحي المهام", "listening"], sent
    sent, _, _ = run([("N", 0.6), (" ", 0.95), ("C", 1.6), (" ", 2)])
    assert "greeting" not in sent and "افتحي المهام" in sent, "سكتة بعد الاسم ثم الطلب"
    sent, _, _ = run([("x", 3), ("N", 0.6), (" ", 12)])
    assert sent == ["listening", "greeting", "🔊", "command", "unheard", "listening"], sent
    sent, heard, _ = run([("N", 0.6), (" ", 2), ("C", 40)])
    assert sent[4:7] == ["thinking", "افتحي المهام", "listening"] and len(heard[0]) <= MAX_COMMAND + LEAD + 1, "كلام لا ينقطع له حد"
    sent, _, _ = run([("N", 0.6), (" ", 2), ("x", 1), (" ", 2)])
    assert sent[-2:] == ["unheard", "listening"], "صوت بلا كلام مفهوم"
    print("ok")


def main():
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser()
    parser.add_argument("--self-check", action="store_true")
    if parser.parse_args().self_check:
        return self_check()
    try:
        import numpy
        import sounddevice

        started = time.time()
        nano = Nano(MODELS / NANO, 4, {WAKE_NAME: WAKE_WORDS})
        microphone = Microphone(numpy)
        threading.Thread(target=read_commands, args=(microphone,), daemon=True).start()
        with sounddevice.InputStream(samplerate=RATE, channels=1, dtype="float32", blocksize=WINDOW, callback=microphone.receive):
            send({"state": "ready", "loadSeconds": round(time.time() - started, 1)})
            talk = Conversation(numpy, new_vad, lambda clip: nano.spot(clip)[WAKE_NAME], nano.transcribe, microphone.greet, send)
            while True:
                try:
                    talk.feed(microphone.audio.get(timeout=5))
                except queue.Empty:
                    raise RuntimeError("الميكروفون توقف عن إرسال الصوت") from None
    except Exception as exc:  # noqa: BLE001
        send({"error": str(exc)[:300]})
        return 1


if __name__ == "__main__":
    sys.exit(main())
