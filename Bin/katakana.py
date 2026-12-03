#!/usr/bin/env /home/christian/Opt/PythonEnvs/myVirtualEnv/bin/python3
"""Convert romaji entered in rofi to katakana and copy it to the clipboard."""

import os
import subprocess
import sys


def make_table():
    table = {}
    rows = {
        "": "ア イ ウ エ オ",
        "k": "カ キ ク ケ コ",
        "g": "ガ ギ グ ゲ ゴ",
        "s": "サ シ ス セ ソ",
        "z": "ザ ジ ズ ゼ ゾ",
        "t": "タ チ ツ テ ト",
        "d": "ダ ヂ ヅ デ ド",
        "n": "ナ ニ ヌ ネ ノ",
        "h": "ハ ヒ フ ヘ ホ",
        "b": "バ ビ ブ ベ ボ",
        "p": "パ ピ プ ペ ポ",
        "m": "マ ミ ム メ モ",
        "r": "ラ リ ル レ ロ",
        "l": "ラ リ ル レ ロ",
        "f": "ファ フィ フ フェ フォ",
        "q": "クァ クィ ク クェ クォ",
        "c": "カ シ ク セ コ",
        "w": "ワ ウィ ウ ウェ ヲ",
        "v": "ヴァ ヴィ ヴ ヴェ ヴォ",
    }
    for consonant, kana in rows.items():
        table.update(zip((consonant + v for v in "aiueo"), kana.split()))
    for prefix, base in {
        "ky": "キ",
        "gy": "ギ",
        "sy": "シ",
        "sh": "シ",
        "zy": "ジ",
        "jy": "ジ",
        "j": "ジ",
        "ty": "チ",
        "cy": "チ",
        "ch": "チ",
        "dy": "ヂ",
        "ny": "ニ",
        "hy": "ヒ",
        "by": "ビ",
        "py": "ピ",
        "my": "ミ",
        "ry": "リ",
    }.items():
        for vowel, small in zip("auo", "ャュョ"):
            table[prefix + vowel] = base + small
        table[prefix + "e"] = base + "ェ"
    table.update(
        {
            "shi": "シ",
            "chi": "チ",
            "tsu": "ツ",
            "fu": "フ",
            "ji": "ジ",
            "ya": "ヤ",
            "yu": "ユ",
            "yo": "ヨ",
            "ye": "イェ",
            "fa": "ファ",
            "fi": "フィ",
            "fe": "フェ",
            "fo": "フォ",
            "tsa": "ツァ",
            "tsi": "ツィ",
            "tse": "ツェ",
            "tso": "ツォ",
            "thi": "ティ",
            "thu": "テュ",
            "dhi": "ディ",
            "dhu": "デュ",
            "twu": "トゥ",
            "dwu": "ドゥ",
            "she": "シェ",
            "che": "チェ",
            "kwa": "クァ",
            "gwa": "グァ",
            "fyu": "フュ",
            "yi": "イ",
            "wu": "ウ",
            "je": "ジェ",
            "ju": "ジュ",
            "ja": "ジャ",
            "jo": "ジョ",
            "lya": "リャ",
            "lyu": "リュ",
            "lyo": "リョ",
            "kwi": "クィ",
            "kwe": "クェ",
            "kwo": "クォ",
            "gwi": "グィ",
            "gwe": "グェ",
            "gwo": "グォ",
        }
    )
    for prefix in ("x",):
        for suffix, kana in {
            "a": "ァ",
            "i": "ィ",
            "u": "ゥ",
            "e": "ェ",
            "o": "ォ",
            "ya": "ャ",
            "yu": "ュ",
            "yo": "ョ",
            "tu": "ッ",
            "tsu": "ッ",
            "wa": "ヮ",
            "ka": "ヵ",
            "ke": "ヶ",
        }.items():
            table[prefix + suffix] = kana
    return table


TABLE = make_table()
MAX_KEY = max(map(len, TABLE))

# Insert a vowel where Japanese cannot represent a bare consonant. These
# spelling-based approximations deliberately do not guess a word's language.
CONSONANTS = dict(zip(
    "bcdfghjklmpqrstvwxyz",
    ("ブ", "ク", "ド", "フ", "グ", "フ", "ジ", "ク", "ル", "ム",
     "プ", "ク", "ル", "ス", "ト", "ヴ", "ウ", "クス", "イ", "ズ"),
))
CLUSTERS = {"sh": "シュ", "ch": "チ", "ts": "ツ", "th": "ス", "dh": "ズ"}
CONSONANTS["n"] = "ン"


def to_katakana(text):
    """Approximate Latin spelling in kana; preserve digits and other scripts.

    This is transliteration, not an English pronunciation dictionary. All ASCII
    letters receive kana, even in incomplete syllables or consonant clusters.
    """
    lower = text.lower()
    result = []
    i = 0
    while i < len(text):
        c = lower[i]
        following = lower[i + 1 : i + 2]
        if c == "n":
            if following == "'":
                result.append("ン")
                i += 2
                continue
            if following == "n":
                result.append("ン")
                # nna -> ンナ; terminal nn -> ン
                i += 1 if lower[i + 2 : i + 3] in tuple("aiueoy") else 2
                continue
            if not following or following not in "aiueoy":
                result.append("ン")
                i += 1
                continue
        if c in "bcdfghjkpqrstvwxyz" and following and (following == c or lower[i : i + 3] == "tch"):
            result.append("ッ")
            i += 1
            continue
        for size in range(min(MAX_KEY, len(text) - i), 0, -1):
            kana = TABLE.get(lower[i : i + size])
            if kana is not None:
                result.append(kana)
                i += size
                break
        else:
            cluster = CLUSTERS.get(lower[i:i + 2])
            if cluster is not None:
                result.append(cluster)
                i += 2
                continue
            if "ぁ" <= text[i] <= "ゖ":
                result.append(chr(ord(text[i]) + 0x60))
            else:
                result.append(CONSONANTS.get(c, {"-": "ー", ",": "、", ".": "。"}.get(c, text[i])))
            i += 1
    return "".join(result)


def main():
    rofi_args = [
        "rofi",
        "-dmenu",
        "-i",
        "-no-sort",
        "-p",
        "Katakana:",
        "-mesg",
        "Enter romaji to convert to katakana | Esc: cancel",
        "-theme",
        os.path.expanduser("~/.config/rofi/themes/command-palette.rasi"),
    ]

    try:
        proc = subprocess.run(
            rofi_args,
            input="",
            text=True,
            capture_output=True,
            check=False,
        )
    except FileNotFoundError:
        sys.exit("Rofi is required but was not found in PATH.")

    if proc.returncode != 0:
        return

    source = proc.stdout.rstrip("\n")
    if not source:
        return

    converted = to_katakana(source)
    try:
        subprocess.run(
            ["xclip", "-selection", "clipboard"],
            input=converted,
            text=True,
            check=True,
        )
        subprocess.run( ["notify-send", converted], check=False)

    except FileNotFoundError:
        sys.exit("xclip is required to copy the katakana to the clipboard.")
    except subprocess.CalledProcessError as exc:
        sys.exit(f"Could not update the clipboard: {exc}")


if __name__ == "__main__":
    main()
