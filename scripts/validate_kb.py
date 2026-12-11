#!/usr/bin/env python3
"""medqc-open-rag-kb 校验与离线检索演示（仅标准库）。

用法：
  python3 scripts/validate_kb.py                 # 全量校验，任一失败非零退出
  python3 scripts/validate_kb.py --query "呼吸机 氧电池 漂移" --top 5
  python3 scripts/validate_kb.py --query "呼吸机 氧电池 漂移" --context
"""
from __future__ import annotations

import argparse
import math
import re
import sys
from collections import Counter
from contextlib import redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
KB_DIRS = ["01_regulations", "02_fault_trees", "03_prompts"]   # 参与 Frontmatter/禁用词校验
RETRIEVABLE_DIRS = ["01_regulations", "02_fault_trees"]           # 提示词文件不进入检索索引，避免示例句被当作知识返回
REQUIRED_FM = ["doc_id", "category", "device_type", "standard_ref", "version", "verification_note"]
FORBIDDEN_WORDS = ["尸体", "法医"]
PRIVATE_PATTERNS = [
    (r"(?:人民医院|中心医院|附属医院|妇幼保健院)", "疑似真实医院名称"),
    (r"\b1[3-9]\d{9}\b", "疑似手机号"),
    (r"\b\d{17}[\dXx]\b", "疑似身份证号"),
    (r"sk-[A-Za-z0-9]{16,}", "疑似 API Key"),
]


class Fail(Exception):
    pass


def parse_frontmatter(text: str, rel: str) -> tuple[dict, str, str]:
    """返回 (frontmatter, 标题行, 正文)。"""
    if not text.startswith("---\n"):
        raise Fail(f"{rel}: 缺少 YAML Frontmatter")
    end = text.find("\n---\n", 4)
    if end < 0:
        raise Fail(f"{rel}: Frontmatter 未闭合")
    fm_text = text[4:end]
    body = text[end + 5:]
    fm: dict[str, str] = {}
    for line in fm_text.splitlines():
        if ":" not in line:
            continue
        key, _, val = line.partition(":")
        fm[key.strip()] = val.strip()
    title = next((l[2:].strip() for l in body.splitlines() if l.startswith("# ")), "")
    return fm, title, body


def iter_chunks():
    """按标题切片：排障树按三级标题（单条），其余按二级标题。返回 (doc_id, section, text)。"""
    for d in RETRIEVABLE_DIRS:
        for p in sorted((ROOT / d).glob("*.md")):
            text = p.read_text(encoding="utf-8")
            try:
                fm, _, body = parse_frontmatter(text, str(p.relative_to(ROOT)))
            except Fail:
                continue
            doc_id = fm.get("doc_id", "")
            level = 3 if d == "02_fault_trees" else 2
            section = ""
            parent = ""
            buf: list[str] = []
            for line in body.splitlines():
                is_parent = level == 3 and line.startswith("## ")
                is_section = line.startswith("#" * level + " ")
                if not (is_parent or is_section):
                    if section:
                        buf.append(line)
                    continue
                content = "\n".join(buf).strip()
                if section and content:
                    yield doc_id, section, content
                buf = []
                if is_parent:
                    parent = line[3:].strip()
                    section = ""
                else:
                    title = line[level + 1:].strip()
                    section = f"{parent} › {title}" if (level == 3 and parent) else title
            content = "\n".join(buf).strip()
            if section and content:
                yield doc_id, section, content


def validate() -> dict:
    errors: list[str] = []
    stats: Counter = Counter()
    fm_by_doc: dict[str, dict] = {}
    for d in KB_DIRS:
        for p in sorted((ROOT / d).glob("*.md")):
            rel = str(p.relative_to(ROOT))
            text = p.read_text(encoding="utf-8")
            try:
                fm, _, _ = parse_frontmatter(text, rel)
            except Fail as e:
                errors.append(str(e))
                continue
            missing = [k for k in REQUIRED_FM if not fm.get(k)]
            if missing:
                errors.append(f"{rel}: Frontmatter 缺字段 {missing}")
            for w in FORBIDDEN_WORDS:
                if w in text:
                    errors.append(f"{rel}: 含禁用词“{w}”")
            for pat, label in PRIVATE_PATTERNS:
                if re.search(pat, text):
                    errors.append(f"{rel}: {label}")
            if "WS/T 654" in text and "0.2" in text:
                if "2 类医疗场所" not in text or "辅助等电位" not in text:
                    errors.append(f"{rel}: 出现 WS/T 654 与 0.2 Ω，但未限定为 2 类医疗场所设施辅助等电位联结")
            if fm.get("doc_id"):
                if fm["doc_id"] in fm_by_doc:
                    errors.append(f"{rel}: doc_id 重复 {fm['doc_id']}")
                fm_by_doc[fm["doc_id"]] = fm
            stats["docs"] += 1

    chunks = list(iter_chunks())
    stats["chunks"] = len(chunks)
    fault_entries = 0
    for p in sorted((ROOT / "02_fault_trees").glob("*.md")):
        fault_entries += len(re.findall(r"^### FT-[A-Z]+-\d{2} ", p.read_text(encoding="utf-8"), re.M))
    stats["fault_entries"] = fault_entries

    if fault_entries < 70:
        errors.append(f"排障条目 {fault_entries} < 70")
    for cid in ["FT-VEN", "FT-MON", "FT-DEF", "FT-ANE", "FT-INF", "FT-ESU", "REG-001", "REG-002", "REG-003", "REG-004", "REG-005"]:
        if cid not in fm_by_doc:
            errors.append(f"缺少文档 {cid}")

    if errors:
        print("VALIDATION FAILED")
        for e in errors:
            print("  ✗", e)
        return {"ok": False, "stats": dict(stats), "errors": errors}
    print("VALIDATION PASSED")
    for k in ["docs", "chunks", "fault_entries"]:
        print(f"  {k}: {stats[k]}")
    print("  forbidden_word_scan: 0 hits")
    print("  wst654_scope_check: passed")
    print("  privacy_scan: 0 hits")
    return {"ok": True, "stats": dict(stats), "errors": []}


