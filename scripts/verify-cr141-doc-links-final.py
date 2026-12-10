"""核对CR-141现行专属文档与共享索引中的本轮链接，不代验全仓历史。"""
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote, urlsplit
import json
import re

ROOT = Path(__file__).resolve().parents[1]
docs = []
for folder in ("PRD", "LLD", "DB", "Test", "UI/文档"):
    docs.extend((ROOT / "docs" / folder).glob("*CR*141*.md"))
scoped = [ROOT / "docs/README.md", ROOT / "docs/需求汇总.md"]
for folder in ("Plan/Story", "Plan/Feature", "Plan/Epic"):
    scoped.extend(
        path for path in (ROOT / "docs" / folder).glob("*.md")
        if "CR-141" in path.read_text(encoding="utf-8-sig")
    )
docs = list(dict.fromkeys(docs))
errors, checked, anchors_checked = [], 0, 0


def heading_ids(path):
    ids, counts = set(), {}
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        match = re.match(r"^#{1,6}\s+(.+?)\s*#*\s*$", line)
        if not match:
            continue
        title = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", match.group(1))
        title = re.sub(r"<[^>]+>", "", title).replace("`", "")
        title = re.sub(r"[^\w\s-]", "", title.lower()).replace(" ", "-")
        count = counts.get(title, 0)
        counts[title] = count + 1
        ids.add(title if count == 0 else f"{title}-{count}")
    return ids


def inspect(path, restricted=False):
    global checked, anchors_checked
    text = path.read_text(encoding="utf-8-sig")
    for match in re.finditer(r"\[[^\]\n]*\]\(([^)]+)\)", text):
        target = match.group(1).strip().strip("<>")
        if restricted and not re.search(r"CR-?141", target, re.I):
            continue
        parsed = urlsplit(target)
        if parsed.scheme or target.startswith("//"):
            continue
        local = unquote(parsed.path)
        destination = (path.parent / local).resolve() if local else path
        checked += 1
        detail = {"source": str(path.relative_to(ROOT)).replace("\\", "/"),
                  "line": text.count("\n", 0, match.start()) + 1, "target": target}
        if not destination.exists():
            errors.append({**detail, "reason": "文件目标不存在"})
        elif parsed.fragment and destination.suffix == ".md":
            anchors_checked += 1
            if unquote(parsed.fragment) not in heading_ids(destination):
                errors.append({**detail, "reason": "Markdown标题锚点不存在"})


for path in docs:
    inspect(path)
for path in scoped:
    inspect(path, restricted=True)

record = {
    "checkedAt": datetime.now().astimezone().isoformat(),
    "scope": "CR141专属Markdown全文及README/需求汇总/相关Plan文档中指向CR141的链接；不代表全仓历史、外部URL或浏览器验收",
    "documents": len(docs), "scopedDocuments": len(scoped),
    "links": checked, "markdownAnchors": anchors_checked, "errors": errors,
}
output = ROOT / "docs/Test/cr141-final-doc-links.json"
output.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(json.dumps(record, ensure_ascii=False, indent=2))
raise SystemExit(bool(errors))
