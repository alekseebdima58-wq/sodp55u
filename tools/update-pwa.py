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
MIME = {"cabinet.js": "application/javascript; charset=utf-8", "index.html": "text/html; charset=utf-8", "sw.js": "application/javascript",
        "version.json": "application/json"}
VERSION = "5793938eaeb3"
INLINE_CARD = "a67e9d741c7d"
TITLE_CARD = "1402e9101b69"
FLOW_CARD = "19387f12f8c9"
SETTLE_CARD = "30ff059f7168"
SOFT_CARD = "aacce1a962cd"
QUICK_CARD = "a0e53f2cefc9"
PREVIOUS_APP = "0b30b73f80db"
PRESS = "302b2526d146"
TABS = "4084cd503467"
CARDS = "55dbca16881e"
PRIOR = "c1f1add230ad"
LAST_VERSION = "ff9962696b40"
INTERMEDIATE = "1d9a3f0e228d"
PREVIOUS = "adc1261a157f"
LEGACY_VERSION = "44cea01cde19"
OLD = {
    "index.html": "7de534779cc3a2258000bcd37468d690799eb2113a3d992aa28491bc70e90aa0",
    "sw.js": "6d3abb149a6e0fda6581dda77bc2cb0d111c2f81fd710fbc8acf5f6eaa823a95",
    "version.json": "a0a23c64c5f14d2d5119503e9015c588bf210fc365e4eb6e56749c8d2d60eb78",
    "cabinet.js": "62b48348db4a0c7149f93289570d38e44179c623cd795e8d8a24d12dfbb4fca1"
}
LEGACY = {
    "index.html": "828129866e22d1b89739fa8595e8a132dab5b5043a946c9a24b854f669ba1a66",
    "sw.js": "c00cdb92583d01d0001f98d523c0269138b549ebcc4ab380353d5ef23048174c",
    "version.json": "6f69efcf71e2cff1a84e83a89e565af927fb0fc17639d78e46662c70d04705d0",
    "cabinet.js": "ecfcf14c48ffcea0a5dd93b008efc90ecaf64920e0c127b9252000b505a707ab"
}
INTERMEDIATE_HASH = {
    "index.html": "eeee8e6c73e3262845b13ef41c82002f22ae72796848d83470441ca764b177a2",
    "sw.js": "4e91525b4e57fc355f07d53d3e227ea98807928fce7082364ec501be5f181434",
    "version.json": "486025532195a905943a790b362303046704f6cc23dd3add300bd038d1e52e1c",
    "cabinet.js": "e2cab54201783e9525b5376437d3b3b9a21b2b86b1f741e87d2ca191ffd541bc"
}
LAST_HASH = {
    "index.html": "67428d9ddff1f0ae5e02146413b6818d12b8716ed999e65b36d17e6f38a04022",
    "sw.js": "5bf0ef904a1801cfaaf61e68de69bb3dad138639337fa507b12cad3492b471f7",
    "version.json": "89adc398c88a057ff48c84a71dd05ec1038025428daf250dce38b34f587cd1a9",
    "cabinet.js": "e2cab54201783e9525b5376437d3b3b9a21b2b86b1f741e87d2ca191ffd541bc"
}
PRIOR_HASH = {
    "index.html": "e7170f0307aceed2cb42e61935b4a0467b96c92ff88a8218dfa594ab6a296a53",
    "sw.js": "e76cd94c0b4df654bc23186ea82f8df888e18ddf904249ea52fedd7bbd1549dd",
    "version.json": "bcc7565a6f2b80e1d3069295841b9792dda461f1d9f5bc787895d13e217d5bcf",
    "cabinet.js": "e2cab54201783e9525b5376437d3b3b9a21b2b86b1f741e87d2ca191ffd541bc"
}
CARDS_HASH = {
    "index.html": "3eecf18069db52ba37fc928bac38415e0003e67eef8c563c3e64cb5fb48b2592",
    "sw.js": "93f5cbed269cae6e60c73a44da0e5bdf6ac74351e5fc71980a22a84ff03fa2e6",
    "version.json": "abb41e4f8348fe9fc723be51a709d27b86ef7d41a392ecdd53eb5e6cce3bc253",
    "cabinet.js": "e2cab54201783e9525b5376437d3b3b9a21b2b86b1f741e87d2ca191ffd541bc"
}
TABS_HASH = {
    "index.html": "c05fb88329348c949e45f57014f6d8f41d144840c61510abd1f14ad333e1de3d",
    "sw.js": "64d5078949046bb279b3759c820e138e6a0e6a27b900853e1966df48b7c81d01",
    "version.json": "327c18be77bb0ecc5e3840c8a5c554d7c98c301f6c07724b7dfe676fb8587ab0",
    "cabinet.js": "e2cab54201783e9525b5376437d3b3b9a21b2b86b1f741e87d2ca191ffd541bc"
}
PRESS_HASH = {
    "index.html": "da8ebe2bf247ae2a63751931d3922c73bf741164c33fd779589d1b8bea9da6e9",
    "sw.js": "6801d15726e4f3ef30745d2a3ec0e72b608aa59756d1a80bf71c7811184a58e2",
    "version.json": "f4da7b4c7f6b4572b1ca6672e8a2583eb8351a162ff45c062298a5067bfbad28",
    "cabinet.js": "e2cab54201783e9525b5376437d3b3b9a21b2b86b1f741e87d2ca191ffd541bc"
}
PREVIOUS_APP_HASH = {
    "index.html": "f09443be895be1ebf27bd1d0a52039f1341db980a17663d5a8e245df6498cc42",
    "sw.js": "a982a66087caa9cf23443d63ee1b043c1eef67221a3f9a862329b941039d60fc",
    "version.json": "ef731c515c398574a0eeb9d92818a6867d11bc7b0af0646d73a51fc43d94d1ba",
    "cabinet.js": "558f9aac2e73d7dd211a526ac5ec098f3123cddb8fee54dcbff21e03ce376cd7"
}


