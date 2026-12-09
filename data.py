"""Convert legacy bot records into the same Moscow-day view for all screens."""

import json
import math
from collections import defaultdict
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

MOSCOW = ZoneInfo("Europe/Moscow")


def local_timestamp(stamp):
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return stamp.astimezone(MOSCOW)


def numbers(value):
    result = []
    for part in str(value or "").replace(",", ".").split():
        try:
            number = float(part)
            result.append(number if math.isfinite(number) and number >= 0 else 0)
        except ValueError:
            result.append(0)
    return result


def normalize_records(rows):
    result = []
    for row in rows:
        if not row["exercise"] or not row["date"]:
            continue
        reps, weights = numbers(row["reps"]), numbers(row["weight"])
        metadata = row.get("set_meta") or {}
        if isinstance(metadata, str):
            metadata = json.loads(metadata)
        workout_id = row.get("workout_id")
        local_stamp = local_timestamp(row["date"])
        for index, rep in enumerate(reps):
            if rep <= 0:
                continue
            weight = weights[min(index, len(weights) - 1)] if weights else 0
            entry = {
                "exercise": row["exercise"], "reps": rep, "weight": weight,
                "date": local_stamp.isoformat(), "day": local_stamp.date().isoformat(),
            }
            if row.get("record_id") is not None:
                entry.update(record_id=str(row["record_id"]), set_index=index)
            if workout_id:
                entry["workout_id"] = str(workout_id)
            entry.update({key: value for key, value in metadata.get(str(index), {}).items()
                          if key in ("kind", "rir", "note", "group") and value is not None})
            result.append(entry)
    return result


def sessions(records):
    days = defaultdict(list)
    for record in records:
        days[record["day"]].append(record)
    return [
        {"date": day, "sets": len(entries),
         "volume": round(sum(r["reps"] * r["weight"] for r in entries), 1),
         "exercises": list(dict.fromkeys(r["exercise"] for r in entries)), "entries": entries}
        for day, entries in sorted(days.items(), reverse=True)
    ]


def today():
    return datetime.now(MOSCOW).date()


def revise_set(row, index, replacement):
    """Keep legacy set indices stable even when a set is removed."""
    reps = numbers(row["reps"])
    if not 0 <= index < len(reps) or not reps[index]:
        raise IndexError(index)
    weights = numbers(row["weight"])
    weights = [weights[min(i, len(weights) - 1)] if weights else 0 for i in range(len(reps))]
    if replacement is None:
        reps[index] = 0
    else:
        weights[index], reps[index] = replacement
    if not any(reps):
        return None
    return " ".join(map(str, reps)), " ".join(map(str, weights)), sum(rep > 0 for rep in reps)


def personal_bests(records):
    bests = {}
    for entry in records:
        if entry.get("kind") == "warmup":
            continue
        # For bodyweight exercises, count reps instead of a maximum of zero kg.
        metric = "weight" if entry["weight"] > 0 else "reps"
        value = entry[metric]
        key = entry["exercise"], metric
        best = bests.get(key)
        if not best or (value, entry["date"]) > (best["value"], best["date"]):
            bests[key] = {"exercise": entry["exercise"], "metric": metric,
                          "value": value, "date": entry["date"]}
    return bests


def new_personal_bests(previous, recorded):
    old, new = personal_bests(previous), personal_bests(recorded)
    return [
        {**best, "previous": old[key]["value"] if key in old else None}
        for key, best in new.items() if key not in old or best["value"] > old[key]["value"]
    ]
