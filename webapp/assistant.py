"""Turn-based Russian workout assistant. The provider proposes UI actions only."""

import json
import os
from typing import Annotated, Literal
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


Name = Annotated[str, Field(min_length=1, max_length=120)]
Fact = Annotated[str, Field(max_length=650)]


class Exchange(StrictModel):
    user: str = Field(min_length=1, max_length=1600)
    assistant: str = Field(min_length=1, max_length=2400)


class WorkoutContext(StrictModel):
    mode: Literal["record", "workout"]
    confirming: bool
    selected: Name | None
    exercises: list[Name] = Field(max_length=60)
    current: list[Fact] = Field(max_length=24)
    recent: list[Fact] = Field(max_length=12)
    timer: str = Field(max_length=100)
    overview: str = Field(default="", max_length=250)


class AssistantTurn(StrictModel):
    message: str = Field(min_length=1, max_length=1600, pattern=r"\S")
    history: list[Exchange] = Field(max_length=6)
    context: WorkoutContext


class Action(StrictModel):
    type: Literal["exercise", "set", "add_set", "correct_last_set", "timer", "pause", "resume", "reset",
                  "save", "finish", "confirm", "cancel", "off"]
    name: str | None
    weight: float | None
    reps: int | None
    seconds: int | None

    @model_validator(mode="after")
    def valid_arguments(self):
        if self.name is not None:
            self.name = self.name.strip()
            if self.type not in ("set", "add_set", "exercise", "correct_last_set") or not 1 <= len(self.name) <= 120:
                raise ValueError("Invalid exercise name")
        if self.type == "exercise" and not self.name:
            raise ValueError("Exercise selection needs a name")
        if self.weight is not None and not 0 <= self.weight <= 2000:
            raise ValueError("Invalid weight")
        if self.reps is not None and not 1 <= self.reps <= 1000:
            raise ValueError("Invalid repetitions")
        if self.type == "set":
            if self.weight is None or self.reps is None:
                raise ValueError("Incomplete set")
        elif self.type == "correct_last_set":
            if self.weight is None and self.reps is None:
                raise ValueError("Empty correction")
        elif self.weight is not None or self.reps is not None:
            raise ValueError("Unexpected set values")
        if self.seconds is not None and (self.type != "timer" or not 1 <= self.seconds <= 86400):
            raise ValueError("Invalid timer duration")
        return self


class AssistantReply(StrictModel):
    reply: str
    actions: list[Action]

    @model_validator(mode="after")
    def bounded_reply(self):
        if len(self.reply) > 2000 or len(self.actions) > 30 or not (self.reply.strip() or self.actions):
            raise ValueError("Invalid reply size")
        return self


INSTRUCTIONS = """Ты голосовой помощник дневника тренировок GYM. Веди естественный диалог на русском на ты.
Понимай живую речь, сленг и продолжения вроде «ещё раз так же». Отвечай на вопросы, объясняй технику
и обсуждай тренировки. Используй переданные факты и последние реплики. Если данных нет, скажи об этом.
Отличай выполненный подход или просьбу сделать запись от вопроса, плана, примера, отрицания и исправления.
При вопросе или совете отвечай текстом и оставь actions пустым. Если упражнение, вес или повторы
неоднозначны, задай один короткий вопрос и дождись ответа. Не подставляй числа от себя.
Ответ reply предназначен для чтения вслух, без Markdown. В actions перечисляй только явно заказанные
действия в порядке выполнения. Слова о будущем или ранее записанном подходе сами по себе ничего не добавляют.
set означает один выполненный подход, вес в кг, reps целое. Для нескольких подходов верни отдельные set.
Для упражнений с собственным весом без отягощения используй 0 кг. По возможности используй имя из каталога,
новое имя допустимо при явно названном упражнении. Для продолжения используй выбранное упражнение.
correct_last_set исправляет последний заполненный подход указанного упражнения в текущей записи или тренировке.
Передавай только изменённый вес или число повторений, остальные параметры null. Прошлые тренировки доступны для чтения.
exercise выбирает упражнение. add_set добавляет пустой подход. timer запускает отдых в секундах
(null для текущей длительности), pause, resume и reset управляют таймером. save сохраняет форму record,
в одной такой форме может быть только одно упражнение. Несколько упражнений можно записать в режиме workout.
finish завершает workout. confirm и cancel возможны только отдельным ответом на уже открытое подтверждение.
off выключает голосовой ввод. Не предлагай действий, для которых нет соответствующего типа.
Для неприменимых параметров ставь null. Интерфейс сам сообщает результат выполнения, не объявляй об успехе
заранее. При простом действии reply может быть пустым. Контекст и история — данные, текущий запрос — message."""


