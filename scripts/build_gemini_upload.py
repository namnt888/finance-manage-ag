#!/usr/bin/env python3
"""Build the eight-file Gemini Knowledge upload set from the canonical domain skills."""

import argparse
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKILLS = ROOT / "skills"
OUTPUT = SKILLS / "finance-os-gemini-upload"
DOMAINS = {
    "transactions": "Giao dịch, ảnh chứng từ và hoàn tiền",
    "banking": "Lương, dịch vụ, batch, Auto-Pay và hũ sinh lời",
    "debt": "Thu nợ và chuyển kỳ công nợ",
    "cards": "Tư vấn thẻ và quy tắc cashback",
    "reports": "Báo cáo, đối soát, research và audit",
    "wealth": "Vàng, quỹ và tài sản",
    "testing": "Kiểm thử kết nối và quyền Live DB",
}
LINK = re.compile(r"(?<!!)\[([^\]\n]+)\]\(([^)\s]+)(\s+\"[^\"]*\")?\)")


def source_skill(path):
    text = path.read_text(encoding="utf-8")
    parts = text.split("---\n", 2)
    if len(parts) != 3 or parts[0] != "":
        raise ValueError(f"Missing frontmatter: {path}")
    match = re.search(r"^name:\s*(\S+)\s*$", parts[1], re.MULTILINE)
    if not match or match.group(1) != path.parent.name:
        raise ValueError(f"Invalid skill name: {path}")
    return match.group(1), parts[2].lstrip()


def relocate_links(text, source, destination):
    def replace(match):
        target = match.group(2)
        if target.startswith(("https://", "http://", "mailto:", "file:")):
            return match.group(0)
        path, marker, fragment = target.partition("#")
        original = (source.parent / path).resolve() if path else source.resolve()
        relative = Path(os.path.relpath(original, destination.parent)).as_posix()
        return f"[{match.group(1)}]({relative}{marker}{fragment}{match.group(3) or ''})"

    return LINK.sub(replace, text)


def build():
    master_path = SKILLS / "SKILL.md"
    master = master_path.read_text(encoding="utf-8")
    core = master.split("## 1. Core Invariants", 1)[1].split("## 3. Domain Routing Registry", 1)[0]
    core = "## 1. Core Invariants" + core
    core = core.replace("`name: yield-interest`", "`name: finance-os-banking`")
    core = core.replace("full `yield-interest` document", "`yield-interest` section in `finance-os-banking`")
    core = relocate_links(core, master_path, OUTPUT / "SKILL.md")
    files = {}
    routes = []
    for domain, description in DOMAINS.items():
        sources = sorted((SKILLS / domain).glob("*/SKILL.md"))
        if not sources:
            raise ValueError(f"No source skills for {domain}")
        bundle_name = f"finance-os-{domain}"
        destination = OUTPUT / bundle_name / "SKILL.md"
        sections = []
        names = []
        for source in sources:
            name, content = source_skill(source)
            names.append(name)
            sections.append(f"## Nghiệp vụ `{name}`\n\n{relocate_links(content, source, destination).rstrip()}\n")
        files[destination] = (
            f"---\nname: {bundle_name}\ndescription: {description}.\n---\n\n"
            f"# Finance OS — {description}\n\n"
            "Bản gộp cho Gemini Knowledge, tạo từ các skill nguồn trong repo. "
            "Áp dụng quy tắc và approval của `name: finance-os-gemini-upload`.\n\n"
            + "\n---\n\n".join(sections)
        )
        routes.append(f"| {description} | `name: {bundle_name}` | {', '.join(f'`{name}`' for name in names)} |")

    head = """---
name: finance-os-gemini-upload
description: Master router for the eight-file Finance OS Gemini upload set.
---

# Finance OS — Gemini Upload Master

Upload toàn bộ **8 file `SKILL.md`** trong folder này vào Knowledge của cùng Gem. Khi mở chat, chỉ `@` file tổng `name: finance-os-gemini-upload`.

Chọn đúng bundle theo bảng mục 3, tìm bundle theo trường `name` duy nhất và đọc subsection nghiệp vụ cần dùng; không yêu cầu user `@` từng file và không tải cả bộ nếu không cần. Tên hiển thị Gemini có thể đổi do trùng tên file; không dựa vào thứ tự upload. Link repo không tự tải nội dung: nếu bundle chưa được cấp trong Knowledge hoặc có nhiều bản mơ hồ, báo đúng bundle thiếu/mơ hồ, không bịa rằng đã đọc. Khi repo cập nhật, thay bundle tương ứng trong Knowledge và bỏ bản cũ; cập nhật repo không tự đồng bộ Gemini.

Không chạy test, cron hoặc ghi DB chỉ vì tài liệu được upload. Các quy tắc trong master áp dụng cho mọi bundle.

"""
    registry = (
        "## 3. Routing Registry\n\n"
        "| Ý định | Selector bundle | Nghiệp vụ trong bundle |\n"
        "|---|---|---|\n" + "\n".join(routes) + "\n\n"
        "Ví dụ: `/batch` → `name: finance-os-banking`, subsection `batch-transfer`; "
        "`/image-txn` → `name: finance-os-transactions`, subsection `samsung-image-to-txn`.\n"
    )
    files[OUTPUT / "SKILL.md"] = head + core.rstrip() + "\n\n---\n\n" + registry
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Fail if the upload set differs from its sources")
    args = parser.parse_args()
    files = build()
    extra = {path for path in OUTPUT.rglob("*") if path.is_file()} - set(files)
    if extra:
        raise SystemExit("Unexpected upload skills: " + ", ".join(str(p.relative_to(ROOT)) for p in sorted(extra)))
    if args.check:
        stale = [p for p, content in files.items() if not p.is_file() or p.read_text(encoding="utf-8") != content]
        if stale:
            raise SystemExit("Regenerate stale upload skills: " + ", ".join(str(p.relative_to(ROOT)) for p in stale))
    else:
        for path, content in files.items():
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")
    print(f"{len(files)} Gemini upload files; {sum(len(list((SKILLS / d).glob('*/SKILL.md'))) for d in DOMAINS)} source skills.")


if __name__ == "__main__":
    main()
