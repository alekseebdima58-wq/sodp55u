"""Install the PWA and optionally (--cabinet) the matching cabinet modules from a pinned GitHub revision. Run from the bot directory."""
from pathlib import Path
import base64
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
VERSION = "7cad5e901854"
BEFORE_FUNNEL = "a88f21fe4b01"
BEFORE_PAGER = "e47ad7cf6e91"
BEFORE_LIGHT_AUDIT = "b172fcba6d41"
BEFORE_MOTION_CONTROL = "7511b378db6c"
BEFORE_INPUT_SERIES = "dadb7338277c"
BEFORE_TOUCH_WINDOWS = "91ba38bba856"
BEFORE_ACTIVE = "510ecd21693e"
BEFORE_HZ_TEST = "fd5dbf4e61c3"
BEFORE_CARDTEXT = "c6cff11e8c47"
BEFORE_NAV120 = "ffe881326a03"
BEFORE_GLOW = "40441abc1429"
BEFORE_NATIVE = "289ac5b16267"
BEFORE_CONTROL = "f4b360c17552"
BEFORE_TEACHERS = "f5328f7282d8"
BEFORE_INPUT_TRACE = "76437640696b"
BEFORE_HANDOFF = "b57b13e389fc"
BEFORE_RESTORE = "20513e79c303"
BEFORE_NAV = "0fdaac366f10"
BEFORE_SCROLL = "195f63288e34"
BEFORE_FRAME = "f469fe676ff3"
BEFORE_SEEN = "4f7df170d8aa"
BEFORE_COURSES = "3f8add60b587"
BEFORE_PROFILE = "74a89db3c81d"
BEFORE_INPUT = "59adc7eaea34"
BEFORE_HERO = "4726159ff821"
GESTURE_PREVIOUS = "446fb52a48e5"
SCROLL_PREVIOUS = "4662c6f5355e"
CORNER_PREVIOUS = "c0f9f0731a76"
CLIP_PREVIOUS = "a07d8e12e33e"
NOTIFY_PREVIOUS = "e446d07fe133"
OPT_PREVIOUS = "6426f514d11c"
AUDIT = "fd629db87668"
UNIFIED_FIX = "f0bed13c72f2"
UNIFIED = "c2fc0ba65534"
MOTION = "0b30b73f80db"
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
MOTION_HASH = {
    "index.html": "f09443be895be1ebf27bd1d0a52039f1341db980a17663d5a8e245df6498cc42",
    "sw.js": "a982a66087caa9cf23443d63ee1b043c1eef67221a3f9a862329b941039d60fc",
    "version.json": "ef731c515c398574a0eeb9d92818a6867d11bc7b0af0646d73a51fc43d94d1ba",
    "cabinet.js": "558f9aac2e73d7dd211a526ac5ec098f3123cddb8fee54dcbff21e03ce376cd7"
}


UNIFIED_HASH = {
    "index.html": "e331b3306ef8fb6cd08326118eae0854f0d5bedc6b9568cc2269515f2f38de84",
    "sw.js": "0dc2dbeac263334b0dc3f9a862c58dd3d2648726de4d792a04878c57c21b13b4",
    "version.json": "0ebe3fdf81d91f86c4af813ad7485c8a42bb4e1cde3f887b3ffeaae12c9708ad",
    "cabinet.js": "b9931a7e7ec7b7e3827a973e7bcf35b5b04d3178c8e29208d1164ed9c2e437a6"
}
UNIFIED_FIX_HASH = {
    "index.html": "f0bed13c72f218ea63efd48504c9a9edb826a888e46bcf0cb0a467c593358c70",
    "sw.js": "927d7f1733e28aca5792a885005bb58623cbed25d2a3998e7ac575e6aff60753",
    "version.json": "9ee975679cc18602d7593f74596babd5f02b00d06f1cc86d7128889a027a9c88",
    "cabinet.js": "b9931a7e7ec7b7e3827a973e7bcf35b5b04d3178c8e29208d1164ed9c2e437a6"
}

AUDIT_HASH = {
    "cabinet.js": "126e2106a16bdf798c3c494f3c91a20b7129ac744176ff4ebc681dcf988786f9",
    "index.html": "b91b752bdf6dda57962536d91dd6fd0f19378062ccce1707749879f5427ccc15",
    "sw.js": "a6b212b83ea996bb400f7ed5e5410b73cfef442119b5c1c3910caeb0940043d5",
    "version.json": "4be1d3cbe910a5555e1d38f143140945fe270d766ad744f9c097b5e1bfac9c6c"
}

OPT_PREVIOUS_HASH = {
    "cabinet.js": "a8dc9f68b2b730371dbff0f6303511286a9a23e7d0d153495bf4561ca2b5c9b1",
    "index.html": "a83fd3476af8af572132fc7cb85c5b5a588ea3f6cc380d843bfd909cc7219a04",
    "sw.js": "cd30311c0fd793f18d0ee41340829ae1aa5e48d376f56d3cec9aed245f487ce2",
    "version.json": "9a410ae552ee97dda458b4762996ba16ad203126084cfb7bdfea18d35370a1bb"
}

