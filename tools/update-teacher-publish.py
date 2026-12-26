#!/usr/bin/env python3
"""Расширяет публикацию только для известных недель преподавателей группы.
Запуск из каталога бота; без --apply ничего не меняет.
"""
import argparse
import ast
import datetime
import fcntl
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import time

NAME = "_sodp_complete_teacher_weeks_v1"
HELPER = r'''
# --- SODP teacher publication v1 ---
async def _sodp_complete_teacher_weeks_v1(content, name, group_content):
    """Дополняем ленту официальными неделями, уже известными из расписания группы."""
    import asyncio
    import datetime
    import json
    import re
    if not group_content:
        return content
    norm = lambda s: " ".join(re.findall(r"[а-яa-z0-9]+", str(s or "").lower().replace("ё", "е")))
    def belongs(extra):
        # Используем тот же справочник имён, включая сокращения и замены, если он установлен.
        people = globals().get("_people")
        if callable(people):
            return any(norm(person) == norm(name) for person in people(extra))
        return norm(extra) == norm(name)
    try:
        g = json.loads(group_content)
        data = json.loads(content) if content is not None else {"type":"teacher","name":name,"weeks":[]}
        if (not isinstance(g.get("weeks"), list) or not isinstance(data.get("weeks"), list)
                or data.get("type") != "teacher" or norm(data.get("name")) != norm(name)):
            return content
        weeks = {w["monday"]: w for w in data["weeks"]}
        today = week_monday(0)
    except (ValueError, KeyError, TypeError, AttributeError):
        return content
    changed = False
    for group_week in g["weeks"]:
        try:
            monday = datetime.date.fromisoformat(group_week["monday"])
            delta = (monday - today).days
            if monday.weekday() or delta % 7 or not 0 <= delta // 7 <= 16:
                continue
            existing = weeks.get(monday.isoformat())
            if existing and not existing.get("groupOnly"):
                continue
            if not any(belongs(lesson.get("extra")) for day in group_week.get("days", [])
                       for lesson in day.get("lessons", [])):
                continue
            offset = delta // 7
            cached = is_cached("teacher", name, offset)
            week = await get_week("teacher", name, offset)
            if not cached:
                await asyncio.sleep(2)
            # Не называем резервную ленту полной и не присваиваем чужую неделю.
            if not week or week.get("group_only") or week.get("saved_only"):
                continue
            days = []
            for idx, day in sorted(week.get("days", {}).items()):
                idx = int(idx)
                stamp = datetime.datetime.strptime(day["date"], "%d.%m.%Y").date()
                if not 0 <= idx <= 6 or stamp != monday + datetime.timedelta(days=idx):
                    raise ValueError("не та дата")
                rows = fix_rooms(day["lessons"], idx, "teacher")
                days.append({"idx":idx, "name":day["day_name"], "date":day["date"],
                             "lessons":[{**{k:l[k] for k in LESSON_FIELDS},
                                         **({"room0":l["room0"]} if "room0" in l else {})} for l in rows]})
            if not days or not any(d["lessons"] for d in days):
                continue
            weeks[monday.isoformat()] = {"monday":monday.isoformat(),"url":week["url"],"days":days}
            changed = True
        except (ValueError, KeyError, TypeError, AttributeError, OSError):
            # Сбой/неподходящий формат одного дополнительного запроса не портит публикацию.
            continue
        except Exception:
            log.warning("Дополнительная неделя преподавателя не получена")
    if not changed:
        return content
    data["weeks"] = [weeks[m] for m in sorted(weeks)]
    return json.dumps(data, ensure_ascii=False, separators=(",",":"))
# --- End SODP teacher publication v1 ---
'''

def die(message):
    raise RuntimeError(message)

