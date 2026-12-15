# ============================================================================
# الملف: src/tools/listen-lab.py
# القسم: Tools (تجربة قياس أدوات «سندس» قبل بناء المرحلة 6، انظر docs/22 القسم 6)
# Hint بالعربي: صفحة محلية على 127.0.0.1 تقيس بصوت القائد: النداءات الفائتة، وفهم الأوامر، والإنذار الخاطئ
#               في جو البيت، وتمييز الصوت. تعمل بلا إنترنت، ولا تتصل بخادم Second Brain ولا بالخزنة.
#               - تُحفظ مقاطع النداء والأوامر وبصمات الأصوات في data/listen-lab، وزر في الصفحة يحذفها.
#               - تجربة جو البيت لا تحفظ صوتاً ولا نصاً: أعداد وأوقات فقط.
#               التشغيل:  vendor/listen-venv/Scripts/python.exe -I src/tools/listen-lab.py
#               المكتبات الثقيلة تُستورد عند التشغيل فقط، فتُختبر دوال المنطق بلا تنزيل (--self-check).
# ============================================================================
import argparse
import collections
import ctypes
import hmac
import json
import math
import os
import queue
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import wave
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MODELS = ROOT / "vendor" / "listen-models"
NANO = "sherpa-onnx-cohere-transcribe-2.0-nano-int8"
SPEAKER = "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx"
RATE = 16000
WINDOW = 512
SILENCE = 0.5  # ثوانٍ من الصمت تعني أن الجملة انتهت
COMMAND_SILENCE = 0.9  # وفي الأوامر أطول، حتى لا تقطع السكتة القصيرة الأمر إلى جزأين
LEAD = 10  # عدد المقاطع (نحو 0.3 ثانية) التي تُضاف قبل الكلام: الكاشف يتأخر فيقصّ أول حرف
WAKE_SECONDS = 5.0
# أقل درجة لمطابقة الصوت بالاسم (لوغاريتم الاحتمال). من قياس 2026-12-15: نداءات القائد الخمسون بـ«سندوسة» فوق -3
NAME_SCORE = -4.0
CLOSE_SCORE = -9.0  # وما بينهما يُعدّ «قريباً» في جو البيت، لنعرف هل العتبة في مكانها
SPOT_BLOCKS = 41  # يُبحث عن الاسم في آخر 1.3 ثانية
SPOT_EVERY = 10  # كل 0.32 ثانية ما دام هناك كلام
SAME_CALL = 3.0  # ثوانٍ: النداء الواحد يطابق في أكثر من مقطع متتالٍ، فيُعدّ مرة
VOICE_SAMPLES = 8

# الأسماء المجرَّبة، وكتاباتها التي تقابل نطقها
NAMES = {
    "سندوسة": ("سندوسة", "سندوس", "صندوسة", "يا سندوسة"),  # آخرها يخفت في النطق، فيسمعه النموذج «سندوس»
    "سندس": ("سندس", "صندوس", "يا سندس"),
    "سوسو": ("سوسو", "صوصو", "يا سوسو"),
}
# كلمات عادية تشبه الأسماء: لا يُقبل الاسم إن كانت إحداها أقرب إلى الصوت
RIVALS = ("سنبوسة", "سنبوس")

COMMANDS = [
    "افتحي المهام", "ما مهام اليوم؟", "أضيفي مهمة: الاتصال بالمحاسب غداً", "ابدئي المؤقت", "أوقفي المؤقت",
    "كم عملت اليوم؟", "افتحي المشاريع", "افتحي مشروع المتجر", "ما آخر شيء أنجزناه؟", "اقرئي الصندوق",
    "سجلي فكرة: تطبيق للمواعيد", "ذكريني الساعة الخامسة بالاجتماع", "ما الأجهزة المتصلة؟", "شغلي المهمة على الماك",
    "أوقفي المهمة", "افتحي غرفة المشروع", "اكتبي في الغرفة: راجعوا الكود", "ما التنبيهات الجديدة؟", "افتحي التقارير",
    "أعطيني تقرير الأسبوع", "كم دخل هذا الشهر؟", "ما الفواتير المتأخرة؟", "أجّلي المهمة إلى يوم الأحد", "المهمة الأولى انتهت",
    "ما المهمة التالية؟", "ابحثي عن قرار الاستضافة", "افتحي الإعدادات", "غيري إلى الوضع الليلي", "أعيدي ما قلتِ",
    "توقفي", "تكلمي أبطأ", "اخفضي الصوت", "من يعمل الآن؟", "هل انتهى كلود؟", "راجعي آخر تعديل في GitHub",
    "ارجعي إلى الصفحة الرئيسية", "ما مواعيد الغد؟", "أضيفي خمس ساعات إلى المشروع", "لخصي محادثة أمس", "اقفلي الخزنة",
]


