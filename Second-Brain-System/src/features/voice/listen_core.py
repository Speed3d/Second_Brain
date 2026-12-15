# ============================================================================
# الملف: src/features/voice/listen_core.py
# القسم: Features -> Voice (محرك السماع المشترك)
# Hint بالعربي: ما يحتاجه كل من يسمع على هذا الجهاز: كشف الكلام، والبحث عن الاسم بمطابقة الصوت، وتحويل
#               الأمر إلى نص. يستعمله listen-worker.py (المستمع) و tools/listen-lab.py (القياس).
#               كله محلي، والمكتبات الثقيلة تُستورد عند التشغيل فقط. الاختيارات وأرقامها في docs/22.
#               (الاسم بشرطة سفلية لأن Python لا يستورد ملفاً في اسمه شرطة عادية.)
# ============================================================================
import math
import re
from pathlib import Path

MODELS = Path(__file__).resolve().parents[3] / "vendor" / "listen-models"
NANO = "sherpa-onnx-cohere-transcribe-2.0-nano-int8"
RATE = 16000
WINDOW = 512
SILENCE = 0.5  # ثوانٍ من الصمت تعني أن الجملة انتهت
COMMAND_SILENCE = 0.9  # وفي الأوامر أطول، حتى لا تقطع السكتة القصيرة الأمر إلى جزأين
LEAD = 10  # عدد المقاطع (نحو 0.3 ثانية) التي تُضاف قبل الكلام: الكاشف يتأخر فيقصّ أول حرف
# أقل درجة لمطابقة الصوت بالاسم (لوغاريتم الاحتمال). من قياس 2026-12-15: نداءات القائد الخمسون بـ«سندوسة» فوق -3
NAME_SCORE = -4.0
CLOSE_SCORE = -9.0  # وما بينهما يُعدّ «قريباً» في جو البيت، لنعرف هل العتبة في مكانها
SPOT_BLOCKS = 41  # يُبحث عن الاسم في آخر 1.3 ثانية
SPOT_EVERY = 10  # كل 0.32 ثانية ما دام هناك كلام

# كلمة النداء وكتاباتها التي تقابل نطقها (قرار القائد 2026-12-15). آخرها يخفت في النطق، فيسمعه النموذج «سندوس»
WAKE_NAME = "سندوسة"
WAKE_WORDS = ("سندوسة", "سندوس", "صندوسة", "يا سندوسة")
# كلمات عادية تشبه الأسماء: لا يُقبل الاسم إن كانت إحداها أقرب إلى الصوت
RIVALS = ("سنبوسة", "سنبوس")


def normalize(text):
    """Hint بالعربي: يوحّد الكتابة العربية: بلا تشكيل ولا ترقيم، وبألف واحدة."""
    text = re.sub(r"[ؐ-ًؚ-ٰٟـ]", "", text)
    text = re.sub(r"[أإآ]", "ا", text)
    return re.sub(r"[^\w\s]", " ", text).split()


def command_after_name(text):
    """Hint بالعربي: الأمر بعد الاسم في الجملة نفسها: «سندوسة افتحي المهام» تصير «افتحي المهام»."""
    words = text.split()
    for i, word in enumerate(words[:3]):
        plain = "".join(normalize(word))
        if re.match(r"(?:[سص]ا?ند(?!وق))", plain):
            return " ".join(words[i + 1 :])
    return text.strip()


def beat(score, rival):
    """Hint بالعربي: درجة الاسم، أو -99 إن كانت كلمة عادية تشبهه أقرب منه إلى الصوت."""
    return floor_score(score) if score > rival or score < CLOSE_SCORE else -99.0


def floor_score(score):
    """Hint بالعربي: رقم عشري واحد نحو الأسفل: التقريب العادي يجعل -6.03 تساوي العتبة فتُقبل خطأً."""
    return math.floor(score * 10) / 10 if math.isfinite(score) else score


def with_lead(np, recent, count, start, samples):
    """Hint بالعربي: يضيف ما سبق الكلام مباشرة. start موضع أول عيّنة منذ بدء الاستماع، و count عدد المقاطع المستلمة."""
    samples = np.array(samples, dtype="float32")
    end = start - (count - len(recent)) * WINDOW
    if end <= 0:
        return samples
    first = max(0, end // WINDOW - LEAD)
    blocks = [recent[i] for i in range(first, min(end // WINDOW + 1, len(recent)))]
    return np.concatenate([np.concatenate(blocks)[: end - first * WINDOW], samples])


def new_vad(models=MODELS, silence=SILENCE):
    """Hint بالعربي: كاشف كلام جديد (Silero)."""
    import sherpa_onnx

    config = sherpa_onnx.VadModelConfig()
    config.silero_vad.model = str(models / "silero_vad.onnx")
    config.silero_vad.threshold = 0.5
    config.silero_vad.min_silence_duration = silence
    config.silero_vad.min_speech_duration = 0.2
    config.silero_vad.max_speech_duration = 8.0
    config.sample_rate = RATE
    return sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=60)


class Nano:
    """Hint بالعربي: يشغّل Cohere Transcribe 2 Nano مباشرة بـ onnxruntime، لأن sherpa-onnx 2.0.4 لا تدعمه (ISS-084).
    الخطوات والأرقام من scripts/cohere_transcribe/v2/test_onnx.py في مستودع sherpa-onnx (Apache 2.0)."""

    PROMPT = ["\u2581", "<|startofcontext|>", "<|startoftranscript|>", "<|pnc|>", "<|verbatim|>", "<|ar|>"]
    END = 3
    def __init__(self, folder, threads, names):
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
        self.names = {name: [self.pieces("\u2581" + word.replace(" ", "\u2581"), ids) for word in words] for name, words in names.items()}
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