def patch(source):
    tree = ast.parse(source)
    functions = {n.name:n for n in tree.body if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef))}
    if NAME in functions:
        if HELPER.strip() not in source:
            die("Обнаружена другая версия исправления преподавателей")
        return source
    for f in ("get_week", "week_monday", "is_cached", "fix_rooms", "build_target_json", "publish_once"):
        if f not in functions:
            die("Не найдена штатная функция " + f)
    pub = functions["publish_once"]
    if not isinstance(pub, ast.AsyncFunctionDef):
        die("Неожиданный формат publish_once")
    hits = []
    for node in ast.walk(pub):
        if not isinstance(node, ast.Assign) or len(node.targets) != 1 or not isinstance(node.targets[0],ast.Name):
            continue
        val = node.value
        if not (isinstance(val, ast.Await) and isinstance(val.value, ast.Call)
                and isinstance(val.value.func, ast.Name) and val.value.func.id == "build_target_json"):
            continue
        args = val.value.args
        if len(args) == 2 and all(isinstance(a,ast.Name) for a in args) and args[0].id == "target_type" and args[1].id == "name":
            hits.append(node)
    if len(hits) != 1:
        die("Не найдена однозначная строка штатной публикации преподавателя")
    node = hits[0]
    # Вставка использует существующий словарь публикации, а не новый источник данных.
    if not any(isinstance(n,ast.Name) and n.id == "files" for n in ast.walk(pub)):
        die("Не найден словарь файлов publish_once")
    lines = source.splitlines(keepends=True)
    if node.lineno != node.end_lineno:
        die("Неожиданная многострочная публикация")
    pad = " " * node.col_offset
    content = node.targets[0].id
    after = pad + 'if target_type == "teacher":\n' + pad + f'    {content} = await {NAME}({content}, name, files.get("data/g.json"))\n'
    # Вставляем helper перед publish_once, чтобы модуль и его сигнатуры остались прежними.
    start = min([pub.lineno] + [n.lineno for n in pub.decorator_list]) - 1
    lines.insert(node.end_lineno, after)
    lines.insert(start, HELPER + "\n")
    result = "".join(lines)
    compile(result, "main.py", "exec")
    newtree = ast.parse(result)
    if sum(isinstance(n, ast.AsyncFunctionDef) and n.name == NAME for n in newtree.body) != 1:
        die("Ошибка проверки вставки")
    return result

def safe_file(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1:
        die("Небезопасный путь main.py")
    return path.read_bytes()

def write_atomic(path, data, st):
    fd, name = tempfile.mkstemp(prefix=".sodp-teacher-", dir=path.parent)
    try:
        with os.fdopen(fd,"wb") as stream:
            if os.geteuid() == 0:
                os.fchown(stream.fileno(),st.st_uid,st.st_gid)
            os.fchmod(stream.fileno(),stat.S_IMODE(st.st_mode))
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name,path)
    finally:
        if os.path.exists(name): os.unlink(name)

def bot_service(folder):
    # Не перезапускаем сторонние службы. Подтверждаем рабочую папку и процесс main.py.
    try:
        out = subprocess.check_output(["systemctl","list-units","--type=service","--state=running","--no-legend","--plain"],text=True,timeout=10)
        matches=[]
        for line in out.splitlines():
            if not line.split(): continue
            unit=line.split()[0]
            pidtext=subprocess.check_output(["systemctl","show",unit,"--property=MainPID","--value"],text=True,timeout=4).strip()
            if not pidtext.isdecimal() or int(pidtext)==0: continue
            proc=Path("/proc")/pidtext
            try:
                if (proc/"cwd").resolve()!=folder: continue
                args=(proc/"cmdline").read_bytes().split(b"\0")
                if any(a==b"main.py" or a==os.fsencode(str(folder/"main.py")) or a==b"./main.py" for a in args):
                    matches.append(unit)
            except OSError: continue
        return matches[0] if len(matches)==1 else None
    except (OSError,subprocess.SubprocessError):
        return None

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--apply",action="store_true")
    parser.add_argument("--restart",action="store_true")
    opts=parser.parse_args()
    base=Path.cwd().resolve()
    target=base/"main.py"
    with (base/".update-teachers.lock").open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        original=safe_file(target)
        updated=patch(original.decode("utf-8")).encode("utf-8")
        if updated==original:
            print("Исправление уже установлено.")
        elif not opts.apply:
            print("Проверка пройдена. Для записи добавьте --apply.")
            return
        else:
            backup=Path(tempfile.mkdtemp(prefix="backup-teachers-",dir=base))
            shutil.copy2(target,backup/"main.py")
            if safe_file(target)!=original or (backup/"main.py").read_bytes()!=original:
                die("main.py изменился во время проверки")
            write_atomic(target,updated,target.stat())
            if safe_file(target)!=updated:
                die("Не подтверждена запись main.py; копия "+str(backup))
            print("Исправление установлено. Резервная копия:",backup)
        if opts.restart:
            unit=bot_service(base)
            if not unit:
                print("Не удалось однозначно определить службу бота. Перезапустите бота обычным способом.")
                return
            subprocess.run(["systemctl","restart","--",unit],check=True,timeout=40)
            time.sleep(2)
            subprocess.run(["systemctl","is-active","--quiet",unit],check=True,timeout=10)
            print("Бот перезапущен:",unit,". Следующая публикация обновит расписание.")
        else:
            print("Для обновления расписания перезапустите бота обычным способом.")

if __name__=="__main__":
    try:
        main()
    except Exception as e:
        raise SystemExit("Остановлено: "+str(e))
