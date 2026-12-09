import base64
import io
import json
import os
import unittest
import wave
from unittest.mock import patch

from pydantic import ValidationError

from webapp import assistant


def action(kind, **values):
    return {"type": kind, "name": None, "weight": None, "reps": None, "seconds": None, **values}


def response(reply="", actions=()):
    content = json.dumps({"reply": reply, "actions": list(actions)}, ensure_ascii=False)
    return assistant.encoded({"status": "completed", "output": [
        {"type": "message", "content": [{"type": "output_text", "text": content}]},
    ]})


class AssistantTests(unittest.TestCase):
    def setUp(self):
        keys = patch.dict(os.environ, {"GEMINI_API_KEY": "", "OPENAI_API_KEY": ""})
        keys.start()
        self.addCleanup(keys.stop)
        self.turn = assistant.AssistantTurn(
            message="Тогда ещё один с тем же весом на шесть.",
            history=[{"user": "Пожал 60 на восемь", "assistant": "Жим лёжа · 60 кг × 8"}],
            context={"mode": "workout", "confirming": False, "selected": "Жим лёжа",
                     "exercises": ["Жим лёжа"], "current": ["60 кг × 8"], "recent": [], "timer": "Остановлен"},
        )

    def test_free_form_followup_reaches_model_with_context_and_strict_response_format(self):
        with patch.object(assistant, "provider_request", return_value=response(actions=[action("set", weight=60, reps=6)])) as call:
            reply = assistant.answer(self.turn)
        endpoint, body = call.call_args.args
        self.assertEqual(endpoint, "responses")
        request = json.loads(body)
        self.assertEqual(json.loads(request["input"]), self.turn.model_dump())
        self.assertFalse(request["store"])
        self.assertTrue(request["text"]["format"]["strict"])
        self.assertEqual(reply.actions[0].reps, 6)

    def test_questions_and_clarifications_do_not_require_actions(self):
        with patch.object(assistant, "provider_request", return_value=response("С каким весом ты делал подход?")):
            reply = assistant.answer(self.turn)
        self.assertEqual(reply.actions, [])
        self.assertIn("весом", reply.reply)

    def test_invalid_batch_is_rejected_as_a_whole(self):
        for bad in (action("set", weight=80, reps=0), action("set", weight=-1, reps=8),
                    action("set", weight=80, reps=3.5), action("timer", seconds=-20),
                    action("correct_last_set"), action("save"), action("confirm"), action("unknown")):
            with self.subTest(bad=bad), patch.object(assistant, "provider_request",
                    return_value=response(actions=[action("exercise", name="Жим лёжа"), bad])):
                with self.assertRaises(assistant.AssistantError):
                    assistant.answer(self.turn)

    def test_confirmation_requires_a_new_turn_in_the_open_dialog(self):
        with patch.object(assistant, "provider_request", return_value=response(actions=[action("finish"), action("confirm")])):
            with self.assertRaises(assistant.AssistantError):
                assistant.answer(self.turn)
        self.turn.context.confirming = True
        with patch.object(assistant, "provider_request", return_value=response(actions=[action("confirm")])):
            self.assertEqual(assistant.answer(self.turn).actions[0].type, "confirm")

    def test_correction_keeps_unspecified_weight(self):
        with patch.object(assistant, "provider_request", return_value=response(actions=[action("correct_last_set", reps=7)])):
            change = assistant.answer(self.turn).actions[0]
        self.assertIsNone(change.weight)
        self.assertEqual(change.reps, 7)

    def test_provider_errors_and_partial_results_do_not_create_actions(self):
        for raw in (b"broken", b'{"status":"incomplete","output":[]}', b'{"status":"completed","output":[]}'):
            with self.subTest(raw=raw), patch.object(assistant, "provider_request", return_value=raw):
                with self.assertRaises(assistant.AssistantError):
                    assistant.answer(self.turn)
        with patch.dict(os.environ, {"OPENAI_API_KEY": " "}), patch.object(assistant, "urlopen") as network:
            with self.assertRaises(assistant.AssistantError):
                assistant.answer(self.turn)
            network.assert_not_called()

    def test_audio_requests_use_actual_media_and_receive_text_or_bytes(self):
        with patch.object(assistant, "provider_request", return_value=assistant.encoded({"text": "  Я закончил  "})) as call:
            text = assistant.transcribe(b"recorded sample", "audio/mp4")
        self.assertEqual(text["text"], "Я закончил")
        endpoint, body, content_type = call.call_args.args
        self.assertEqual(endpoint, "audio/transcriptions")
        self.assertIn(b'filename="voice.mp4"', body)
        self.assertIn(b"recorded sample", body)
        self.assertIn("boundary=", content_type)
        with patch.object(assistant, "provider_request", return_value=b"audio") as call:
            self.assertEqual(assistant.speak(assistant.SpeechText(text="Твой последний подход")), b"audio")
        self.assertEqual(json.loads(call.call_args.args[1])["input"], "Твой последний подход")

    def test_bounded_context_and_history(self):
        payload = self.turn.model_dump()
        payload["history"] *= 7
        with self.assertRaises(ValidationError):
            assistant.AssistantTurn.model_validate(payload)

    def test_gemini_receives_the_followup_and_preserves_context_and_action_validation(self):
        result = {"reply": "", "actions": [action("set", weight=60, reps=6)]}
        content = {"parts": [{"text": "internal", "thought": True}, {"text": json.dumps(result)}]}
        raw = assistant.encoded({"candidates": [{"finishReason": "STOP", "content": content}]})
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-gemini", "OPENAI_API_KEY": "test-other",
                                     "GEMINI_MODEL": "test-model"}), \
             patch.object(assistant, "urlopen", return_value=io.BytesIO(raw)) as network:
            self.assertEqual(assistant.provider_name(), "Gemini")
            reply = assistant.answer(self.turn)
        request = network.call_args.args[0]
        self.assertEqual(request.full_url, "https://generativelanguage.googleapis.com/v1beta/models/test-model:generateContent")
        headers = {k.lower(): v for k, v in request.header_items()}
        self.assertEqual(headers["x-goog-api-key"], "test-gemini")
        self.assertNotIn("authorization", headers)
        payload = json.loads(request.data)
        self.assertEqual(json.loads(payload["contents"][0]["parts"][0]["text"]), self.turn.model_dump())
        self.assertIn("actions", payload["generationConfig"]["responseJsonSchema"]["required"])
        self.assertEqual(reply.model_dump(), result)

    def test_gemini_errors_never_apply_partial_actions_or_fall_back_to_another_key(self):
        content = {"parts": [{"text": json.dumps({"reply": "", "actions": [action("set", reps=6, weight=60)]})}]}
        bad = {"parts": [{"text": json.dumps({"reply": "", "actions": [action("save")]})}]}
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test", "OPENAI_API_KEY": "test"}), \
             patch.object(assistant, "provider_request") as other:
            for candidate in [{"finishReason": "MAX_TOKENS", "content": content}, {"finishReason": "SAFETY"},
                              {"finishReason": "STOP", "content": bad}]:
                with self.subTest(candidate=candidate), patch.object(assistant, "send_request",
                        return_value=assistant.encoded({"candidates": [candidate]})), self.assertRaises(assistant.AssistantError):
                    assistant.answer(self.turn)
            other.assert_not_called()

    def test_gemini_transcribes_the_recording_and_wraps_spoken_pcm_for_playback(self):
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test"}):
            transcript = [{"text": json.dumps({"text": " Во втором получилось только шесть "})}]
            with patch.object(assistant, "gemini_generate", return_value=transcript) as generate:
                self.assertEqual(assistant.transcribe(b"sample", "audio/wav"), {"text": "Во втором получилось только шесть"})
                part = generate.call_args.args[1][0]["inlineData"]
                self.assertEqual(part["mimeType"], "audio/wav")
                self.assertEqual(base64.b64decode(part["data"]), b"sample")
                with self.assertRaises(assistant.AssistantError):
                    assistant.transcribe(b"sample", "audio/webm")
                generate.assert_called_once()
            pcm = bytes([0, 0, 10, 0]) * 40
            data = {"mimeType": "audio/L16;codec=pcm;rate=24000", "data": base64.b64encode(pcm).decode()}
            with patch.object(assistant, "gemini_generate", return_value=[{"inlineData": data}]) as generate:
                audio = assistant.speak(assistant.SpeechText(text="С каким весом?"))
                self.assertEqual(generate.call_args.args[2]["responseModalities"], ["AUDIO"])
            with wave.open(io.BytesIO(audio)) as wav:
                self.assertEqual((wav.getframerate(), wav.getnchannels(), wav.getsampwidth()), (24000, 1, 2))
                self.assertEqual(wav.readframes(wav.getnframes()), pcm)
            with patch.object(assistant, "gemini_generate", return_value=[{"text": ""}]), self.assertRaises(assistant.AssistantError):
                assistant.speak(assistant.SpeechText(text="С каким весом?"))


if __name__ == "__main__":
    unittest.main()
