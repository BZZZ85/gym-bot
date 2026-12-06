import asyncio
import csv
import hashlib
import hmac
import io
import json
import logging
from collections import defaultdict
from datetime import date, datetime, timedelta
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import UUID

from webapp.data import MOSCOW

MUSCLES = {
    "legs": "Ноги", "chest": "Грудь", "back": "Спина", "shoulders": "Плечи",
    "arms": "Руки", "core": "Пресс", "other": "Без группы",
}
MUSCLE_TERMS = {
    "legs": ("присед", "ногами", "выпад", "румынск", "ягодич", "носки", "становая"),
    "chest": ("лежа", "отжиман"),
    "back": ("подтягив", "блока", "штанги в наклоне"),
    "shoulders": ("сидя", "в стороны", "над головой"),
    "arms": ("бицепс", "трицепс", "разгибание рук", "брусьях"),
    "core": ("скручив", "ног в висе", "планка", "пресс"),
}


def muscle_for(entry):
    assigned = entry.get("group")
    if assigned in MUSCLES:
        return assigned
    name = entry["exercise"].lower().replace("ё", "е")
    for group in ("arms", "core", "legs", "chest", "back", "shoulders"):
        if any(term in name for term in MUSCLE_TERMS[group]):
            return group
    return "other"


def weekly_muscles(records, day, weeks=8):
    last = day - timedelta(days=day.weekday())
    first = last - timedelta(weeks=weeks - 1)
    buckets = [dict.fromkeys(MUSCLES, 0) for _ in range(weeks)]
    for entry in records:
        if entry.get("kind", "work") == "work":
            offset = (date.fromisoformat(entry["day"]) - first).days // 7
            if 0 <= offset < weeks:
                buckets[offset][muscle_for(entry)] += 1
    return {"groups": MUSCLES, "weeks": [
        {"date": (first + timedelta(weeks=i)).isoformat(), "sets": counts}
        for i, counts in enumerate(buckets)
    ]}


def workout_sessions(records, headers):
    grouped = {}
    for entry in records:
        key = entry.get("workout_id") or "day:" + entry["day"]
        header = headers.get(key, {})
        workout = grouped.setdefault(key, {
            "id": key, "date": entry["day"], "stamp": entry["date"],
            "name": header.get("name", "Тренировка"), "template_key": header.get("template_key"),
            "exercises": {},
        })
        exercise = workout["exercises"].setdefault(entry["exercise"], {"weight": None, "reps": 0, "sets": 0, "volume": 0})
        if entry.get("kind", "work") == "work":
            weight = entry["weight"]
            exercise["weight"] = max(exercise["weight"] or 0, weight)
            exercise["sets"] += 1
            exercise["reps"] += entry["reps"]
            exercise["volume"] += weight * entry["reps"]
    for workout in grouped.values():
        workout["exercises"] = [
            {"exercise": name, **metrics, "volume": round(metrics["volume"], 1)}
            for name, metrics in workout["exercises"].items()
        ]
    return sorted(grouped.values(), key=lambda item: (item["stamp"], item["id"]), reverse=True)


def csv_text(records, headers):
    output = io.StringIO(newline="")
    writer = csv.writer(output, delimiter=";")
    writer.writerow(("Дата", "Время (МСК)", "Тренировка", "ID тренировки", "Упражнение", "Группа мышц",
                     "Тип подхода", "Вес (кг)", "Повторения", "Повторений в запасе", "Заметка"))
    def cell(value):
        text = str(value or "")
        return "'" + text if text.lstrip().startswith(("=", "+", "-", "@")) or text.startswith(("\t", "\r", "\n")) else text
    def number(value):
        return format(value, ".15g").replace(".", ",")
    for entry in records:
        key = entry.get("workout_id") or ""
        writer.writerow((entry["day"], entry["date"][11:19], cell(headers.get(key, {}).get("name")), key,
                         cell(entry["exercise"]), MUSCLES[muscle_for(entry)],
                         "Разминочный" if entry.get("kind") == "warmup" else "Рабочий",
                         number(entry["weight"]), number(entry["reps"]), entry.get("rir"), cell(entry.get("note"))))
    return "\ufeff" + output.getvalue()


def export_signature(token, value):
    return hmac.new(token.encode(), ("gym-csv:" + value).encode(), hashlib.sha256).hexdigest()