QUICK_CARD_HASH = {
    "index.html": "e6d726e751b44da2ff27db928cf1d18a6b602d90813930ca0706dd7f8bd104be",
    "sw.js": "10a54794167e7d7fc01d1fe11782b278fb8a8a58697c751883466b589524e39e",
    "version.json": "d48143d2dcc0342607ab5ca085830157dc2de37e7f6531a8637a0548c55b69e1",
    "cabinet.js": "558f9aac2e73d7dd211a526ac5ec098f3123cddb8fee54dcbff21e03ce376cd7"
}


SOFT_CARD_HASH = {
    "index.html": "e112bad381f244568cb469ac5cf45eb7587803381794affea9573c0195b01064",
    "sw.js": "27fcb08990c3c5149e61f997e0dbcf8acc98e18cfeccefe1c21b5e7ea438c99c",
    "version.json": "ed4d28ee5e7cf8a610569b249354a01ffb185b756eef73d2eadf69b9de989c60",
    "cabinet.js": "558f9aac2e73d7dd211a526ac5ec098f3123cddb8fee54dcbff21e03ce376cd7"
}


SETTLE_CARD_HASH = {
    "index.html": "c032e138a318805ab95989dcbda6f951a1fd10b7f4cb6c3f4fb4cea3643970f6",
    "sw.js": "a2d64750a58672d60eef7525ae3d4c5db77a3ad4d466c712fb1af9cb7645731e",
    "version.json": "0880041f78bef1d333ccaaa9f4c9f0c6a3ce3f0d716542b836b9c0a90ce0485a",
    "cabinet.js": "558f9aac2e73d7dd211a526ac5ec098f3123cddb8fee54dcbff21e03ce376cd7"
}


FLOW_CARD_HASH = {
    "index.html": "c62dd6ff43891ee4c4fa557e5475725da13f3a2a51c4a09c44705895b09cbadc",
    "sw.js": "69541fbf728e3ab5d891bc69f2b2da1ba5a82e33e296a0d3bb9bfcab091e6397",
    "version.json": "00d9294fecaa9631594c6c42bb567594399d3befb6435b157065bc61828771af",
    "cabinet.js": "558f9aac2e73d7dd211a526ac5ec098f3123cddb8fee54dcbff21e03ce376cd7"
}


TITLE_CARD_HASH = {
    "index.html": "cc55bea1dd4b59f6882e1a4d094d9946dee224fe86b409b464b7ae10cff41096",
    "sw.js": "d0b49642cff01426852eb81f2a32a31e4c5f1323056219e5cfd06841582718c7",
    "version.json": "44a198e89e6b5b1c9f2a23649861d22e6a825fc8a8b790962f0cd016b1f0f05d",
    "cabinet.js": "558f9aac2e73d7dd211a526ac5ec098f3123cddb8fee54dcbff21e03ce376cd7"
}


INLINE_CARD_HASH = {
    "index.html": "c86687d53ebc21f62ddb3cd38cecaf6567dd9ecae5235ef34efb37943d51d922",
    "sw.js": "8fef6c5b279ee16b93d153b2f3d284887ed55236c852bfa358198673bab7138c",
    "version.json": "96b5c42e7cebb95b2fc2f4289d34b9d44851d2954965cb7b48d8b75054c2cc00",
    "cabinet.js": "558f9aac2e73d7dd211a526ac5ec098f3123cddb8fee54dcbff21e03ce376cd7"
}


HASH = {
    "index.html": "901c2c8f9ef750895306bdcc4dd882347b3889d62474cc71d34a46e2bc5e3de8",
    "sw.js": "f7719ab215fde53ef0336487a378a26b2344c7f7c8dcf30d36692495a7acf63e",
    "version.json": "189ee96be2db2a8e1ee7979186625171d8cb97037fbcf7e2cf2f5f2096c900a9",
    "cabinet.js": "558f9aac2e73d7dd211a526ac5ec098f3123cddb8fee54dcbff21e03ce376cd7"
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
        if version not in (LEGACY_VERSION, PREVIOUS, INTERMEDIATE, LAST_VERSION, PRIOR, CARDS, TABS, PRESS, PREVIOUS_APP, QUICK_CARD, SOFT_CARD, SETTLE_CARD, FLOW_CARD, TITLE_CARD, INLINE_CARD, VERSION):
            raise RuntimeError("Другая версия, установка остановлена")
        for n in MIME:
            if digest((folder/n).read_bytes()) not in (OLD[n], LEGACY[n], INTERMEDIATE_HASH[n], LAST_HASH[n], PRIOR_HASH[n], CARDS_HASH[n], TABS_HASH[n], PRESS_HASH[n], PREVIOUS_APP_HASH[n], QUICK_CARD_HASH[n], SOFT_CARD_HASH[n], SETTLE_CARD_HASH[n], FLOW_CARD_HASH[n], TITLE_CARD_HASH[n], INLINE_CARD_HASH[n], HASH[n]):
                raise RuntimeError(f"Файл отличается от известных сборок: {folder.name}/{n}")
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
