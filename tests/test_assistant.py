import base64
import io
import json
import os
import unittest
import wave
from unittest.mock import patch
from urllib.error import HTTPError

from pydantic import ValidationError

from webapp import assistant


def action(kind, **values):
    return {"type": kind, "name": None, "weight": None, "reps": None, "seconds": None, **values}


def response(reply="", actions=()):
    content = json.dumps({"reply": reply, "actions": list(actions)}, ensure_ascii=False)
    return assistant.encoded({"status": "completed", "output": [
        {"type": "message", "content": [{"type": "output_text", "text": content}]},
    ]})


def gemini_response(*parts):
    return io.BytesIO(assistant.encoded({"candidates": [{"finishReason": "STOP", "content": {"parts": parts}}]}))


def http_error(status, body, headers=None):
    raw = body if isinstance(body, bytes) else assistant.encoded({"error": body})
    return HTTPError("https://provider.invalid", status, "Provider error", headers or {}, io.BytesIO(raw))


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
        stream = gemini_response({"text": "internal", "thought": True}, {"text": json.dumps(result)})
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-gemini", "OPENAI_API_KEY": "test-other",
                                     "GEMINI_MODEL": "models/test-model"}), \
             patch.object(assistant, "urlopen", return_value=stream) as network:
            self.assertEqual(assistant.provider_name(), "Gemini")
            reply = assistant.answer(self.turn)
        request = network.call_args.args[0]
        self.assertEqual(request.full_url, "https://generativelanguage.googleapis.com/v1beta/models/test-model:generateContent")
        headers = {k.lower(): v for k, v in request.header_items()}
        self.assertEqual(headers["x-goog-api-key"], "test-gemini")
        self.assertNotIn("authorization", headers)
        payload = json.loads(request.data)
        self.assertEqual(json.loads(payload["contents"][0]["parts"][0]["text"]), self.turn.model_dump())
        config = payload["generationConfig"]
        self.assertEqual(config["responseMimeType"], "application/json")
        self.assertNotIn("responseJsonSchema", config)
        schema = config["responseSchema"]
        self.assertEqual(set(schema["required"]), {"actions", "reply"})
        item = schema["properties"]["actions"]["items"]
        self.assertEqual(set(item["required"]), set(action("set")))
        self.assertIn("set", item["properties"]["type"]["enum"])
        self.assertEqual(item["properties"]["weight"], {"type": "NUMBER", "nullable": True})
        self.assertNotIn("$ref", json.dumps(schema))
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
            stream = gemini_response({"text": " Во втором получилось только шесть "})
            with patch.object(assistant, "urlopen", return_value=stream) as network:
                self.assertEqual(assistant.transcribe(b"sample", "audio/wav"), {"text": "Во втором получилось только шесть"})
                request = json.loads(network.call_args.args[0].data)
                audio_part, prompt = request["contents"][0]["parts"]
                self.assertEqual(audio_part["inlineData"]["mimeType"], "audio/wav")
                self.assertEqual(base64.b64decode(audio_part["inlineData"]["data"]), b"sample")
                self.assertIn("Расшифруй", prompt["text"])
                self.assertEqual(request["generationConfig"], {})
                with self.assertRaises(assistant.AssistantError):
                    assistant.transcribe(b"sample", "audio/webm")
                network.assert_called_once()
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

    def test_silent_missing_and_oversized_transcripts_do_not_start_a_turn(self):
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test"}):
            for part in ({"text": "  "}, {"text": "[NO_SPEECH]"}, {"text": "…"}, {"text": "я" * 1601},
                         {"text": "internal", "thought": True}, {"text": 12}):
                with self.subTest(part=part), patch.object(assistant, "urlopen", return_value=gemini_response(part)):
                    with self.assertRaises(assistant.AssistantError) as result:
                        assistant.transcribe(b"sample", "audio/ogg")
                    self.assertEqual(result.exception.status, 422)

    def test_provider_errors_identify_stage_and_cause_without_exposing_private_data_or_retrying(self):
        secret, sentence = "private-test-key", "Моя личная фраза"
        error_info = "type.googleapis.com/google.rpc.ErrorInfo"
        operations = {
            "диалог": lambda: assistant.answer(self.turn),
            "распознавание речи": lambda: assistant.transcribe(b"sample", "audio/wav"),
            "озвучка": lambda: assistant.speak(assistant.SpeechText(text=sentence)),
        }
        cases = (
            (400, "распознавание речи", "INVALID_ARGUMENT", "API_KEY_INVALID", "key", 503, "GEMINI_API_KEY"),
            (403, "диалог", "Your API key was reported as leaked.", "", "key", 503, "ключ"),
            (400, "диалог", "User location is not supported for the API use.", "", "region", 503, "регион"),
            (400, "диалог", "Gemini API free tier is not available in your country.", "", "free_tier", 503, "уровень"),
            (403, "диалог", "Permission denied", "SERVICE_DISABLED", "api_disabled", 503, "выключен"),
            (400, "озвучка", "Permission denied", "API_KEY_IP_ADDRESS_BLOCKED", "access", 503, "ограничения"),
            (404, "озвучка", "Model not found", "", "model", 503, "модель"),
            (429, "диалог", "Resource exhausted", "", "quota", 429, "лимит"),
            (503, "диалог", "Unavailable", "", "upstream", 503, "Временный"),
            (400, "распознавание речи", "Invalid argument", "", "transcription_request", 502, "расшифровки"),
            (400, "диалог", "Invalid value at 'contents[0].parts[0].text'", "", "request", 502, "отклонил запрос"),
        )
        with patch.dict(os.environ, {"GEMINI_API_KEY": secret, "OPENAI_API_KEY": "other"}), \
             patch.object(assistant, "provider_request") as other:
            for status, stage, message, code, reason, app_status, hint in cases:
                body = {"message": f"{message} {secret} {sentence}", "details": [
                    {"@type": error_info, "reason": code, "metadata": {"input": "generationConfig.responseSchema"}},
                ]}
                failure = http_error(status, body, {"Retry-After": "60"})
                with self.subTest(message=message, code=code), self.assertLogs(assistant.__name__) as logs, \
                     patch.object(assistant, "urlopen", side_effect=failure) as network:
                    with self.assertRaises(assistant.AssistantError) as caught:
                        operations[stage]()
                    error = caught.exception
                    self.assertEqual((error.reason, error.status), (reason, app_status))
                    self.assertIn(f"Gemini, {stage} (HTTP {status})", str(error))
                    self.assertIn(hint, str(error))
                    self.assertIn("reason=" + reason, logs.output[0])
                    for private in (secret, sentence):
                        self.assertNotIn(private, str(error) + "".join(logs.output))
                    network.assert_called_once()
                    self.assertTrue(failure.fp.closed)
            other.assert_not_called()

    def test_format_rejection_retries_same_dialogue_and_still_validates_every_action(self):
        bad_request = {"@type": "type.googleapis.com/google.rpc.BadRequest",
                       "fieldViolations": [{"field": "generation_config.response_schema.properties[actions]"}]}
        cases = (
            ({"message": "Invalid argument", "details": [bad_request]}, action("set", weight=60, reps=6), True),
            ({"message": "JSON mode is not enabled for this model"}, action("confirm"), False),
            ({"message": """Invalid JSON payload received. Unknown name "responseSchema" at 'generation_config'."""},
             action("set", weight=60, reps=0), False),
        )
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test", "OPENAI_API_KEY": "other"}), \
             patch.object(assistant, "provider_request") as other:
            for failure, proposed, valid in cases:
                result = {"reply": "", "actions": [proposed]}
                fenced = "```json\n" + json.dumps(result) + "\n```"
                with self.subTest(proposed=proposed), self.assertLogs(assistant.__name__), \
                     patch.object(assistant, "urlopen", side_effect=[
                         http_error(400, failure), gemini_response({"text": fenced}),
                     ]) as network:
                    if valid:
                        self.assertEqual(assistant.answer(self.turn).model_dump(), result)
                    else:
                        with self.assertRaisesRegex(assistant.AssistantError, "диалог"):
                            assistant.answer(self.turn)
                    first, second = [call.args[0] for call in network.call_args_list]
                    self.assertEqual(first.full_url, second.full_url)
                    self.assertEqual(first.header_items(), second.header_items())
                    payload = json.loads(first.data)
                    del payload["generationConfig"]["responseSchema"], payload["generationConfig"]["responseMimeType"]
                    self.assertEqual(json.loads(second.data), payload)
            other.assert_not_called()

    def test_busy_gemini_transcribes_the_same_recording_with_flash_lite(self):
        success = gemini_response({"text": "Тогда ещё шесть"})
        busy = http_error(503, {"status": "UNAVAILABLE", "message": "Model overloaded"}, {"Retry-After": "3"})
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test", "GEMINI_MODEL": "models/gemini-flash-latest"}), \
             self.assertLogs(assistant.__name__), \
             patch.object(assistant.time, "sleep") as sleep, \
             patch.object(assistant.time, "monotonic", side_effect=[10, 10, 15, 18]), \
             patch.object(assistant, "urlopen", side_effect=[busy, success]) as network:
            self.assertEqual(assistant.transcribe(b"sample", "audio/wav"), {"text": "Тогда ещё шесть"})
        first, second = network.call_args_list
        self.assertTrue(first.args[0].full_url.endswith("/models/gemini-flash-latest:generateContent"))
        self.assertTrue(second.args[0].full_url.endswith("/models/gemini-flash-lite-latest:generateContent"))
        self.assertEqual(first.args[0].data, second.args[0].data)
        self.assertEqual(first.args[0].header_items(), second.args[0].header_items())
        self.assertEqual([first.kwargs["timeout"], second.kwargs["timeout"]], [35, 27])
        sleep.assert_called_once_with(3)

    def test_busy_flash_lite_dialogue_uses_flash_and_validates_proposed_actions(self):
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test", "GEMINI_MODEL": "models/gemini-flash-lite-latest"}):
            for proposed in (action("set", weight=60, reps=6), action("confirm")):
                result = {"reply": "", "actions": [proposed]}
                with self.subTest(proposed=proposed), self.assertLogs(assistant.__name__), \
                     patch.object(assistant.time, "sleep"), patch.object(assistant, "urlopen", side_effect=[
                         http_error(503, {"status": "UNAVAILABLE"}), gemini_response({"text": json.dumps(result)}),
                     ]) as network:
                    if proposed["type"] == "set":
                        self.assertEqual(assistant.answer(self.turn).model_dump(), result)
                    else:
                        with self.assertRaises(assistant.AssistantError):
                            assistant.answer(self.turn)
                    first, second = [call.args[0] for call in network.call_args_list]
                    self.assertTrue(first.full_url.endswith("/models/gemini-flash-lite-latest:generateContent"))
                    self.assertTrue(second.full_url.endswith("/models/gemini-flash-latest:generateContent"))
                    self.assertEqual(first.data, second.data)

    def test_unavailable_recording_offers_keyboard_when_alternate_model_is_also_unavailable(self):
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test", "OPENAI_API_KEY": "other"}), \
             patch.object(assistant, "provider_request") as openai:
            for fallback_code in (403, 404, 429, 503):
                failures = [http_error(503, {"status": "UNAVAILABLE"}), http_error(fallback_code, {})]
                with self.subTest(fallback_code=fallback_code), self.assertLogs(assistant.__name__), \
                     patch.object(assistant.time, "sleep"), patch.object(assistant, "urlopen", side_effect=failures) as network:
                    with self.assertRaises(assistant.AssistantError) as caught:
                        assistant.transcribe(b"sample", "audio/ogg")
                    self.assertEqual(caught.exception.status, 503)
                    self.assertIn("Gemini, распознавание речи (HTTP 503)", str(caught.exception))
                    self.assertIn("Диктовать с клавиатуры", str(caught.exception))
                    self.assertEqual(network.call_count, 2)
            openai.assert_not_called()

    def test_busy_tts_retries_the_audio_output_model(self):
        pcm = b"\x00\x00" * 24
        sound = {"inlineData": {"mimeType": "audio/L16;rate=24000", "data": base64.b64encode(pcm).decode()}}
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test", "GEMINI_TTS_MODEL": "models/test-tts"}), \
             self.assertLogs(assistant.__name__), patch.object(assistant.time, "sleep"), \
             patch.object(assistant, "urlopen", side_effect=[http_error(503, {}), gemini_response(sound)]) as network:
            audio = assistant.speak(assistant.SpeechText(text="Шесть повторений"))
        with wave.open(io.BytesIO(audio)) as wav:
            self.assertEqual(wav.readframes(wav.getnframes()), pcm)
        first, second = [call.args[0] for call in network.call_args_list]
        self.assertTrue(first.full_url.endswith("/models/test-tts:generateContent"))
        self.assertEqual(first.full_url, second.full_url)

    def test_retries_stop_after_second_error_or_when_the_deadline_is_close(self):
        for clock, expected in (([10, 10, 12, 13], 2), ([10, 10, 44], 1)):
            failures = [http_error(503, b"Service unavailable") for _ in range(expected)]
            with self.subTest(expected=expected), patch.dict(os.environ, {"GEMINI_API_KEY": "test"}), \
                 self.assertLogs(assistant.__name__), patch.object(assistant.time, "sleep") as sleep, \
                 patch.object(assistant.time, "monotonic", side_effect=clock), \
                 patch.object(assistant, "urlopen", side_effect=failures) as network:
                with self.assertRaisesRegex(assistant.AssistantError, "HTTP 503"):
                    assistant.answer(self.turn)
                self.assertEqual(network.call_count, expected)
                self.assertEqual(sleep.call_count, expected - 1)

    def test_non_json_and_malformed_error_bodies_keep_the_stage_and_http_code(self):
        for body in (b"<html>error</html>", b"[]", b'{"error": null}', {"message": [], "details": [None, False]}):
            with self.subTest(body=body), patch.dict(os.environ, {"OPENAI_API_KEY": "test"}), \
                 self.assertLogs(assistant.__name__), patch.object(assistant, "urlopen", side_effect=http_error(400, body)):
                with self.assertRaisesRegex(assistant.AssistantError, "OpenAI, распознавание речи \\(HTTP 400\\)"):
                    assistant.transcribe(b"sample", "audio/mp4")


if __name__ == "__main__":
    unittest.main()
