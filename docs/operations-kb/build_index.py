#!/usr/bin/env python3
"""Builds B_QUICK_INDEX.md and C_SCRIPTS_LIBRARY.md from the playbook files (A1..A8).

Also makes sure every scenario heading has a stable anchor (<a id="pay-03"></a>) so links like
A3_PAY_PAYMENTS.md#pay-03 work on GitHub. Safe to run again: it only adds missing anchors.

    python3 docs/operations-kb/build_index.py           # write B and C
    python3 docs/operations-kb/build_index.py --check   # fail if B/C are out of date (for CI)
    python3 docs/operations-kb/build_index.py --json    # also write kb.json (for a future Help Center)

Scenario format the script reads (see any A*.md file):
    ## PAY-03 · title
    > 🔎 كلمات البحث: word, word
    - **القسم:** PAY — ... · **الحالة:** ✅
    - 🗣️ **S-PAY-03-1 · عميل · أول تواصل:** «...»
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PLAYBOOKS = sorted(ROOT.glob("A[1-9]_*.md"))
CATEGORY_NAMES = {
    "ORD": "إدارة الطلبات",
    "SPC": "الطلبات الخاصة والتسعير",
    "PAY": "المدفوعات والتحصيل",
    "DLV": "المندوبين والتوصيل",
    "REF": "الإلغاء والاسترداد",
    "PRM": "العروض والخصومات",
    "CS": "خدمة العملاء والشكاوى",
    "FIN": "العمليات المالية",
}
AUDIENCE_ORDER = ["عميل", "متجر", "مندوب", "داخلي"]

HEAD = re.compile(r"^## ((?:ORD|SPC|PAY|DLV|REF|PRM|CS|FIN)-\d{2}) · (.+)$")
KEYWORDS = re.compile(r"^> 🔎 كلمات البحث: (.+)$")
STATUS = re.compile(r"\*\*الحالة:\*\* (.+)$")
SCRIPT = re.compile(r"^- 🗣️ \*\*(S-[A-Z]+-\d{2}-\d+) · ([^·]+?) · (.+?):\*\* (.+)$")


def add_anchors(path: Path) -> None:
    lines = path.read_text(encoding="utf-8").split("\n")
    out: list[str] = []
    for i, line in enumerate(lines):
        m = HEAD.match(line)
        if m:
            anchor = f'<a id="{m.group(1).lower()}"></a>'
            if not (out and out[-1] == anchor):
                out.append(anchor)
        out.append(line)
    new = "\n".join(out)
    if new != path.read_text(encoding="utf-8"):
        path.write_text(new, encoding="utf-8")


def parse() -> list[dict]:
    scenarios: list[dict] = []
    for path in PLAYBOOKS:
        current: dict | None = None
        for line in path.read_text(encoding="utf-8").split("\n"):
            m = HEAD.match(line)
            if m:
                current = {
                    "id": m.group(1),
                    "title": m.group(2).strip(),
                    "category": m.group(1).split("-")[0],
                    "file": path.name,
                    "keywords": "",
                    "status": "",
                    "scripts": [],
                }
                scenarios.append(current)
                continue
            if current is None:
                continue
            k = KEYWORDS.match(line)
            if k:
                current["keywords"] = k.group(1).strip()
            s = STATUS.search(line)
            if s and not current["status"]:
                current["status"] = s.group(1).strip()
            sc = SCRIPT.match(line)
            if sc:
                current["scripts"].append(
                    {"id": sc.group(1), "audience": sc.group(2).strip(), "variant": sc.group(3).strip(), "text": sc.group(4).strip()}
                )
    return scenarios


def link(s: dict) -> str:
    return f"[{s['id']}]({s['file']}#{s['id'].lower()})"


def build_index(scenarios: list[dict]) -> str:
    out = [
        "# B — الفهرس السريع",
        "",
        "> **ملف متولّد أوتوماتيك** من ملفات A بـ `python3 docs/operations-kb/build_index.py` — ماتعدّلوش بإيدك.",
        "> دوّر بـ Ctrl+F (أو ⌘F) بأي كلمة: «تحويل ناقص»، «العميل مش بيرد»، «UNDER_REVIEW»…",
        "",
        f"**عدد السيناريوهات:** {len(scenarios)}",
        "",
    ]
    for cat, name in CATEGORY_NAMES.items():
        rows = [s for s in scenarios if s["category"] == cat]
        if not rows:
            continue
        out += [f"## {cat} — {name} ({len(rows)})", "", "| الرقم | السيناريو | الحالة | كلمات البحث |", "|---|---|---|---|"]
        for s in rows:
            out.append(f"| {link(s)} | {s['title']} | {s['status']} | {s['keywords']} |")
        out.append("")
    return "\n".join(out)


def build_scripts(scenarios: list[dict]) -> str:
    total = sum(len(s["scripts"]) for s in scenarios)
    out = [
        "# C — مكتبة الكلام الجاهز",
        "",
        "> **ملف متولّد أوتوماتيك** من ملفات A بـ `python3 docs/operations-kb/build_index.py` — ماتعدّلوش بإيدك.",
        "> غيّر اللي بين الأقواس: [Customer Name] [Order Number] [Store Name] [Driver Name] [Amount] [Expected Time] [Reason].",
        "> ⚠️ ماتوعدش بفلوس ولا معاد ولا تعويض غير اللي السيستم سجّله. «اتسجّل» ≠ «اتحوّل».",
        "",
        f"**عدد الجمل:** {total}",
        "",
    ]
    for audience in AUDIENCE_ORDER:
        rows = [(s, sc) for s in scenarios for sc in s["scripts"] if sc["audience"] == audience]
        if not rows:
            continue
        out += [f"## {audience} ({len(rows)})", ""]
        last_cat = None
        for s, sc in rows:
            if s["category"] != last_cat:
                out += [f"### {s['category']} — {CATEGORY_NAMES[s['category']]}", ""]
                last_cat = s["category"]
            out.append(f"- **{sc['id']}** · {sc['variant']} · ({link(s)} {s['title']})")
            out.append(f"  > {sc['text']}")
        out.append("")
    return "\n".join(out)


def main() -> int:
    check = "--check" in sys.argv
    if not check:
        for p in PLAYBOOKS:
            add_anchors(p)
    scenarios = parse()
    ids = [s["id"] for s in scenarios]
    dupes = {i for i in ids if ids.count(i) > 1}
    if dupes:
        print(f"duplicate scenario ids: {sorted(dupes)}", file=sys.stderr)
        return 1
    script_ids = [sc["id"] for s in scenarios for sc in s["scripts"]]
    sdupes = {i for i in script_ids if script_ids.count(i) > 1}
    if sdupes:
        print(f"duplicate script ids: {sorted(sdupes)}", file=sys.stderr)
        return 1
    files = {ROOT / "B_QUICK_INDEX.md": build_index(scenarios) + "\n", ROOT / "C_SCRIPTS_LIBRARY.md": build_scripts(scenarios) + "\n"}
    if check:
        stale = [p.name for p, body in files.items() if not p.exists() or p.read_text(encoding="utf-8") != body]
        if stale:
            print(f"out of date: {stale} — run build_index.py", file=sys.stderr)
            return 1
        return 0
    for p, body in files.items():
        p.write_text(body, encoding="utf-8")
    if "--json" in sys.argv:
        (ROOT / "kb.json").write_text(json.dumps(scenarios, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{len(scenarios)} scenarios, {len(script_ids)} scripts")
    return 0


if __name__ == "__main__":
    sys.exit(main())