NOTIFY_PREVIOUS_HASH = {
    "cabinet.js": "a8dc9f68b2b730371dbff0f6303511286a9a23e7d0d153495bf4561ca2b5c9b1",
    "index.html": "4bfe096d2fab38439f88f7b45afceb5f9e461b50d375d63a55dbdf6698a4a6dd",
    "sw.js": "49916d0a36e48943aaddf2b639e31b3bcd2be19859790d3f112b909ae0dc34af",
    "version.json": "070a6deff39583123eff19a171efb3b8389596e9678cb460011f13d7c08edf40"
}

CLIP_PREVIOUS_HASH = {
    "cabinet.js": "a8dc9f68b2b730371dbff0f6303511286a9a23e7d0d153495bf4561ca2b5c9b1",
    "index.html": "8040fe90728cc7f12663063da73981f207726f5df58074559d08a40b2ebc8683",
    "sw.js": "ff4c537b0a3ba3c1f35c844e08e31f2d2bbda82a4fe765bc66bc5102b14e421d",
    "version.json": "2a84e31b29e499ded67d3c198c403df53d9d0024ea02929d7538fd4bcf03f3c6"
}

CORNER_PREVIOUS_HASH = {
    "cabinet.js": "a8dc9f68b2b730371dbff0f6303511286a9a23e7d0d153495bf4561ca2b5c9b1",
    "index.html": "89d5a93646f121142b335ce4d78e46c993ebe484de25a180e4c1671e70cd1963",
    "sw.js": "e843314171a2d4da5ad84670bba6e2323be0d78d7bf5e65cf2fcdda7208d8bf5",
    "version.json": "fc58cdb168da9182eb6401cf0be6beaf69dd49e821eeff40362ff30687533a72"
}

SCROLL_PREVIOUS_HASH = {
    "cabinet.js": "a8dc9f68b2b730371dbff0f6303511286a9a23e7d0d153495bf4561ca2b5c9b1",
    "index.html": "69422bfe16649074cede061e95c408379ee3b9902da7325680aa8b1168c3d0b7",
    "sw.js": "a5fc4669fa578311c8e477b7d218cf937e01bcf66eb87a95e34e6223edc61b5c",
    "version.json": "1bdbddece72cc0c5d79035d321031731bf5f329393d3cc98b02e904a9daee811"
}

GESTURE_PREVIOUS_HASH = {
    "cabinet.js": "ddc3198a1d89bb79bfb82d4ed20610c0df4a7f4af4dcd19234bdfb75ed4113ee",
    "index.html": "e4146a76c43414d33820e7fbb29b6f557f8e780dbaf6c1775cc6bcd6c12879cf",
    "sw.js": "fa17b38ad72034b8dc338415deb867ab7ac1b9b35791823bded253a7d0a5ab1b",
    "version.json": "9209ce69a096278f591018700d83704ba3989b4332a63f122fa36c682509c2b4"
}

BEFORE_HERO_HASH = {
    "cabinet.js": "a1b046f68d02c81bb957e5218e5617d31561beddd1ee72af08b1a4cac7ad1af8",
    "index.html": "b2d0a159484c3b3b4f4262e8b043c170129ea83640a6aebc690a3e6354f09343",
    "sw.js": "4e533cfbfb94b05d05601c2eaba78998c479d9afeee8a8bd9bd1abbe26b12f19",
    "version.json": "e6173d214a11f4ae527f295e0b36cf8ad43f5df38e36d6f4e4454056b583c80a"
}

