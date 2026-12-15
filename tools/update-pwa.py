"""Install the four changed PWA files from a pinned GitHub revision. Run from the bot directory."""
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
VERSION = "44cea01cde19"
PREVIOUS = "d1948f1ced91"
OLD = {
    "cabinet.js": "ecfcf14c48ffcea0a5dd93b008efc90ecaf64920e0c127b9252000b505a707ab",
    "index.html": "6776191fad083ded917de5d2632c05f9f84316352c31197bf6ecc808d6bc27eb",
    "sw.js": "873f65e7d114916bc8826a7106bded6fa3e145574ffc5fec29de2daceb904f7b",
    "version.json": "505ae27a91af3c4a5d171607ce3cacd94a0265f6d608c44ee8481bb3c7e54bc0"
}
HASH = {
    "cabinet.js": "62b48348db4a0c7149f93289570d38e44179c623cd795e8d8a24d12dfbb4fca1",
    "index.html": "828129866e22d1b89739fa8595e8a132dab5b5043a946c9a24b854f669ba1a66",
    "sw.js": "c00cdb92583d01d0001f98d523c0269138b549ebcc4ab380353d5ef23048174c",
    "version.json": "6f69efcf71e2cff1a84e83a89e565af927fb0fc17639d78e46662c70d04705d0"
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
        if version not in (PREVIOUS, VERSION):
            raise RuntimeError("Другая версия, установка остановлена")
        for n in MIME:
            if digest((folder/n).read_bytes()) not in (OLD[n], HASH[n]):
                raise RuntimeError(f"Файл отличается от обеих сборок: {folder.name}/{n}")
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
