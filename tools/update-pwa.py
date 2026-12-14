"""Install the four PWA files from a pinned GitHub revision. Run from the bot directory."""
from pathlib import Path
import fcntl
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

BUCKET = "sodp55u-raspisanie"
SITE = f"https://{BUCKET}.website.yandexcloud.net/"
API = f"https://storage.yandexcloud.net/{BUCKET}/"
REPO = "https://raw.githubusercontent.com/alekseebdima58-wq/sodp55u/"
MIME = {"cabinet.js": "application/javascript", "index.html": "text/html; charset=utf-8", "sw.js": "application/javascript",
        "version.json": "application/json"}
VERSION = "3e47677495c0"
PREVIOUS = "394408734bd1"
HASH = {
    "cabinet.js": "ecfcf14c48ffcea0a5dd93b008efc90ecaf64920e0c127b9252000b505a707ab",
    "index.html": "f62648a3cfe201f8d3b66c7f7c63ea28e94b23dbeab6d5b566a68d79c6a36ab1",
    "sw.js": "852d8ee008e48a84baa7364545714a5168b4d3c503459251eac47599062fbe86",
    "version.json": "f96bec0fa8d3781f1cc8f6eb0a3c1277396f0ff1e02431320e99b34ae1b3fbc3"
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def credentials():
    values = {}
    for line in Path(".env").read_text().splitlines():
        k, _, v = line.partition("=")
        if k.strip() in {"YC_BUCKET", "YC_KEY_ID", "YC_SECRET"}:
            values[k.strip()] = v.strip().strip("'\"")
    if values.get("YC_BUCKET") != BUCKET:
        raise ValueError("Проверь YC_BUCKET в .env")
    pair = [values.get(k, "") for k in ("YC_KEY_ID", "YC_SECRET")]
    if not all(re.fullmatch(r"[a-zA-Z0-9_+=./-]+", x) for x in pair):
        raise ValueError("Проверь YC_KEY_ID и YC_SECRET в .env")
    return ('user = "' + ':'.join(pair) + '"\n').encode()


def fetch(url):
    return subprocess.check_output(["curl", "-q", "-fsS", "--compressed", "--retry", "2",
                                    "--max-time", "35", url])


def website(name):
    return fetch(SITE + name + "?v=" + str(time.time_ns()))


def upload(name, path, auth):
    # Pass credentials on stdin only. Signed uploads never follow redirects.
    result = subprocess.run([
        "curl", "-q", "-sS", "--max-time", "45", "--config", "-",
        "--aws-sigv4", "aws:amz:ru-central1:s3",
        "-H", "Content-Type: " + MIME[name],
        "-H", "Cache-Control: no-cache, must-revalidate",
        "-H", "x-amz-content-sha256: " + digest(path.read_bytes()),
        "-T", str(path), "-o", os.devnull, "-w", "%{http_code}", API + name
    ], input=auth, stdout=subprocess.PIPE, check=True)
    if result.stdout != b"200":
        raise RuntimeError(f"{name} HTTP {result.stdout.decode()}")
    for delay in (0, 1, 2, 4):
        time.sleep(delay)
        if website(name) == path.read_bytes():
            return
    raise RuntimeError("Публичная копия отличается: " + name)


def replace(path, target):
    info = target.stat()
    fd, tmp = tempfile.mkstemp(dir=target.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(path.read_bytes())
            out.flush()
            os.fsync(out.fileno())
        os.chown(tmp, info.st_uid, info.st_gid)
        os.chmod(tmp, stat.S_IMODE(info.st_mode))
        os.replace(tmp, target)
    finally:
        Path(tmp).unlink(missing_ok=True)


def install(rev):
    if not re.fullmatch("[0-9a-f]{40}", rev):
        raise ValueError("Нужен SHA коммита")
    auth = credentials()
    web = Path("webapp")
    if web.is_symlink() or any((web/n).is_symlink() or not (web/n).is_file() for n in MIME):
        raise ValueError("Проверь папку webapp")
    backup = Path(tempfile.mkdtemp(prefix="backup-pwa-", dir=Path.cwd()))
    print("Копия:", backup, flush=True)
    local, cloud, new = (backup/n for n in ("server", "yandex", "new"))
    for folder in (local, cloud, new):
        folder.mkdir()
    for n in MIME:
        data = fetch(REPO + rev + "/" + n)
        if digest(data) != HASH[n]:
            raise RuntimeError("Не совпала SHA-256: " + n)
        (new/n).write_bytes(data)
        shutil.copy2(web/n, local/n)
        (cloud/n).write_bytes(website(n))
    for folder in (local, cloud):
        version = json.loads((folder/"version.json").read_bytes())["v"]
        print(folder.name, version, flush=True)
        if version not in (PREVIOUS, "41429022303c", "bf5e6575f990", "5cbeaf1663fb", "641ea3eb1ba0", "79c66708910d", VERSION):
            raise RuntimeError("Другая версия, установка остановлена")
        if digest((folder/"cabinet.js").read_bytes()) not in (HASH["cabinet.js"], "3b3aaa431cec5c9f58586c49a86bc69e487f1b5bae4ba44e40ef185cddb3328c"):
            raise RuntimeError("На сервере или в облаке обнаружена другая версия cabinet.js")
        for n in ("index.html", "sw.js"):
            if not any(v.encode() in (folder/n).read_bytes() for v in (PREVIOUS, "41429022303c", "bf5e6575f990", "5cbeaf1663fb", "641ea3eb1ba0", "79c66708910d", VERSION)):
                raise RuntimeError("Неизвестный файл: " + n)
    done = []
    try:
        for folder in (local, cloud):
            for n in MIME:
                path = new/n
                if path.read_bytes() == (folder/n).read_bytes():
                    continue
                actual = (web/n).read_bytes() if folder == local else website(n)
                if actual != (folder/n).read_bytes():
                    raise RuntimeError("Файл изменился во время установки: " + n)
                done.append((folder, n))
                if folder == local:
                    replace(path, web/n)
                    if digest((web/n).read_bytes()) != HASH[n]:
                        raise RuntimeError("Ошибка записи: " + n)
                else:
                    upload(n, path, auth)
                print(folder.name, n, "OK", flush=True)
        for n in MIME:
            if digest((web/n).read_bytes()) != HASH[n] or digest(website(n)) != HASH[n]:
                raise RuntimeError("Ошибка итоговой проверки: " + n)
    except BaseException:
        print("Сбой. Восстанавливаю изменённые файлы.", flush=True)
        for folder, n in sorted(done, key=lambda x: x[1] == "version.json"):
            try:
                current = (web/n).read_bytes() if folder == local else website(n)
                if current == (folder/n).read_bytes():
                    continue
                if digest(current) != HASH[n]:
                    raise RuntimeError("Стороннее изменение")
                if folder == local:
                    replace(folder/n, web/n)
                else:
                    upload(n, folder/n, auth)
                print("Восстановлен", folder.name, n)
            except Exception:
                print("Проверь вручную", folder.name, n, "копия", folder/n)
        raise
    print("Сервер и Яндекс проверены:", VERSION)
    try:
        if digest(website("")) != HASH["index.html"]:
            print("Главная страница пока отличается от index.html. Проверь кэш сайта.")
    except Exception:
        print("Не удалось отдельно проверить корневой URL сайта.")


if __name__ == "__main__":
    try:
        with open(".update-pwa.lock", "a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            install(sys.argv[1])
    except Exception as exc:
        sys.exit(f"Остановлено: {exc}")