BEFORE_FRAME_HASH = {
    "cabinet.js": "f469fe676ff38d542cb676c0da9c195496e983071ccdc614449868f84a725ecc",
    "index.html": "83a68c170ceb13c329f74458be091d79260dc71558a3a608f61ec2f544296e77",
    "sw.js": "ae340ee903f0a912b3c1c122ca2880e2650c26db9083ebdf535790e95b2e5059",
    "version.json": "154a9d0a8b08818bc62a65deea13344565e393aa218055c8b138d293941d3fae"
}
BEFORE_SCROLL_HASH = {
    "cabinet.js": "f469fe676ff38d542cb676c0da9c195496e983071ccdc614449868f84a725ecc",
    "index.html": "8b1f73cce0dc57714286d3585dfdcd87d4cd16faa48d5d8379053e49023a8e1c",
    "sw.js": "20d75633142f233a55e3cfc6ad74ecd89407cb6f7fd04b7e229153b41857a1f2",
    "version.json": "e35ff0bbf2dd624065426abc73bcf7328dee0542a7b8cb7145fb223e7878d9e3"
}
BEFORE_NAV_HASH = {
    "cabinet.js": "0fdaac366f106aec2c55e48b75323b8ea43f908ca1f2839cdba0c34da1f1d182",
    "index.html": "1b731dd8bea841ac54df60ef31833662dc9b746d88b7561b04c5214990cd21dc",
    "sw.js": "bd1716da32ce5079645745187375d7b4744a1363d0782fb07bc1828208604b4d",
    "version.json": "e5ac166169e6b9e326543bf22a7cbb96f55b8bc5af92a5fcf0b5f35d67967036"
}
BEFORE_RESTORE_HASH = {
    "cabinet.js": "20513e79c303f15ef517bc860f9c142a5d04078f5332130850315238089a65a6",
    "index.html": "5bf8616421d25e8418710ed1b9e4a7712f326490e32547858a0febcf09fba376",
    "sw.js": "8903d6fcbea8379f50551bbca5a51a976a290a885222d8d967ec499174619655",
    "version.json": "3b7abc5777d3b662ba9e65ea77da74516eb4398f3533705da3e2748b6a92da9b"
}
BEFORE_HANDOFF_HASH = {
    "cabinet.js": "b57b13e389fc7f496fb06ff06d0770689348ca555b43ff6384f68f3ced581c48",
    "index.html": "2ebd289442e51ac5d9a0546253bcca94e4276e3355b6ff5ac07673d8ecf451cf",
    "sw.js": "f7029bf5318e7751d9be2914cc134b160084cc9de51577cec0bc23137255c4d2",
    "version.json": "b51d0ee5ac1e97ed839422c2b0ce2f6f4690c2c0a45b1a40aa63446f3a602830"
}
BEFORE_INPUT_TRACE_HASH = {
    "cabinet.js": "76437640696bb0eb842dbae8e1d5bf918ed635b574728f99113020f59d56f32e",
    "index.html": "8559ace141533d61f3abe0e18109a4cb8fb82879f11ace3940033da506e7bb29",
    "sw.js": "ddefc06b205edf5915ef62d41d5a0054e031bc7e79e746f4d82168207594a23a",
    "version.json": "8f666299fdc2240ecb8cce753d7c47aa922adff16f43a3973c3e06cbbdfecd2d"
}
BEFORE_TEACHERS_HASH = {
    "cabinet.js": "f5328f7282d86338d0c0878a8f92155fe0b422960b3a5e07bebb1d97724bdab6",
    "index.html": "234f4aeb472b042c5655753e0bdc1af3f667a59f0a3578790144bef5f33468e9",
    "sw.js": "13991bf1becdacff876308e309a1a84aebd11fb2a0d88523669063e464969504",
    "version.json": "818673d9b3d534437d94dd6cbb92424c3888d5fd58069fa17a9099e55b479b75"
}
BEFORE_CONTROL_HASH = {
    "cabinet.js": "f4b360c17552a731998e55da5f5fb7813296c1868218dfd559f170fc1d9b4006",
    "index.html": "7f964d58be705cee0555df560fd3f9d9a60f15a2ddcf175f3b4d647ba98b26cc",
    "sw.js": "9399f4f27a6916881b10cc428f3c1a22b6c4a7cd3b80d87bdaf53c1cbc1d339c",
    "version.json": "f4f64739a32f4dfbe6fe17f35281a5e13b4e431e574813758654dd7ca636f8ca"
}
BEFORE_NATIVE_HASH = {
    "cabinet.js": "289ac5b162676cc2876b5728863d0bd9f708e8c413616ef116dde3ea105a3c47",
    "index.html": "f83b1c9de6aa3f341da9fa4290fc8934af62b21b640ae3f0c8e6da870f4ffae6",
    "sw.js": "1250b6057108ac4df2cc29eac60936a1e169f5f36cf0bd3d01b02285e55dca52",
    "version.json": "b8914bb67f11fcbd0f5b87191347129ff162d5d44e44d6766b69ef23dd720cf2"
}
BEFORE_GLOW_HASH = {
    "cabinet.js": "40441abc1429a10c3a6af6be38b03b1e3d1bc1306217fd69c6b5304c34bf27ca",
    "index.html": "d5fc5b3b59033068a2917c6ab86940e9693e315eec71fc3181a2aad4b8314a0c",
    "sw.js": "3d02ea04a9d56ee20c0037d3fd71371badab95a51f1590dcd03b9f0d1309cec5",
    "version.json": "b87033fde02dc48e29dd37dbe312832c6506244ef46082f1041dbfcc7e6ae292"
}
BEFORE_NAV120_HASH = {
    "cabinet.js": "ffe881326a0373196cf0d99ef139b06df07a5a11a194f678dc1916170375ff2c",
    "index.html": "e1cf3941cc63250d5e3c3f50e28032aa380dfebc14c5baef5f08d626479ed5f3",
    "sw.js": "3451b61dbb54ba7a801cf576cb29cc8d732fef1b7483c8be264952611d397ee5",
    "version.json": "1b80e85d9705257a3b6ef68b339640576d9357be2dc9ca56d5a73a1dc010cdb3"
}
BEFORE_CARDTEXT_HASH = {
    "cabinet.js": "c6cff11e8c476254e2d8e6bd9d7823df4236900a4f50518717e2d69f261d3bf2",
    "index.html": "1a506cb7168b2b2ae2f109c1bcf494d688606a5ad4a8472a7b975decb72209bd",
    "sw.js": "e4c43f43e6e17878939d6534dda05305b3aa509464b14911eeb64cf975c76885",
    "version.json": "008741bd4cd8ee2f5609c3b75f23ae31730f6bef66772498eed1c2b8a71385ae"
}
HASH = {'cabinet.js': '7cad5e9018542a8364943334bbb5b531ddbda631d34644e6727ea88a2f6762df', 'index.html': '2ef47d02737d11667a0202ad6b743e4ee97797ea6c92e076303b14f93bc1c274', 'sw.js': '3421960f33ce612c6e48a5b281c454c000a280f34af44309d31bbf9629c63371', 'version.json': 'ef2df5b06dd113034009a505ef36e853f58b20969dfa8ac29812f70812661ba0'}
BEFORE_FUNNEL_HASH = {
    "cabinet.js": "b172fcba6d41a2409b6ada970ec1b23065f7563f8e46c2386f25a44709ababac",
    "index.html": "f5e80ce563656175d5b97cf1efac8da7def88ef05b43a6fcd165ff7ffe73464a",
    "sw.js": "76cca6bf18c9babc98ddfca8613804b02885463f87f87369b8ac75078c9e691e",
    "version.json": "3cd510a2162574fd4e1c55a8801e0b53fa0be9d25041c85d5db3cfcc1cf2f543"
}
BEFORE_PAGER_HASH = {
    "cabinet.js": "b172fcba6d41a2409b6ada970ec1b23065f7563f8e46c2386f25a44709ababac",
    "index.html": "7d5d7b946e828759d18f6d93fa849720ba17675727189d325ff5dabe6cfedfbd",
    "sw.js": "35c4099e1065d9d51e6a273ea52bcc96bff82e41381e7360646b451001a3da6d",
    "version.json": "194022bc1cd827dacd4c20217d2b762bf48ea227af6ea0b6aeb4af5d042d1990"
}
BEFORE_LIGHT_AUDIT_HASH = {
    "cabinet.js": "b172fcba6d41a2409b6ada970ec1b23065f7563f8e46c2386f25a44709ababac",
    "index.html": "9ce82f74c34495ff6ef3ec387fa36b97ff4b4b5000cad3e5231b79d029f5b47f",
    "sw.js": "b2ed747c21e5bd94e67346a7ffa3220c2a096e40aef993ce4ad7e544f06f2b46",
    "version.json": "5831c948d06f25ea0f8fb629a213c0cda0e8dc479ac67940ea8fa7eea53a8548"
}
BEFORE_MOTION_CONTROL_HASH = {
    "cabinet.js": "7511b378db6c070debb3bef1014ba5e5dbf7d3d6bb82c4b50f6ddee3b0d09b1a",
    "index.html": "fe851647706c707c3b391d72854ff64e9851225a40ab4f5e16e7977e2238c514",
    "sw.js": "7489d65c220c32b8fe959a4cd4026ce07914ae27ec4d8d32b819e008af28d014",
    "version.json": "e743b00608277a548f3327dcaa5cc7fb484371f1aacb87c7b0b727434a34a700"
}
BEFORE_INPUT_SERIES_HASH = {
    "cabinet.js": "dadb7338277c479d228b49cf2e1bb1ea4b205016d2389dbccef1a4274d007a8a",
    "index.html": "d7f4d4cd3c0a9be0b8effa66fbcf8f45814c60ed71f75ef45b3c4cf6054de028",
    "sw.js": "0bb9e604bdf065dc0330d18de395d34b45660c558bdd6a144b5846deb8a1cbc6",
    "version.json": "5c91ea0974891eff3e43947a3dbecd3e0d334f439a46800c8a5c24b40b00cc7d"
}
BEFORE_TOUCH_WINDOWS_HASH = {
    "cabinet.js": "91ba38bba85650d44466db0103532ecae6d9c1633a15446e3b94168c1ccb2921",
    "index.html": "e194841493ab7f12aad70167e8836ff63f55bdfc922cb4714971ac29d7ad9bc8",
    "sw.js": "14e1707dc9cedd2e12ddbfc1effe99c05fcf07151e7569865082a5bde2de0b3e",
    "version.json": "bc39becabb5d06ccbfeee7844a0e6d6a473c9fe1b2949a837d5d6c4a800c8302"
}
BEFORE_ACTIVE_HASH = {
    "cabinet.js": "510ecd21693e7d8880dd1e01837f013cd373093915bccd6475908b9049ca922f",
    "index.html": "a7d5ddbd555b5b79792077acbe6a8e12c36318398b6618767e7e66463f7cffdc",
    "sw.js": "31721cd0f06f4eb7cb093a23ec2cf3f4d549cf82ae4c606c650d9dcb2623d9e6",
    "version.json": "36518b5ba986360a6e6bfc6b0896c477209206439645849bd4f52d28e4425cc2"
}
BEFORE_HZ_TEST_HASH = {
    "cabinet.js": "fd5dbf4e61c33e25e74f425750731ea038a209ff7942a555b13177715333a4ae",
    "index.html": "4a119abca87ca826af738ed9344bdded9f09d42f732db4986f68464e122d8b55",
    "sw.js": "221e58c8a3678c92f3f6ec885b67c0314dba393540c62491ac4ac3c055fe17e6",
    "version.json": "004b5b5a59829e9de0c9659c5a8d6cdaf0d358e05525641ed7667f9512d06240"
}
BEFORE_SEEN_HASH = {
    "cabinet.js": "4f7df170d8aade8ade1b36594cb91e2e13db2254356a9ef59ed1b0b145a67636",
    "index.html": "4a32612b35503c85b8f117e0769f873a89dff81a92b177ebba0bd6996fa6421e",
    "sw.js": "88d3fd487d4bf8b39899d06115b4fd07995989c045277ea2a284a97cecfb186c",
    "version.json": "a46511e2856fd7d11f046b6adf12e809cb91a6571d397d40c8b3feff21fe3008"
}
BEFORE_COURSES_HASH = {
    "cabinet.js": "d48ff2cbc5f63ff77498217ce887e7d1f3981d1ea54a7dc0927bdb66c952c17f",
    "index.html": "e703bc1cc2260ed36f4bd01d37e254b7f58758ff9e0a68f86cc5cbe204fef08f",
    "sw.js": "6fabb41c713e27ac86224d186f35da5d6153f7307ed919a7daadc2caced0d182",
    "version.json": "5c9c452b7c4c75f87288b9baa051647beb3a29a27f88cb503d23816fce968930"
}
BEFORE_PROFILE_HASH = {
    "cabinet.js": "d48ff2cbc5f63ff77498217ce887e7d1f3981d1ea54a7dc0927bdb66c952c17f",
    "index.html": "c8ad1d04cb375cc775335a29c87ec9782f35a6c25fddec4049b117b7c49ef2cd",
    "sw.js": "7ec32efa4f88011bf5fe053cf3422947398fc8b32d263b67a89f407bbebea102",
    "version.json": "f94d0b39c6899d83f39c49bf8ade0daed46a5d31717c25da1d9a4f7bf81ad404"
}
BEFORE_INPUT_HASH = {
    "cabinet.js": "d48ff2cbc5f63ff77498217ce887e7d1f3981d1ea54a7dc0927bdb66c952c17f",
    "index.html": "d327d08b31d7eb5c1715a87008e8176cdf72745aa5cd75c731c850c97058f3c3",
    "sw.js": "d16a1d3ee92573a80f37d1b3c3c8acd327cad973a8aeb4bbb5f22fec4ced57f2",
    "version.json": "bd36c1a03ed88b4f5120a6f62df0ccd6fd4e0c54871fc2f2d4d87619e25fd560"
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


# Поддерживаем только прямой запуск Node через systemd. Не запускаем код
# из каталога службы от имени root и не читаем её окружение или хранилище.
ENTRY_HASH = "e10dfe29680e5505080b392e3383029070aee82e2e6f665fc0a8ceafe319cf0c"
BACKEND = {
    "portal.mjs": ("cf4650bf5e77330f9d41fcd8827f9a21490f58ecdd652a1838c5ebc503a0ad9a",
                   "b44756f73a2dc6e56f348a2db890fee4116355c913257a90addcc7798599caff",
                   "2537f1b47aa35691da746bdeebe73d34adb6bbc60adf3dfbece0f69c55b753e0",
                   "49246c690ee3a48e35e96c4f9dc24d2581971687aab8d44301791fb8be081f6b"),
    "notify.mjs": ("9dcfe4081546358804555324b1c871b45488000ae80677047e728c80d3810b0c",
                   "509e0f6a340c9fa05a9c7edc9bb52432361e0ac5b219982b44632567d74f4820"),
}


def systemctl(*args):
    return subprocess.check_output(["systemctl", "--no-pager", *args], text=True, timeout=120).strip()


def services(names):
    fields = "Id,ActiveState,MainPID,WorkingDirectory,ExecStart,NeedDaemonReload"
    for i in range(0, len(names), 50):
        blocks = systemctl("show", "--property=" + fields, "--", *names[i:i+50])
        for block in blocks.split("\n\n"):
            yield dict(line.split("=", 1) for line in block.splitlines() if "=" in line)


def running(info):
    # Проверяем команду из unit и действительный процесс. Путь к server.mjs
    # может быть как абсолютным, так и относительно WorkingDirectory.
    command = re.search(r"argv\[\]=([^;]+)\s*;", info.get("ExecStart", ""))
    args = command.group(1).split() if command else []
    if (len(args) != 3 or Path(args[0]).name not in ("node", "nodejs")
            or Path(args[1]).name != "server.mjs" or args[2] != "serve"
            or info.get("ActiveState") != "active" or info.get("NeedDaemonReload") != "no"):
        return None
    proc = Path("/proc") / str(int(info["MainPID"]))
    cwd = Path(info.get("WorkingDirectory") or "/")
    if not cwd.is_absolute() or not Path(args[0]).is_absolute():
        return None
    if ((proc/"cmdline").read_bytes().split(b"\0") != [os.fsencode(a) for a in args] + [b""]
            or not (proc/"cwd").samefile(cwd) or not (proc/"exe").samefile(args[0])):
        return None
    entry = cwd / args[1]
    if entry.is_symlink() or not entry.is_file() or digest(entry.read_bytes()) != ENTRY_HASH:
        return None
    return info["Id"], entry.parent.resolve(), info["MainPID"]


def find_cabinet():
    units = systemctl("list-units", "--type=service", "--state=running", "--plain", "--no-legend")
    names = [line.split()[0] for line in units.splitlines() if line.strip()]
    matches = [item for item in map(running, services(names)) if item]
    if len(matches) != 1:
        raise RuntimeError(f"Ожидалась одна активная служба кабинета (node server.mjs serve), найдено {len(matches)}. Проверь ExecStart и WorkingDirectory.")
    return matches[0]


def check_cabinet(unit, folder, previous_pid=None):
    if systemctl("is-active", "--", unit) != "active":
        raise RuntimeError("Не активна служба " + unit)
    current = running(next(services([unit])))
    if not current or current[:2] != (unit, folder) or current[2] == previous_pid:
        raise RuntimeError("Не подтверждён процесс кабинета " + unit)
    return current[2]


def restart_cabinet(unit, folder, pid):
    systemctl("restart", "--", unit)
    time.sleep(2)
    new_pid = check_cabinet(unit, folder, pid)
    time.sleep(2)
    if check_cabinet(unit, folder) != new_pid:
        raise RuntimeError("Процесс кабинета перезапускается")
    print(unit, "active", folder, flush=True)


def server_file(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1:
        raise RuntimeError("Небезопасный путь " + str(path))
    return digest(path.read_bytes())


def prepare_cabinet(rev, backup, new):
    unit, folder, pid = find_cabinet()
    print("Кабинет", unit, folder, flush=True)
    old = backup/"cabinet"
    old.mkdir()
    for name, hashes in BACKEND.items():
        path = folder/name
        if server_file(path) not in hashes:
            raise RuntimeError("Неизвестная версия " + str(path))
        shutil.copy2(path, old/name)
        data = fetch(REPO + rev + "/cabinet-server/" + name)
        if digest(data) != hashes[-1] or server_file(old/name) not in hashes:
            raise RuntimeError("Не совпала SHA-256 " + name)
        (new/name).write_bytes(data)
    if check_cabinet(unit, folder) != pid:
        raise RuntimeError("Процесс кабинета сменился")
    return unit, folder, pid, old


def prepare_pwa(rev, backup, new):
    auth = credentials()
    web = Path("webapp")
    if web.is_symlink() or any((web/n).is_symlink() or not (web/n).is_file() for n in MIME):
        raise ValueError("Проверь папку webapp")
    local, cloud = backup/"server", backup/"yandex"
    for folder in (local, cloud):
        folder.mkdir()
    for n in MIME:
        data = fetch(REPO + rev + "/" + n)
        if digest(data) != HASH[n]:
            raise RuntimeError("Не совпала SHA-256: " + n)
        (new/n).write_bytes(data)
        shutil.copy2(web/n, local/n)
        (cloud/n).write_bytes(website(n))
    if (json.loads((new/"version.json").read_bytes()).get("v") != VERSION
            or f'<meta name="app-ver" content="{VERSION}">' not in (new/"index.html").read_text("utf-8")
            or not re.search(r'const CACHE = "shell-v[0-9]+-' + re.escape(VERSION) + r'"', (new/"sw.js").read_text("utf-8"))):
        raise RuntimeError("Разные версии страницы, кэша и version.json")
    cabinet = HASH["cabinet.js"]
    integrity = base64.b64encode(bytes.fromhex(cabinet)).decode("ascii")
    if (f'const cabinetHash = "{cabinet}"' not in (new/"sw.js").read_text("utf-8")
            or f'<script src="cabinet.js?v={cabinet[:12]}" integrity="sha256-{integrity}">' not in (new/"index.html").read_text("utf-8")):
        raise RuntimeError("Страница и кэш ожидают другую версию кабинета")
    for folder in (local, cloud):
        version = json.loads((folder/"version.json").read_bytes())["v"]
        print(folder.name, version, flush=True)
        if version not in (LEGACY_VERSION, PREVIOUS, INTERMEDIATE, LAST_VERSION, PRIOR, CARDS, TABS, PRESS, MOTION, UNIFIED, UNIFIED_FIX, AUDIT, OPT_PREVIOUS, NOTIFY_PREVIOUS, CLIP_PREVIOUS, CORNER_PREVIOUS, SCROLL_PREVIOUS, GESTURE_PREVIOUS, BEFORE_HERO, BEFORE_INPUT, BEFORE_PROFILE, BEFORE_COURSES, BEFORE_SEEN, BEFORE_FRAME, BEFORE_SCROLL, BEFORE_NAV, BEFORE_RESTORE, BEFORE_HANDOFF, BEFORE_INPUT_TRACE, BEFORE_TEACHERS, BEFORE_CONTROL, BEFORE_NATIVE, BEFORE_GLOW, BEFORE_NAV120, BEFORE_CARDTEXT, BEFORE_HZ_TEST, BEFORE_ACTIVE, BEFORE_TOUCH_WINDOWS, BEFORE_INPUT_SERIES, BEFORE_MOTION_CONTROL, BEFORE_LIGHT_AUDIT, BEFORE_PAGER, BEFORE_FUNNEL, VERSION):
            raise RuntimeError("Другая версия, установка остановлена")
        for n in MIME:
            if digest((folder/n).read_bytes()) not in (OLD[n], LEGACY[n], INTERMEDIATE_HASH[n], LAST_HASH[n], PRIOR_HASH[n], CARDS_HASH[n], TABS_HASH[n], PRESS_HASH[n], MOTION_HASH[n], UNIFIED_HASH[n], UNIFIED_FIX_HASH[n], AUDIT_HASH[n], OPT_PREVIOUS_HASH[n], NOTIFY_PREVIOUS_HASH[n], CLIP_PREVIOUS_HASH[n], CORNER_PREVIOUS_HASH[n], SCROLL_PREVIOUS_HASH[n], GESTURE_PREVIOUS_HASH[n], BEFORE_HERO_HASH[n], BEFORE_INPUT_HASH[n], BEFORE_PROFILE_HASH[n], BEFORE_COURSES_HASH[n], BEFORE_SEEN_HASH[n], BEFORE_FRAME_HASH[n], BEFORE_SCROLL_HASH[n], BEFORE_NAV_HASH[n], BEFORE_RESTORE_HASH[n], BEFORE_HANDOFF_HASH[n], BEFORE_INPUT_TRACE_HASH[n], BEFORE_TEACHERS_HASH[n], BEFORE_CONTROL_HASH[n], BEFORE_NATIVE_HASH[n], BEFORE_GLOW_HASH[n], BEFORE_NAV120_HASH[n], BEFORE_CARDTEXT_HASH[n], BEFORE_HZ_TEST_HASH[n], BEFORE_ACTIVE_HASH[n], BEFORE_TOUCH_WINDOWS_HASH[n], BEFORE_INPUT_SERIES_HASH[n], BEFORE_MOTION_CONTROL_HASH[n], BEFORE_LIGHT_AUDIT_HASH[n], BEFORE_PAGER_HASH[n], BEFORE_FUNNEL_HASH[n], HASH[n]):
                raise RuntimeError(f"Файл отличается от известных сборок: {folder.name}/{n}")
    return auth, web, local, cloud


def install(rev, with_cabinet=False, server_only=False):
    if not re.fullmatch("[0-9a-f]{40}", rev):
        raise ValueError("Нужен SHA коммита")
    backup = Path(tempfile.mkdtemp(prefix="backup-pwa-", dir=Path.cwd()))
    print("Копия:", backup, flush=True)
    new = backup/"new"
    new.mkdir()
    destinations = ()
    if server_only:
        with_cabinet = True
    else:
        auth, web, local, cloud = prepare_pwa(rev, backup, new)
        destinations = (local, cloud)
    done, changed = [], []
    if with_cabinet:
        unit, directory, pid, old = prepare_cabinet(rev, backup, new)
    try:
        if with_cabinet:
            for name, hashes in BACKEND.items():
                expected = hashes[-1]
                target = directory/name
                if server_file(target) != server_file(old/name):
                    raise RuntimeError("Стороннее изменение " + name)
                if server_file(target) != expected:
                    changed.append(name)
                    replace(new/name, target)
                    if server_file(target) != expected:
                        raise RuntimeError("Ошибка записи " + name)
            if changed:
                restart_cabinet(unit, directory, pid)
        for folder in destinations:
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
        for n in MIME if destinations else ():
            if digest((web/n).read_bytes()) != HASH[n] or digest(website(n)) != HASH[n]:
                raise RuntimeError("Ошибка итоговой проверки: " + n)
        if with_cabinet:
            check_cabinet(unit, directory)
            for name, hashes in BACKEND.items():
                if server_file(directory/name) != hashes[-1]:
                    raise RuntimeError("Ошибка итоговой проверки " + name)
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
        if changed:
            for name in reversed(changed):
                target = directory/name
                if server_file(target) == server_file(old/name):
                    continue
                if server_file(target) != BACKEND[name][-1]:
                    raise RuntimeError(f"Стороннее изменение {target}. Копия {old}")
                replace(old/name, target)
                if server_file(target) != server_file(old/name):
                    raise RuntimeError(f"Проверь восстановление {target}. Копия {old}")
            restart_cabinet(unit, directory, pid)
        raise
    if server_only:
        print("Кабинет проверен, служба активна.", unit)
        print("Обновите зачётку свайпом вниз.")
        print("Если раздел снова не обновился, получите только код диагностики:")
        print(f"journalctl --no-pager -u {unit} --since '10 minutes ago' -o cat | grep -Eo 'BOOK3-[A-Z]+-[0-9-]+' | tail -1")
        return
    print("Сервер и Яндекс проверены:", VERSION)
    try:
        if digest(website("")) != HASH["index.html"]:
            print("Главная страница пока отличается от index.html. Проверь кэш сайта.")
    except Exception:
        print("Не удалось отдельно проверить корневой URL сайта.")


def configure_funnel(rev):
    from concurrent.futures import ThreadPoolExecutor
    import socket
    host = 'vm-961411.taila09764.ts.net'
    upstream = 'http://127.0.0.1:8776'
    def check(port,ip):
        try:
            data=subprocess.check_output(['curl','-q','-s','--max-time','6','--noproxy','*',
                '--resolve',f'{host}:{port}:{ip}', '-H','Origin: '+SITE.rstrip('/'),
                '-w','\\n%{http_code}',f'https://{host}:{port}/cabinet/v1/snapshot'])
            body,status=data.rsplit(b'\n',1)
            return status==b'401' and json.loads(body).get('error')=='invalid_key'
        except (subprocess.CalledProcessError, ValueError, AttributeError):
            return False
    credentials()
    state=subprocess.check_output(['tailscale','funnel','status'],text=True)
    if 'https://'+host+' (Funnel on)' not in state or upstream not in state:
        raise RuntimeError('Проверь конфигурацию основного Funnel')
    if not check(443,'100.106.158.116'):
        raise RuntimeError('Локальная HTTPS-проверка кабинета не прошла')
    addresses=sorted({a[4][0] for a in socket.getaddrinfo(host,443,socket.AF_INET,socket.SOCK_STREAM)})
    import ipaddress
    addresses=[ip for ip in addresses if ipaddress.ip_address(ip).is_global][:6]
    if not addresses: raise RuntimeError('Нет публичных адресов Funnel в DNS')
    created=[]
    try:
        ports=[443]
        for port in (8443,10000):
            cfg=json.loads(subprocess.check_output(['tailscale','serve','status','--json']))
            if str(port) in (cfg.get('TCP') or {}):
                web=(cfg.get('Web') or {}).get(f'{host}:{port}',{})
                if web.get('Handlers',{}).get('/',{}).get('Proxy') != upstream or not (cfg.get('AllowFunnel') or {}).get(f'{host}:{port}'):
                    raise RuntimeError(f'Порт {port} уже занят другой службой Tailscale')
            else:
                subprocess.run(['tailscale','funnel','--bg',f'--https={port}',upstream],check=True,timeout=30)
                created.append(port)
            ports.append(port)
        time.sleep(5)
        good=[]
        for attempt in range(2):
            with ThreadPoolExecutor(max_workers=12) as pool:
                jobs={(p,ip):pool.submit(check,p,ip) for p in ports for ip in addresses}
                good=[k for k,t in jobs.items() if t.result()]
            for p in ports:
                print(p, 'HTTPS OK:',sum(port==p for port,ip in good),'из',len(addresses),flush=True)
            if any(p!=443 for p,ip in good): break
            if not attempt: time.sleep(10)
        if not any(p!=443 for p,ip in good):
            raise RuntimeError('Резервные порты недоступны. Обновление не запущено.')
        if not any((443,ip) not in good for p,ip in good):
            print('Дополнительных доступных IP не обнаружено. Сбой ретрансляторов может сохраниться.')
        install(rev)
    except BaseException:
        for port in created:
            subprocess.run(['tailscale','funnel',f'--https={port}','off'],check=False)
        raise

if __name__ == "__main__":
    try:
        with open(".update-pwa.lock", "a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if sys.argv[2:] == ["--funnel"]:
                configure_funnel(sys.argv[1])
                sys.exit(0)
            if sys.argv[2:] not in ([], ["--cabinet"], ["--server-only"]):
                raise ValueError("update-pwa.py SHA [--cabinet | --server-only]")
            install(sys.argv[1], with_cabinet="--cabinet" in sys.argv[2:], server_only="--server-only" in sys.argv[2:])
    except Exception as exc:
        sys.exit(f"Остановлено: {exc}")
