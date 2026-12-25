"""How a text is read aloud: part numbers character by character, units, signs and abbreviations as words. After HKAI_AIKENSA."""
from __future__ import annotations

import re

_KANA = dict(zip("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ", (
    "ゼロ イチ ニー サン ヨン ゴー ロク ナナ ハチ キュー エー ビー シー ディー イー エフ ジー エイチ アイ ジェー ケー エル エム "
    "エヌ オー ピー キュー アール エス ティー ユー ブイ ダブリュー エックス ワイ ゼット").split()))
_CODE = re.compile(r"(?<![A-Za-z0-9])(?=[A-Z0-9/_-]*\d)(?=[A-Z0-9/_-]*[A-Z])[A-Z0-9/_-]{5,}(?![A-Za-z0-9])|(?<![\d.])\d{6,}(?![\d.])")
_SAY = {
    "ja": [
        (r"AI自動投影機", "エーアイじどうとうえいき"), (r"AI自動投影", "エーアイじどうとうえい"), (r"AIKENSA", "アイケンサ"),
        (r"あい-ちゃん", "あいちゃん"), (r"品番", "ひんばん"), (r"投影図", "とうえいず"), (r"基準片", "きじゅんへん"),
        (r"NG", "エヌジー"), (r"OK", "オーケー"), (r"PDF", "ピーディーエフ"), (r"DXF", "ディーエックスエフ"), (r"GPU", "ジーピーユー"),
        (r"MCP", "エムシーピー"), (r"SAM", "サム"), (r"Google", "グーグル"), (r"\bAI\b|AI", "エーアイ"), (r"\bPC\b|PC", "ピーシー"),
        (r"(?<=\d)\s*[×x]\s*(?=\d)", "かける"), (r"±\s*", "プラスマイナス"), (r"(?<=\d)\s*mm", "ミリ"), (r"(?<=\d)\s*GB", "ギガバイト"),
        (r"(?<=\d)\s*%", "パーセント"), (r"(?<=\d)\s*°", "度"), (r"→|・", "、"),
    ],
    "en": [
        (r"AI自動投影機", "the AI projection machine"), (r"AI自動投影", "AI projection"), (r"AIKENSA", "Eye-kensa"), (r"あい-ちゃん|AI-chan", "Ai-chan"),
        (r"(?<=\d)\s*[×x]\s*(?=\d)", " by "), (r"±\s*", "plus or minus "), (r"(?<=\d)\s*mm\b", " millimetres"), (r"(?<=\d)\s*°", " degrees"),
        (r"\bNG\b", "N G"), (r"\bPDF\b", "P D F"), (r"→", ","), (r"[぀-ヿ一-鿿]+", " "),
    ],
}


def _read_code(code: str, language: str) -> str:
    """In Japanese one word per block, or every character gets a pause."""
    if language != "ja":
        return " ".join(c for c in code if c.isalnum())
    return " ".join("".join(_KANA[c] for c in block) for block in re.findall(r"[0-9]{1,3}|[A-Z]+", code)) + " "


def spoken(text: str, language: str) -> str:
    text = _CODE.sub(lambda m: _read_code(m.group(), language), text)
    text = re.sub(r"[「」『』\"*#`]", " ", text)
    for pattern, word in _SAY[language]:
        text = re.sub(pattern, word, text)
    return re.sub(r"\s+", " ", text).strip()