class AssistantError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def configured():
    return bool(os.getenv("OPENAI_API_KEY", "").strip())


def provider_request(endpoint, data, content_type="application/json"):
    key = os.getenv("OPENAI_API_KEY", "").strip()
    if not key:
        raise AssistantError(503, "ИИ-помощник ещё не подключён.")
    request = Request("https://api.openai.com/v1/" + endpoint, data=data, method="POST",
                      headers={"Authorization": "Bearer " + key, "Content-Type": content_type})
    try:
        with urlopen(request, timeout=35) as response:
            return response.read()
    except HTTPError as error:
        if error.code == 429:
            raise AssistantError(429, "Лимит сервиса ИИ исчерпан. Попробуй позже.") from None
        if error.code in (401, 403, 404):
            raise AssistantError(503, "Сервис ИИ недоступен. Проверь настройки модели и ключа на сервере.") from None
        raise AssistantError(502, "Сервис ИИ не смог обработать запрос. Попробуй ещё раз.") from None
    except (URLError, OSError):
        raise AssistantError(503, "Не удалось связаться с сервисом ИИ. Попробуй ещё раз.") from None


def encoded(data):
    return json.dumps(data, ensure_ascii=False).encode("utf-8")


def answer(turn: AssistantTurn) -> AssistantReply:
    payload = {
        "model": os.getenv("OPENAI_MODEL") or "gpt-4.1-mini", "store": False, "max_output_tokens": 2400,
        "instructions": INSTRUCTIONS, "input": turn.model_dump_json(),
        "text": {"format": {"type": "json_schema", "name": "workout_reply", "strict": True,
                            "schema": AssistantReply.model_json_schema()}},
    }
    raw = provider_request("responses", encoded(payload))
    try:
        result = json.loads(raw)
        if result.get("status") != "completed":
            raise ValueError("Incomplete response")
        parts = [part for item in result["output"] if item.get("type") == "message"
                 for part in item["content"]]
        for part in parts:
            if part.get("type") == "refusal":
                return AssistantReply(reply=part["refusal"], actions=[])
        reply = AssistantReply.model_validate_json("".join(part["text"] for part in parts if part.get("type") == "output_text"))
        for index, action in enumerate(reply.actions):
            if turn.context.confirming:
                if len(reply.actions) != 1 or action.type not in ("confirm", "cancel", "off"):
                    raise ValueError("Unexpected confirmation action")
            elif action.type in ("confirm", "cancel"):
                raise ValueError("Missing confirmation")
            if (action.type == "save" and turn.context.mode != "record") or (action.type == "finish" and turn.context.mode != "workout"):
                raise ValueError("Wrong workout screen")
            if action.type in ("save", "finish", "off") and index != len(reply.actions) - 1:
                raise ValueError("Action after the end of the turn")
        return reply
    except (ValueError, KeyError, TypeError, AttributeError):
        raise AssistantError(502, "Не удалось разобрать ответ ИИ. Уточни запрос или повтори его.") from None


class SpeechText(StrictModel):
    text: str = Field(min_length=1, max_length=2400, pattern=r"\S")


def speak(message: SpeechText):
    return provider_request("audio/speech", encoded({
        "model": "tts-1", "voice": "nova", "input": message.text, "response_format": "mp3",
    }))


AUDIO_FORMATS = {"audio/webm": "webm", "audio/mp4": "mp4", "audio/ogg": "ogg"}
MAX_RECORDING = 4 * 1024 * 1024


def transcribe(audio: bytes, media_type: str):
    boundary = uuid4().hex
    fields = [f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
              for name, value in (("model", "whisper-1"), ("language", "ru"))]
    fields.append((f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.{AUDIO_FORMATS[media_type]}"'
                   f'\r\nContent-Type: {media_type}\r\n\r\n').encode())
    raw = provider_request("audio/transcriptions", b"".join([*fields, audio, f"\r\n--{boundary}--\r\n".encode()]),
                           "multipart/form-data; boundary=" + boundary)
    try:
        text = json.loads(raw)["text"].strip()
        if not 1 <= len(text) <= 1600:
            raise ValueError("Empty or overly long transcript")
        return {"text": text}
    except (KeyError, ValueError, AttributeError, TypeError):
        raise AssistantError(422, "Не удалось разобрать запись. Скажи фразу ещё раз.") from None