def plan_occurrences(rules, overrides, start, end):
    by_origin = {(str(row["slot_id"]), row["origin"]): row for row in overrides}
    moves = defaultdict(list)
    for (key, origin), override in by_origin.items():
        if start <= override["planned_for"] <= end and not start <= origin <= end:
            moves[key].append(origin)

    result = []
    for rule in rules:
        key = str(rule["slot_id"])
        earliest = max(start, rule["start_on"])
        first = earliest + timedelta(days=(rule["weekday"] - earliest.weekday()) % 7)
        origins = [first + timedelta(days=offset) for offset in range(0, (end - first).days + 1, 7)]
        for origin in origins + moves[key]:
            override = by_origin.get((key, origin))
            scheduled = override["planned_for"] if override else origin
            if start <= scheduled <= end:
                result.append({
                    "slot_id": key, "origin": origin.isoformat(), "date": scheduled.isoformat(),
                    "done": bool(override and override["done"]),
                    "template": decoded_json(rule["template"]), "reminder": reminder_label(rule),
                })
    return sorted(result, key=lambda item: (item["date"], item["reminder"] or "", item["slot_id"]))


def reminder_label(rule):
    minutes = rule["reminder"]
    return f"{minutes // 60:02d}:{minutes % 60:02d}" if minutes is not None else None


def decoded_json(value):
    return json.loads(value) if isinstance(value, str) else value


PLAN_RULES = "SELECT slot_id, weekday, template, reminder, start_on FROM gym_plan"
PLAN_OVERRIDES = "SELECT slot_id, origin, planned_for, done FROM gym_plan_overrides"


async def due_reminders(pool, now):
    start = (now - timedelta(minutes=20)).date()
    end = now.date()
    async with pool.acquire() as conn:
        rules = await conn.fetch("SELECT user_id, slot_id, weekday, template, reminder, start_on FROM gym_plan WHERE reminder IS NOT NULL")
        exceptions = await conn.fetch(
            """SELECT user_id, slot_id, origin, planned_for, done FROM gym_plan_overrides
               WHERE origin BETWEEN $1 AND $2 OR planned_for BETWEEN $1 AND $2""", start, end,
        ) if rules else []
    by_owner, changes = defaultdict(list), defaultdict(list)
    for rule in rules:
        by_owner[rule["user_id"]].append(rule)
    for row in exceptions:
        changes[row["user_id"]].append(row)
    for owner, owner_rules in by_owner.items():
        for item in plan_occurrences(owner_rules, changes[owner], start, end):
            hour, minute = map(int, item["reminder"].split(":"))
            due = datetime.fromisoformat(item["date"]).replace(hour=hour, minute=minute, tzinfo=MOSCOW)
            if not item["done"] and timedelta(0) <= now - due < timedelta(minutes=20):
                yield owner, item


def send_reminder(token, owner, name):
    message = "Сегодня по плану «" + name + "». Открой GYM через меню бота, чтобы начать тренировку."
    payload = json.dumps({"chat_id": owner, "text": message}, ensure_ascii=False).encode("utf-8")
    request = Request("https://api.telegram.org/bot" + token + "/sendMessage", data=payload,
                      headers={"Content-Type": "application/json"})
    with urlopen(request, timeout=8) as response:
        return json.load(response).get("ok", False)


async def send_due_reminders(pool, token, now, send=send_reminder):
    async for owner, item in due_reminders(pool, now):
        values = owner, UUID(item["slot_id"]), date.fromisoformat(item["origin"]), date.fromisoformat(item["date"])
        async with pool.acquire() as conn:
            won = await conn.fetchval(
                """INSERT INTO gym_reminder_deliveries (user_id, slot_id, origin, planned_for)
                   SELECT $1, $2, $3, $4
                   WHERE EXISTS (SELECT 1 FROM gym_plan p WHERE p.user_id=$1 AND p.slot_id=$2 AND p.reminder=$5)
                   AND NOT EXISTS (SELECT 1 FROM gym_plan_overrides o WHERE o.user_id=$1 AND o.slot_id=$2
                                   AND o.origin=$3 AND (o.done OR o.planned_for<>$4))
                   ON CONFLICT DO NOTHING RETURNING slot_id""",
                *values, int(item["reminder"][:2]) * 60 + int(item["reminder"][3:]),
            )
        if not won:
            continue
        try:
            await asyncio.to_thread(send, token, owner, item["template"]["name"])
        except HTTPError as error:
            # Telegram explicitly rejected these requests, so a retry cannot duplicate a message.
            if error.code == 429:
                async with pool.acquire() as conn:
                    await conn.execute(
                        "DELETE FROM gym_reminder_deliveries WHERE user_id=$1 AND slot_id=$2 AND origin=$3 AND planned_for=$4",
                        *values,
                    )
        except (URLError, TimeoutError, ValueError):
            logging.getLogger(__name__).warning("Telegram reminder delivery could not be confirmed")


async def reminders_loop(pool, token):
    while True:
        try:
            await send_due_reminders(pool, token, datetime.now(MOSCOW))
        except Exception:
            logging.getLogger(__name__).warning("Could not process scheduled Telegram reminders")
        await asyncio.sleep(30)