STOP = set("的 了 和 与 及 或 是 在 对 怎么 什么 哪个 哪些 如何 应该 可以 需要 请问 给出 进行 可能 原因 处理 排查 故障 报警 要求 标准 多少 时间 时候 用 能 吗 呢 我 你 他 它 这个 那个 一个 没有 不会 还 还是 并且 但是 因为 所以 如果 之后 之前 以及 等 中 上 下 内 外 时 人 么 怎样 哪 处 该 会 要 把 被 让 从 到 为 以 有 就 都 也 很 更 最 不 没 把 进行 根据 通过".split())


def tokenize(s: str) -> list[str]:
    tokens = re.findall(r"[A-Za-z][A-Za-z0-9/\-]*[A-Za-z0-9]|\d+(?:\.\d+)?|[\u4e00-\u9fff]", s)
    out: list[str] = []
    for t in tokens:
        if re.fullmatch(r"[\u4e00-\u9fff]", t):
            if t in STOP:
                continue
            out.append(t)
        else:
            out.append(t.lower())
    for m in re.finditer(r"[\u4e00-\u9fff]{2,6}", s):
        out.append(m.group())
    return out


class Index:
    def __init__(self, chunks):
        self.chunks = chunks
        self.docs_tokens = [tokenize(f"{doc_id} {sec} {text}") for doc_id, sec, text in chunks]
        self.df: Counter = Counter()
        for toks in self.docs_tokens:
            self.df.update(set(toks))
        self.n = len(chunks)
        self.tfidf = []
        for toks in self.docs_tokens:
            tf = Counter(toks)
            total = max(1, len(toks))
            vec = {t: (tf[t] / total) * math.log((self.n + 1) / (self.df[t] + 1)) + 1 for t in tf}
            self.tfidf.append(vec)

    def search(self, query: str, top: int = 5, doc_filter: str | None = None):
        q = Counter(tokenize(query))
        scores = []
        for i, vec in enumerate(self.tfidf):
            if doc_filter and self.chunks[i][0] != doc_filter:
                continue
            s = sum(w * vec.get(t, 0) for t, w in q.items())
            if s > 0:
                scores.append((s, i))
        scores.sort(key=lambda x: (-x[0], x[1]))
        return [(s, self.chunks[i]) for s, i in scores[:top]]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--query")
    ap.add_argument("--top", type=int, default=5)
    ap.add_argument("--context", action="store_true", help="输出带来源的完整片段和问题，供复制至对话")
    ap.add_argument("--skip-validate", action="store_true")
    args = ap.parse_args()
    if args.query is not None and not args.query.strip():
        ap.error("--query 需要非空的问题")
    if args.top < 1:
        ap.error("--top 必须大于 0")
    if args.context and not args.query:
        ap.error("--context 需要 --query")

    if not args.skip_validate:
        if args.context:
            with redirect_stdout(sys.stderr):
                res = validate()
        else:
            res = validate()
        if not res["ok"]:
            return 1

    index = Index(list(iter_chunks()))
    if args.query:
        hits = index.search(args.query, top=args.top)
        if args.context:
            print("【检索片段】")
            if not hits:
                print("（没有命中）")
            for _, (doc_id, section, content) in hits:
                heading = section.rsplit(" › ", 1)[-1]
                print(f"\n[来源: {doc_id} § {heading}]\n{content}")
            print(f"\n【问题】\n{args.query}")
            return 0
        print(f"\nSEARCH: {args.query!r}")
        for rank, (s, (doc_id, sec, text)) in enumerate(hits, 1):
            first = text.splitlines()[0]
            print(f"  {rank}. [{s:.2f}] [来源: {doc_id} § {sec}] {first[:60]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