def normalize(text):
    """Hint بالعربي: يوحّد الكتابة العربية: بلا تشكيل ولا ترقيم، وبألف واحدة."""
    text = re.sub(r"[ؐ-ًؚ-ٰٟـ]", "", text)
    text = re.sub(r"[أإآ]", "ا", text)
    return re.sub(r"[^\w\s]", " ", text).split()


def beat(score, rival):
    """Hint بالعربي: درجة الاسم، أو -99 إن كانت كلمة عادية تشبهه أقرب منه إلى الصوت."""
    return floor_score(score) if score > rival or score < CLOSE_SCORE else -99.0


def floor_score(score):
    """Hint بالعربي: رقم عشري واحد نحو الأسفل: التقريب العادي يجعل -6.03 تساوي العتبة فتُقبل خطأً."""
    return math.floor(score * 10) / 10 if math.isfinite(score) else score


def allowed_request(host, port, token, given):
    """Hint بالعربي: يُقبل الطلب من عنوان هذا الجهاز وبرمز هذه الجلسة فقط."""
    return host in (f"127.0.0.1:{port}", f"localhost:{port}") and hmac.compare_digest(str(given or "").encode(), token.encode())


def with_lead(np, recent, count, start, samples):
    """Hint بالعربي: يضيف ما سبق الكلام مباشرة. start موضع أول عيّنة منذ بدء الاستماع، و count عدد المقاطع المستلمة."""
    samples = np.array(samples, dtype="float32")
    end = start - (count - len(recent)) * WINDOW
    if end <= 0:
        return samples
    first = max(0, end // WINDOW - LEAD)
    blocks = [recent[i] for i in range(first, min(end // WINDOW + 1, len(recent)))]
    return np.concatenate([np.concatenate(blocks)[: end - first * WINDOW], samples])


class Nano:
    """Hint بالعربي: يشغّل Cohere Transcribe 2 Nano مباشرة بـ onnxruntime، لأن sherpa-onnx 2.0.4 لا تدعمه (ISS-084).
    الخطوات والأرقام من scripts/cohere_transcribe/v2/test_onnx.py في مستودع sherpa-onnx (Apache 2.0)."""

    PROMPT = ["\u2581", "<|startofcontext|>", "<|startoftranscript|>", "<|pnc|>", "<|verbatim|>", "<|ar|>"]
    END = 3
    def __init__(self, folder, threads):
        import kaldi_native_fbank
        import numpy
        import onnxruntime

        self.np = numpy
        self.fbank = kaldi_native_fbank
        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        # الخيوط المنتظرة لا تدور في الفراغ: يهمنا معالج هادئ أثناء الاستماع الدائم
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        self.encoder, self.decoder = (
            onnxruntime.InferenceSession(str(folder / f"cohere-{part}.int8.onnx"), options, providers=["CPUExecutionProvider"])
            for part in ("encoder", "decoder"))
        ids = {}
        for line in (folder / "tokens.txt").read_text(encoding="utf-8").split("\n"):
            if line:
                token, number = line.rsplit(" ", 1)
                ids[token] = int(number)
        self.tokens = {number: token for token, number in ids.items()}
        self.prompt = [ids[token] for token in self.PROMPT]
        self.rivals = [self.pieces("\u2581" + word, ids) for word in RIVALS]
        # كل كتابة برموز النموذج، الأطول فالأطول
        self.names = {name: [self.pieces("\u2581" + word.replace(" ", "\u2581"), ids) for word in words] for name, words in NAMES.items()}
        self.cache_shape = [d if isinstance(d, int) else 1 for d in self.decoder.get_inputs()[1].shape]

    @staticmethod
    def pieces(word, ids):
        found = []
        while word:
            size = next(n for n in range(len(word), 0, -1) if word[:n] in ids)
            found.append(ids[word[:size]])
            word = word[size:]
        return tuple(found)

    def features(self, samples):
        np = self.np
        options = self.fbank.FbankOptions()
        frame, mel = options.frame_opts, options.mel_opts
        frame.samp_freq = RATE
        frame.dither = 0.0
        frame.snip_edges = False
        frame.remove_dc_offset = False
        frame.preemph_coeff = 0.97
        frame.window_type = "hann"
        mel.num_bins = 128
        mel.low_freq = 0.0
        mel.high_freq = -400.0
        mel.is_librosa = True
        options.use_log_floor = False
        options.eps = float(np.finfo(np.float32).eps) / 2
        fbank = self.fbank.OnlineFbank(options)
        fbank.accept_waveform(RATE, samples.tolist())
        fbank.input_finished()
        rows = np.stack([fbank.get_frame(i) for i in range(fbank.num_frames_ready)]).astype("float32")
        rows = (rows - rows.mean(axis=0)) / (rows.std(axis=0) + 1e-5)
        return rows.T[np.newaxis].astype("float32")

    def text(self, numbers):
        joined = "".join(t for t in (self.tokens[n] for n in numbers) if not (t.startswith("<|") and t.endswith("|>")))
        raw = b"".join(bytes([int(p[3:5], 16)]) if re.fullmatch(r"<0x[0-9A-Fa-f]{2}>", p) else p.encode()
                       for p in re.split(r"(<0x[0-9A-Fa-f]{2}>)", joined))
        return raw.decode("utf-8", errors="replace").replace("\u2581", " ").strip()

    def start(self, samples):
        """Hint بالعربي: يجهّز الصوت للمفكّك. يرجع حالة البداية، ودالة تضيف رموزاً إليها، وعدد الرموز الممكن."""
        np = self.np
        mel = self.features(samples)
        cross_k, cross_v = self.encoder.run(None, {self.encoder.get_inputs()[0].name: mel})

        def decode(step, offset, keys, values):
            logits, keys, values = self.decoder.run(None, {
                "tokens": np.array([step], dtype="int64"), "in_n_layer_self_k_cache": keys, "in_n_layer_self_v_cache": values,
                "n_layer_cross_k": cross_k, "n_layer_cross_v": cross_v, "offset": np.array(offset, dtype="int64")})
            return logits[0, -1], keys, values

        empty = np.zeros(self.cache_shape, dtype="float32")
        budget = min(max(32, int(mel.shape[2] / 100 * 12)), self.cache_shape[3] - len(self.prompt))
        return decode(self.prompt, 0, empty, empty), decode, budget

    def transcribe(self, samples):
        (logits, keys, values), decode, budget = self.start(samples)
        out = []
        while len(out) < budget:
            best = int(logits.argmax())
            if best == self.END:
                break
            out.append(best)
            logits, keys, values = decode([best], len(self.prompt) + len(out) - 1, keys, values)
        return self.text(out)

    def spot(self, samples):
        """Hint بالعربي: درجة مطابقة الصوت لكل اسم (0 = تطابق تام، والأقل أبعد). لا يُكتب أي نص.
        النموذج وهو يكتب يميل إلى الكلمات الشائعة («صندوق» بدل «سندس»)، فنسأله عن احتمال الاسم نفسه."""
        np = self.np
        first, decode, _ = self.start(samples)
        states = {(): (first, 0.0)}  # البدايات المشتركة بين الأسماء تُحسب مرة واحدة

        def reach(sound):
            if sound not in states:
                (logits, keys, values), total = reach(sound[:-1])
                if total >= CLOSE_SCORE:
                    peak = float(logits.max())
                    total += float(logits[sound[-1]]) - peak - float(np.log(np.exp(logits.astype("float64") - peak).sum()))
                state = (logits, keys, values)
                if total >= CLOSE_SCORE and any(len(s) > len(sound) and s[: len(sound)] == sound for group in (*self.names.values(), self.rivals) for s in group):
                    state = decode([sound[-1]], len(self.prompt) + len(sound) - 1, keys, values)
                states[sound] = (state, total)
            return states[sound]

        rival = max(reach(sound)[1] for sound in self.rivals)
        return {name: beat(max(reach(sound)[1] for sound in sounds), rival) for name, sounds in self.names.items()}


class Engine:
    """Hint بالعربي: الميكروفون ثم كشف الكلام ثم الفهم، ويسلّم كل جملة للتجربة الجارية."""

    def __init__(self, threads):
        import numpy
        import sherpa_onnx

        self.np = numpy
        self.sherpa = sherpa_onnx
        started = time.time()
        nano = Nano(MODELS / NANO, threads)
        self.transcribe, self.spot = nano.transcribe, nano.spot
        self.speaker = sherpa_onnx.SpeakerEmbeddingExtractor(
            sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(MODELS / SPEAKER), num_threads=1)
        )
        self.load_seconds = round(time.time() - started, 1)

    def check(self):
        """Hint بالعربي: جملة عربية مرفقة بالنموذج يجب أن تُكتب. المكتبة غير المتوافقة ترجع نصاً فارغاً بلا خطأ (ISS-084)."""
        with wave.open(str(next((MODELS / NANO / "test_wavs").glob("ar_*.wav"))), "rb") as file:
            samples = self.np.frombuffer(file.readframes(file.getnframes()), dtype="<i2").astype("float32") / 32768
        if not normalize(self.transcribe(samples)):
            raise SystemExit("نموذج الفهم لا يكتب شيئاً، فلا معنى للقياس (انظر ISS-084 في docs/13). أعد تشغيل install-listen-tools.ts.")

    def new_vad(self, silence=SILENCE):
        config = self.sherpa.VadModelConfig()
        config.silero_vad.model = str(MODELS / "silero_vad.onnx")
        config.silero_vad.threshold = 0.5
        config.silero_vad.min_silence_duration = silence
        config.silero_vad.min_speech_duration = 0.2
        config.silero_vad.max_speech_duration = 8.0
        config.sample_rate = RATE
        return self.sherpa.VoiceActivityDetector(config, buffer_size_in_seconds=60)

    def embed(self, samples):
        stream = self.speaker.create_stream()
        stream.accept_waveform(RATE, samples)
        stream.input_finished()
        vector = self.np.array(self.speaker.compute(stream), dtype="float32")
        return vector / max(float(self.np.linalg.norm(vector)), 1e-9)


class Lab:
    """Hint بالعربي: حالة التجارب ونتائجها. تجربة واحدة تستمع في كل وقت."""

    def __init__(self, engine, data_dir):
        self.engine = engine
        self.dir = data_dir
        self.lock = threading.RLock()
        self.results = {"wake": [], "commands": [], "ambient": []}
        self.voices = {}
        self.mode = "idle"
        self.run = 0
        self.info = {}
        self.error = ""
        self.awake = None
        for name, attr in (("results.json", "results"), ("voices.json", "voices")):
            file = self.dir / name
            if file.exists():
                setattr(self, attr, json.loads(file.read_text(encoding="utf-8")))

    def save(self):
        self.dir.mkdir(parents=True, exist_ok=True)
        for name, value in (("results.json", self.results), ("voices.json", self.voices)):
            temp = self.dir / (name + ".tmp")
            temp.write_text(json.dumps(value, ensure_ascii=False, indent=1), encoding="utf-8")
            temp.replace(self.dir / name)

    def save_wav(self, name, samples):
        folder = self.dir / "recordings"
        folder.mkdir(parents=True, exist_ok=True)
        with wave.open(str(folder / name), "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(RATE)
            out.writeframes((self.engine.np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())

    def keep_awake(self, on):
        """Hint بالعربي: يمنع نوم الجهاز أثناء تجربة جو البيت فقط."""
        if sys.platform == "win32":
            ctypes.windll.kernel32.SetThreadExecutionState(0x80000001 if on else 0x80000000)
        elif sys.platform == "darwin":
            if on:
                self.awake = subprocess.Popen(["caffeinate", "-i", "-w", str(os.getpid())])
            elif self.awake:
                self.awake.terminate()
                self.awake = None

    def start(self, mode, info):
        with self.lock:
            if self.mode != "idle":
                raise ValueError("تجربة أخرى تعمل الآن. أوقفها أولاً.")
            self.run += 1
            self.mode = mode
            self.info = info
            self.error = ""
            threading.Thread(target=self.listen, args=(self.run, mode, info), daemon=True).start()

    def stop(self):
        with self.lock:
            self.mode = "idle"

    def active(self, run):
        return self.run == run and self.mode != "idle"

    def listen(self, run, mode, info):
        import sounddevice

        audio = queue.Queue()
        started = time.time()
        cpu = time.process_time()
        record = None
        try:
            if mode == "ambient":
                self.keep_awake(True)
                record = {"startedAt": time.strftime("%Y-%m-%d %H:%M"), "note": info["note"], "seconds": 0, "speechSeconds": 0,
                          "segments": 0, "alarms": dict.fromkeys(NAMES, 0), "close": dict.fromkeys(NAMES, 0), "alarmTimes": [], "cpuPercent": 0}
                with self.lock:
                    self.results["ambient"].append(record)
            vad = self.engine.new_vad(COMMAND_SILENCE if mode == "command" else SILENCE)
            recent = collections.deque(maxlen=400)  # آخر 13 ثانية في الذاكرة فقط
            count = spotted = 0
            last = {}  # آخر وقت سُمع فيه كل اسم
            best = float("-inf")
            with sounddevice.InputStream(samplerate=RATE, channels=1, dtype="float32", blocksize=WINDOW,
                                         callback=lambda data, *_: audio.put(data[:, 0].copy())):
                saved = started = time.time()
                info["ready"] = True  # الآن فقط تقول الصفحة «قل»: قبلها الميكروفون لم يُفتح
                while self.active(run):
                    try:
                        block = audio.get(timeout=3)
                    except queue.Empty:
                        raise RuntimeError("الميكروفون لا يرسل صوتاً") from None
                    vad.accept_waveform(block)
                    recent.append(block)
                    count += 1
                    now = time.time()
                    if mode == "ambient":
                        record["seconds"] = round(now - started)
                        record["cpuPercent"] = round(100 * (time.process_time() - cpu) / max(now - started, 1) / (os.cpu_count() or 1), 1)
                        if now - saved > 60:
                            saved = now
                            with self.lock:
                                self.save()
                        if now - started >= info["hours"] * 3600:
                            break
                    if mode in ("wake", "ambient") and vad.is_speech_detected() and count - spotted >= SPOT_EVERY:
                        spotted = count
                        began = time.time()
                        scores = self.engine.spot(self.engine.np.concatenate(list(recent)[-SPOT_BLOCKS:]))
                        if mode == "ambient":
                            self.count_alarms(record, scores, last, now)
                        else:
                            best = max(best, scores[info["name"]])
                            if best >= NAME_SCORE:
                                self.finish_wake(info, best, recent, round(time.time() - began, 2))
                                break
                    if mode == "wake" and count * WINDOW / RATE >= WAKE_SECONDS:
                        self.finish_wake(info, best, recent, 0)
                        break
                    done = False
                    while mode != "wake" and not vad.empty() and self.active(run):
                        samples = with_lead(self.engine.np, recent, count, vad.front.start, vad.front.samples)
                        vad.pop()
                        done = self.on_speech(mode, info, samples, record) or done
                    if done:
                        break
        except Exception as exc:  # noqa: BLE001
            self.error = f"توقفت التجربة: {str(exc)[:200]}"
        finally:
            if mode == "ambient":
                self.keep_awake(False)
            with self.lock:
                self.save()
                if self.run == run:
                    self.mode = "idle"

    def on_speech(self, mode, info, samples, record):
        """Hint بالعربي: جملة اكتملت. يرجع True حين تنتهي الخطوة الجارية."""
        began = time.time()
        if mode == "voice":
            if len(samples) < RATE:
                return False  # أقصر من ثانية: لا تكفي لبصمة
            vector = [round(float(x), 5) for x in self.engine.embed(samples)]
            with self.lock:
                bucket = self.voices.setdefault(info["who"], [])
                bucket.append(vector)
                info["got"] = info.get("got", 0) + 1
                return info["got"] >= VOICE_SAMPLES
        if mode == "ambient":
            record["segments"] += 1
            record["speechSeconds"] = round(record["speechSeconds"] + len(samples) / RATE)
            return False
        info["text"] = self.engine.transcribe(samples)
        info["understandSeconds"] = round(time.time() - began, 2)
        info["samples"] = samples
        return True

    def count_alarms(self, record, scores, last, now):
        """Hint بالعربي: في جو البيت: الاسم الذي يطابق مقاطع متتالية يُعدّ مرة واحدة."""
        for name, score in scores.items():
            if score >= NAME_SCORE:
                if now - last.get(name, 0) > SAME_CALL:
                    record["alarms"][name] += 1
                    record["alarmTimes"].append(f"{time.strftime('%H:%M:%S')} {name} {score}")
                last[name] = now
            elif score >= CLOSE_SCORE and now - last.get(name, 0) > SAME_CALL:
                record["close"][name] += 1

    def finish_wake(self, info, score, recent, seconds):
        """Hint بالعربي: يُحفظ كل ما سُمع منذ «قل»، وفي الفائت أيضاً: منه نعرف لماذا فات."""
        samples = self.engine.np.concatenate(list(recent))
        text = self.engine.transcribe(samples)
        with self.lock:
            file = f"wake-{int(time.time() * 1000)}.wav"
            self.save_wav(file, samples)
            self.results["wake"].append({"name": info["name"], "place": info["place"], "heard": score >= NAME_SCORE, "score": max(score, -99.0),
                                         "text": text, "understandSeconds": seconds, "file": file, "method": "spot"})

    def judge(self, index, ok):
        """Hint بالعربي: القائد يحكم: هل فُهم الأمر كما قاله؟"""
        with self.lock:
            if self.mode != "idle" or self.info.get("index") != index or "samples" not in self.info:
                raise ValueError("لا يوجد أمر مسموع لتحكم عليه")
            file = f"command-{index:02d}-{int(time.time() * 1000)}.wav"
            self.save_wav(file, self.info["samples"])
            self.results["commands"] = [r for r in self.results["commands"] if r["index"] != index]
            self.results["commands"].append({"index": index, "asked": COMMANDS[index], "text": self.info["text"], "ok": ok,
                                             "understandSeconds": self.info["understandSeconds"], "file": file})
            self.info = {}
            self.save()

    def undo_wake(self):
        with self.lock:
            if self.mode != "idle":
                raise ValueError("انتظر حتى تنتهي المحاولة")
            if self.results["wake"]:
                last = self.results["wake"].pop()
                if last["file"]:
                    (self.dir / "recordings" / last["file"]).unlink(missing_ok=True)
                self.save()

    def delete_all(self):
        with self.lock:
            if self.mode != "idle":
                raise ValueError("أوقف التجربة الجارية أولاً")
            if self.dir.exists():
                shutil.rmtree(self.dir)
            self.results = {"wake": [], "commands": [], "ambient": []}
            self.voices = {}
            self.info = {}

    def voice_scores(self):
        """Hint بالعربي: تشابه كل صوت مع متوسط صوت القائد (عيّنات القائد تُقارن بمتوسط بقيتها)."""
        np = self.engine.np
        own = [np.array(v) for v in self.voices.get("commander", [])]
        if len(own) < 2:
            return {}
        scores = {}
        for who, vectors in self.voices.items():
            values = []
            for i, vector in enumerate(vectors):
                base = np.mean([v for j, v in enumerate(own) if who != "commander" or j != i], axis=0)
                values.append(float(np.dot(np.array(vector), base) / max(float(np.linalg.norm(base)), 1e-9)))
            scores[who] = {"count": len(values), "min": round(min(values), 3), "max": round(max(values), 3),
                           "mean": round(sum(values) / len(values), 3)}
        return scores

    def state(self):
        with self.lock:
            return {
                "mode": self.mode, "error": self.error, "loadSeconds": self.engine.load_seconds, "silence": SILENCE,
                "info": {k: v for k, v in self.info.items() if k != "samples"},
                "results": self.results, "names": list(NAMES), "voices": self.voice_scores(), "commands": COMMANDS, "voiceSamples": VOICE_SAMPLES,
            }

    def action(self, body):
        """Hint بالعربي: أوامر الصفحة، وكل قيمة منها تُفحص."""
        name = body.get("action")
        if name == "wake":
            place = body.get("place")
            if place not in ("near", "far", "tv"):
                raise ValueError("مكان غير معروف")
            if body.get("name") not in NAMES:
                raise ValueError("اسم غير معروف")
            self.start("wake", {"name": body["name"], "place": place})
        elif name == "command":
            index = body.get("index")
            if not isinstance(index, int) or not 0 <= index < len(COMMANDS):
                raise ValueError("أمر غير معروف")
            self.start("command", {"index": index})
        elif name == "judge":
            self.judge(body.get("index"), body.get("ok") is True)
        elif name == "undo-wake":
            self.undo_wake()
        elif name == "ambient":
            self.start("ambient", {"hours": min(max(float(body.get("hours") or 8), 0.1), 12), "note": str(body.get("note") or "")[:60]})
        elif name == "voice":
            who = body.get("who")
            if who not in ("commander", "wife", "other1", "other2"):
                raise ValueError("صاحب صوت غير معروف")
            if who != "commander" and body.get("consent") is not True:
                raise ValueError("يلزم إذن صاحب الصوت أولاً")
            self.start("voice", {"who": who})
        elif name == "stop":
            self.stop()
        elif name == "delete-all":
            self.delete_all()
        else:
            raise ValueError("طلب غير معروف")


def make_handler(lab, token, page):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def reply(self, status, body, kind="application/json; charset=utf-8"):
            data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy",
                             "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(data)

        def allowed(self):
            port = self.server.server_address[1]
            return allowed_request(self.headers.get("Host", ""), port, token, self.headers.get("X-Lab-Token"))

        def do_GET(self):
            if self.path == "/":
                # الصفحة نفسها بلا بيانات؛ الرمز يصلها في جزء # من الرابط ولا يُرسل مع الطلب
                self.reply(200, page, "text/html; charset=utf-8")
            elif not self.allowed():
                self.reply(403, {"error": "مرفوض"})
            elif self.path == "/state":
                self.reply(200, lab.state())
            else:
                self.reply(404, {"error": "غير موجود"})

        def do_POST(self):
            if not self.allowed():
                return self.reply(403, {"error": "مرفوض"})
            try:
                length = int(self.headers.get("Content-Length") or 0)
                if not 0 < length <= 4096:
                    raise ValueError("طلب غير صالح")
                body = json.loads(self.rfile.read(length))
                if not isinstance(body, dict):
                    raise ValueError("طلب غير صالح")
                lab.action(body)
                self.reply(200, lab.state())
            except (ValueError, TypeError) as exc:
                self.reply(400, {"error": str(exc)[:200]})

    return Handler


def self_check():
    """Hint بالعربي: فحص المنطق بلا مكتبات ولا ميكروفون (يشغّله الاختبار الدائم 64)."""
    assert normalize("سُنْدُس، أَين؟") == ["سندس", "اين"] and normalize(" ؟.") == []
    assert beat(-1.0, -3.0) == -1.0 and beat(-2.0, -0.5) == -99.0
    assert floor_score(NAME_SCORE - 0.03) < NAME_SCORE and floor_score(float("-inf")) == float("-inf")
    assert Nano.pieces("\u2581سندس", {"\u2581س": 1, "ن": 2, "د": 3, "س": 4, "ند": 5}) == (1, 5, 4)
    record = {"alarms": dict.fromkeys(NAMES, 0), "close": dict.fromkeys(NAMES, 0), "alarmTimes": []}
    last = {}
    for now, score in ((10, -2.0), (10.3, -1.0), (10.6, -8.0), (20, -8.0), (30, -20.0), (40, -3.9)):
        Lab.count_alarms(None, record, {"سندوسة": score, "سوسو": -20.0}, last, now)
    assert record["alarms"] == {"سندوسة": 2, "سندس": 0, "سوسو": 0} and record["close"]["سندوسة"] == 1 and len(record["alarmTimes"]) == 2
    assert allowed_request("127.0.0.1:5", 5, "t", "t")
    assert not allowed_request("evil.example:5", 5, "t", "t")
    assert not allowed_request("127.0.0.1:5", 5, "t", "x")
    assert not allowed_request("127.0.0.1:5", 5, "t", None)
    assert len(COMMANDS) == 40 and len(set(COMMANDS)) == 40
    check_server()
    print("ok")


def check_server():
    """Hint بالعربي: الخادم الحقيقي بمحرك وهمي وفي مجلد مؤقت: الرمز، ورفض الطلبات الخاطئة، والحذف."""
    import http.client
    import tempfile
    from types import SimpleNamespace

    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp) / "lab"
        lab = Lab(SimpleNamespace(load_seconds=0, np=None), folder)
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(lab, "secret", b"page"))
        threading.Thread(target=server.serve_forever, daemon=True).start()

        def ask(path, body=None, given="secret"):
            conn = http.client.HTTPConnection("127.0.0.1", server.server_address[1], timeout=5)
            headers = {"X-Lab-Token": given} if given else {}
            conn.request("POST" if body is not None else "GET", path, None if body is None else json.dumps(body), headers)
            res = conn.getresponse()
            data = res.read()
            conn.close()
            return res.status, data

        assert ask("/", given=None) == (200, b"page")
        assert ask("/state", given=None)[0] == 403
        assert ask("/state", given="wrong")[0] == 403
        assert ask("/action", {"action": "ambient"}, given=None)[0] == 403
        assert ask("/state")[0] == 200
        for bad in ({}, {"action": "wake", "place": "x"}, {"action": "wake", "place": "near", "name": "x"}, {"action": "wake", "place": "near"}, {"action": "command", "index": 40}, {"action": "command", "index": "0"},
                    {"action": "voice", "who": "wife"}, {"action": "voice", "who": "../x"}, {"action": "judge", "index": 0}, []):
            assert ask("/action", bad)[0] == 400, bad
        assert lab.mode == "idle", "لا يبدأ الاستماع بطلب مرفوض"
        lab.results["ambient"].append({"segments": 1})
        lab.save()
        assert Lab(lab.engine, folder).results["ambient"], "النتائج تبقى بعد إعادة التشغيل"
        lab.mode = "ambient"
        assert ask("/action", {"action": "delete-all"})[0] == 400, "لا حذف أثناء تجربة"
        assert ask("/action", {"action": "stop"})[0] == 200
        assert ask("/action", {"action": "delete-all"})[0] == 200 and not folder.exists()
        server.shutdown()
        server.server_close()


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser()
    parser.add_argument("--self-check", action="store_true")
    parser.add_argument("--check-models", action="store_true")
    parser.add_argument("--port", type=int, default=4779)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--data-dir", type=Path, default=ROOT / "data" / "listen-lab")
    parser.add_argument("--no-open", action="store_true")
    args = parser.parse_args()
    if args.self_check:
        return self_check()
    print("Loading models...", flush=True)
    engine = Engine(args.threads)
    engine.check()
    if args.check_models:
        return print("ok")
    token = secrets.token_urlsafe(24)
    page = Path(__file__).with_name("listen-lab.html").read_bytes()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), BaseHTTPRequestHandler)
    server.daemon_threads = True
    server.RequestHandlerClass = make_handler(Lab(engine, args.data_dir), token, page)
    url = f"http://127.0.0.1:{server.server_address[1]}/#{token}"
    print(f"Ready: {url}\nCtrl+C to stop", flush=True)
    if not args.no_open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
