#!/usr/bin/env python3
"""Build anonymous squad hold-spot snapshots from saved match data."""
import argparse
from bisect import bisect_right
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
import gzip
import json
import math
from operator import itemgetter
from pathlib import Path
import re

CELL_METERS = 256
FRAME_SECONDS = 10
HOLD_SECONDS = 70
MAX_POSITION_AGE = 15
MIN_MATCHES = 3
MAX_SPOTS = 80
TIME = itemgetter(0)
MAPS = json.loads((Path(__file__).parent.parent / "lib/hold-spots/maps.json").read_text(encoding="utf-8"))
MAP_BY_RAW_ID = {raw: name for name, config in MAPS.items() for raw in config["rawIds"]}


def epoch(value):
    # PUBG can include seven fractional digits; Python 3.10 accepts six.
    return datetime.fromisoformat(re.sub(r"(\.\d{6})\d+", r"\1", value).replace("Z", "+00:00")).timestamp()


def grid_cell(location, size_cm):
    if not isinstance(location, dict):
        return None
    x, y = location.get("x"), location.get("y")
    if all(type(v) in (int, float) and 0 <= v < size_cm for v in (x, y)):
        return int(x // (CELL_METERS * 100)), int(y // (CELL_METERS * 100))
    return None


def latest(track, at):
    index = bisect_right(track, at, key=TIME) - 1
    return track[index] if index >= 0 else None


def player_id(actor):
    value = (actor or {}).get("accountId")
    return value if isinstance(value, str) and value.startswith("account.") else None


def survival_at(tracks, members, at):
    observed = [latest(tracks[account], at) for account in members]
    if any(sample and sample[1] != "dead" and at - sample[0] <= MAX_POSITION_AGE for sample in observed):
        return True
    if observed and all(sample and sample[1] == "dead" for sample in observed):
        return False
    return None


def holds(tracks, teams, phases):
    active = {}
    qualified = {}
    for tick in range(math.ceil(phases[0]), math.ceil(phases[-1]), FRAME_SECONDS):
        phase = bisect_right(phases, tick) - 1
        occupied = Counter()
        for team, members in teams.items():
            for account in members:
                last = latest(tracks[account], tick)
                if last and last[1] == "standing" and tick - last[0] <= MAX_POSITION_AGE:
                    occupied[team, last[2]] += 1
        active = {key: active.get(key, tick) for key, count in occupied.items() if count >= 2}
        for key, since in active.items():
            if tick - since < HOLD_SECONDS or key in qualified:
                continue
            team, _ = key
            outcome = survival_at(tracks, teams[team], phases[phase + 1])
            if outcome is not None:
                qualified[key] = outcome
    return qualified


def read(path):
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", encoding="utf-8") as source:
        return json.load(source)


def match_holds(data, events):
    attrs = data["attributes"]
    map_name = MAP_BY_RAW_ID.get(attrs.get("mapName"))
    if (not map_name or attrs.get("matchType") not in ("competitive", "official")
            or attrs.get("gameMode") not in ("squad", "squad-fpp") or attrs.get("isCustomMatch")):
        return None
    size_cm = MAPS[map_name]["sizeCm"]
    start = next((e for e in events if e["_T"] == "LogMatchStart"), None)
    if start is None or not any(e["_T"] == "LogMatchEnd" for e in events):
        return None
    origin = epoch(start["_D"])
    if abs(origin - epoch(attrs["createdAt"])) > 2 or MAP_BY_RAW_ID.get(start.get("mapName", attrs["mapName"])) != map_name:
        raise ValueError("경기 시작 시각 또는 맵이 메타데이터와 일치하지 않습니다.")
    tracks, teams, phases = defaultdict(list), defaultdict(set), {}
    for event in events:
        kind = event["_T"]
        if kind == "LogPhaseChange":
            phase = event.get("phase", 0)
            if phase >= 3:
                timestamp = epoch(event["_D"]) - origin
                phases[phase] = min(phases.get(phase, timestamp), timestamp)
        if kind == "LogPlayerPosition":
            actor = event.get("character") or {}
            account = player_id(actor)
            cell = grid_cell(actor.get("location"), size_cm)
            if account and cell is not None and isinstance(actor.get("teamId"), int):
                teams[actor["teamId"]].add(account)
                if actor.get("isDBNO") or actor.get("health", 0) > 0:
                    state = "down" if actor.get("isDBNO") else "standing"
                    tracks[account].append((epoch(event["_D"]) - origin, state, cell))
        if kind in ("LogPlayerKill", "LogPlayerKillV2") and (account := player_id(event.get("victim"))):
            tracks[account].append((epoch(event["_D"]) - origin, "dead", None))
    if len(phases) < 2 or sorted(phases) != list(range(3, max(phases) + 1)) or len(teams) < 2:
        return None
    for track in tracks.values():
        track.sort(key=TIME)
    return holds(tracks, teams, sorted(phases.values()))


def build(sources):
    aggregates = defaultdict(lambda: defaultdict(lambda: {"matches": 0, "holds": 0, "survived": 0}))
    matches, days = set(), defaultdict(list)
    for data, events in sources:
        match_id = data["id"]
        if match_id in matches:
            continue
        observations = match_holds(data, events)
        if observations is None:
            continue
        matches.add(match_id)
        attrs = data["attributes"]
        key = MAP_BY_RAW_ID[attrs["mapName"]], attrs["matchType"]
        days[key].append(attrs["createdAt"][:10])
        aggregate = aggregates[key]
        for cell in {cell for _, cell in observations}:
            aggregate[cell]["matches"] += 1
        for (_, cell), survived in observations.items():
            aggregate[cell]["holds"] += 1
            aggregate[cell]["survived"] += survived

    result = {}
    for key, dates in sorted(days.items()):
        map_name, mode = key
        spots = [
            {"x": x * CELL_METERS + CELL_METERS // 2, "y": y * CELL_METERS + CELL_METERS // 2, **counts}
            for (x, y), counts in aggregates[key].items() if counts["matches"] >= MIN_MATCHES
        ]
        spots.sort(key=lambda p: (-p["matches"], -p["holds"], p["x"], p["y"]))
        result.setdefault(map_name, {})[mode] = {
            "matches": len(dates), "from": min(dates), "to": max(dates),
            "cellMeters": CELL_METERS, "minMatches": MIN_MATCHES, "spots": spots[:MAX_SPOTS],
        }
    return result


def source_matches(pairs, sources):
    for path in sources:
        envelope = read(path)
        match = envelope["matchData"]["data"]
        if match["id"] != envelope["matchId"]:
            raise ValueError("공유 경기의 식별자가 일치하지 않습니다.")
        yield match, envelope["events"]
    for telemetry_path, metadata_path in pairs:
        meta = read(metadata_path)
        yield (meta["data"] if "data" in meta else {"id": meta["matchId"], "attributes": meta["match"]}), read(telemetry_path)


def self_check():
    phases = [0, 100, 170]
    cell = (1, 2)
    enough = [(t, "standing", cell) for t in range(0, 90, 10)]
    death = (90, "dead", None)
    survivor = ((100, "standing", cell),)
    assert holds({"a": enough + [death], "b": enough + list(survivor)}, {1: {"a", "b"}}, phases) == {(1, cell): True}
    assert holds({"a": enough + [death], "b": enough + [death]}, {1: {"a", "b"}}, phases) == {(1, cell): False}
    assert holds({"a": enough, "b": enough}, {1: {"a", "b"}}, phases) == {}
    assert holds({"a": enough + list(survivor), "b": enough[2:] + [death]}, {1: {"a", "b"}}, phases) == {}
    assert grid_cell({"x": CELL_METERS * 100, "y": CELL_METERS * 200}, 819200) == cell
    assert grid_cell({"x": 819200, "y": 0}, 819200) is None
    assert grid_cell({"x": 409600, "y": 0}, MAPS["Sanhok"]["sizeCm"]) is None
    assert grid_cell({"x": 409599, "y": 409599}, MAPS["Sanhok"]["sizeCm"]) == (15, 15)
    assert epoch("2026-12-01T12:00:00.1234567Z") == epoch("2026-12-01T12:00:00.123456Z")

    start_time = datetime(2026, 12, 1, tzinfo=timezone.utc)
    def at(t):
        return (start_time + timedelta(seconds=t)).isoformat()

    examples = []
    for map_name, config in MAPS.items():
        for mode in ("competitive", "official"):
            raw = config["rawIds"][0]
            position = {"x": config["sizeCm"] - 1, "y": 10}
            events = [{"_T": "LogMatchStart", "_D": at(0), "mapName": raw},
                      {"_T": "LogMatchEnd", "_D": at(200)},
                      {"_T": "LogPhaseChange", "_D": at(20), "phase": 3},
                      {"_T": "LogPhaseChange", "_D": at(140), "phase": 4}]
            events.extend({"_T": "LogPlayerPosition", "_D": at(t), "character": {
                "teamId": team, "accountId": f"account.{team}.{member}",
                "health": 100, "location": position if team == 1 else {"x": 0, "y": 8192},
            }} for t in range(20, 151, 10) for team in (1, 2) for member in (0, 1))
            for i in range(3):
                examples.append(({"id": f"{map_name}-{mode}-{i}", "attributes": {
                    "mapName": raw, "createdAt": at(0), "matchType": mode, "gameMode": "squad",
                }}, events))
    snapshot = build(examples + examples)
    assert set(snapshot) == set(MAPS) and all(set(cohorts) == {"official", "competitive"}
                                             for cohorts in snapshot.values())
    assert all(cohort["matches"] == 3 and len(cohort["spots"]) == 2 and
               all(spot["survived"] == spot["holds"] == spot["matches"] == 3 for spot in cohort["spots"])
               for cohorts in snapshot.values() for cohort in cohorts.values())
    assert max(spot["x"] for spot in snapshot["Sanhok"]["official"]["spots"]) == 3968



if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", nargs="+", type=Path, default=[], metavar="SHARED_JSON_GZ")
    parser.add_argument("--match", action="append", nargs=2, type=Path, default=[], metavar=("EVENTS", "METADATA"))
    parser.add_argument("--all-maps", action="store_true")
    parser.add_argument("--self-check", action="store_true")
    args = parser.parse_args()
    if args.self_check:
        self_check()
        print("12 checks passed")
    else:
        snapshots = build(source_matches(args.match, args.source))
        if args.all_maps:
            print(json.dumps(snapshots))
        elif snapshot := snapshots.get("Erangel", {}).get("competitive"):
            print(json.dumps(snapshot, indent=2))
        else:
            parser.error("조건에 맞는 에란겔 경쟁전이 없습니다. 전체 지도는 --all-maps를 사용하세요.")
