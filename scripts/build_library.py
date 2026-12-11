#!/usr/bin/env python3
"""从公开 Markdown 和来源目录生成便携检索数据与单文件界面。"""

from __future__ import annotations

import argparse
import json
import re
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit

from validate_kb import Fail, ROOT, iter_chunks, parse_frontmatter


CATEGORIES = ("法规", "标准共识", "设备资料", "排障参考")
ARRAY_FIELDS = ("brands", "models", "aliases", "tags")
BASE_TOPICS = {
    "REG-001": ("医疗器械", "停用", "不良事件", "紧急替代", "设备管理"),
    "REG-002": ("电气安全", "周期性检测", "修理后测试", "保护接地", "设备管理"),
    "REG-003": ("医院评审", "设备管理", "配置许可", "设备采购"),
    "REG-004": ("人工智能", "设备管理", "数据安全"),
    "REG-005": ("设备采购", "配置许可", "大型医用设备", "集中采购"),
    "FT-VEN": ("呼吸机", "生命支持", "电气安全"),
    "FT-MON": ("监护仪", "血氧", "生命支持", "电气安全"),
    "FT-DEF": ("除颤仪", "AED", "急救", "电气安全"),
    "FT-ANE": ("麻醉机", "生命支持", "电气安全"),
    "FT-INF": ("输液泵", "注射泵", "生命支持", "电气安全"),
    "FT-ESU": ("高频电刀", "电外科", "电气安全"),
}
BASE_SOURCE = {
    "REG-001": ("国家卫生健康委员会", "2021-01-12"),
    "REG-002": ("国家卫生健康委员会、国家药品监督管理局", ""),
    "REG-003": ("国家卫生健康委员会", "2025-05-29"),
    "REG-004": ("国家卫生健康委员会办公厅等", ""),
    "REG-005": ("国家卫生健康委、国家中医药局、国家疾控局", "2026-05-20"),
}
PRIVATE = re.compile(r"[\u4e00-\u9fff]{2,12}省第一人民医院|/(?:Users|home)/[^\s/]+/|sk-[A-Za-z0-9]{16,}|\b1[3-9]\d{9}\b|\b\d{17}[\dXx]\b")
MARKDOWN_URL = re.compile(r"\[([^]\n]+)]\((https://[^\s)]+)\)")


def check_url(value: str, where: str) -> str:
    parts = urlsplit(value)
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password:
        raise Fail(f"{where}: 需要公开 HTTPS 来源")
    return value


def built_in_documents() -> list[dict]:
    paths = sorted((ROOT / "01_regulations").glob("*.md")) + sorted((ROOT / "02_fault_trees").glob("*.md"))
    chunks: dict[str, list[dict]] = {}
    for doc_id, section, text in iter_chunks():
        passages = chunks.setdefault(doc_id, [])
        passages.append({
            "id": f"{doc_id}:{len(passages) + 1}",
            "section": section.rsplit(" › ", 1)[-1],
            "text": text,
        })

    documents = []
    for path in paths:
        relative = path.relative_to(ROOT).as_posix()
        fm, title, body = parse_frontmatter(path.read_text(encoding="utf-8"), relative)
        doc_id = fm["doc_id"]
        if not title or doc_id not in chunks:
            raise Fail(f"{relative}: 标题或可检索的章节正文缺失")
        regulation = doc_id in BASE_SOURCE
        source_pairs = MARKDOWN_URL.findall(body)
        issuer, published = BASE_SOURCE.get(doc_id, ("medqc-open-rag-kb", ""))
        documents.append({
            "id": doc_id,
            "title": title,
            "category": "法规" if regulation else "排障参考",
            "kind": "法规与标准速查" if regulation else "通用工程排障",
            "issuer": issuer,
            "summary": fm["standard_ref"],
            "source_url": source_pairs[0][1] if regulation and source_pairs else "",
            "sources": [{"title": label, "url": url} for label, url in dict.fromkeys(source_pairs)],
            "date": published,
            "region": "中国" if regulation else "",
            "status": "速查摘要" if regulation else "通用指引",
            "content_scope": "法规速查摘要" if regulation else "通用离机排障参考",
            "path": relative,
            "brands": [],
            "models": [],
            "aliases": [doc_id, fm["device_type"]],
            "tags": list(BASE_TOPICS.get(doc_id, (fm["device_type"],))),
            "passages": chunks[doc_id],
        })
    return documents


def catalog_document(record: dict, file: Path) -> dict:
    if not isinstance(record, dict):
        raise Fail(f"{file.name}: 记录必须为对象")
    doc_id = record.get("id", "")
    where = f"{file.name}/{doc_id}"
    if not isinstance(doc_id, str) or not re.fullmatch(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)+", doc_id):
        raise Fail(f"{where}: ID 应为英文小写短横线格式")
    for field in ("title", "kind", "issuer", "source_url", "summary", "status", "region"):
        if not isinstance(record.get(field), str) or not record[field].strip():
            raise Fail(f"{where}: {field} 缺失")
    if record.get("category") not in CATEGORIES:
        raise Fail(f"{where}: 未知分类 {record.get('category')!r}")
    check_url(record["source_url"], where)
    published = record.get("date") or ""
    if published:
        if not isinstance(published, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", published):
            raise Fail(f"{where}: 日期应为 YYYY-MM-DD 或留空")
        date.fromisoformat(published)
    arrays = {}
    for field in (*ARRAY_FIELDS, "body"):
        value = record.get(field)
        if not isinstance(value, list) or not all(isinstance(item, str) and item.strip() for item in value):
            raise Fail(f"{where}: {field} 应为文本数组")
        arrays[field] = list(dict.fromkeys(item.strip() for item in value))
    if record["category"] == "设备资料" and not arrays["brands"]:
        raise Fail(f"{where}: 厂商资料需要品牌")
    if record["category"] == "设备资料" and record["kind"] != "资料入口" and not arrays["models"]:
        raise Fail(f"{where}: 具体厂商资料需要明确型号")
    if not arrays["body"]:
        raise Fail(f"{where}: 需要可离线阅读的摘要正文")
    scope = "厂商公开资料摘要" if record["category"] == "设备资料" else "来源摘要"
    sources = [{"title": "原始来源", "url": record["source_url"]}]
    for link in record.get("sources", []):
        sources.append({"title": str(link["title"]), "url": check_url(link["url"], where)})
    content = "\n\n".join(arrays.pop("body"))
    return {
        **{key: record[key] for key in ("id", "title", "category", "kind", "issuer", "source_url", "summary", "status", "region")},
        **arrays,
        "date": published,
        "sources": sources,
        "content_scope": scope,
        "passages": [{"id": f"{doc_id}:1", "section": scope, "text": content}],
    }


def build_documents() -> list[dict]:
    documents = built_in_documents()
    for path in sorted((ROOT / "catalog").glob("*.json")):
        records = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(records, list):
            raise Fail(f"{path.name}: 需要 JSON 数组")
        documents.extend(catalog_document(entry, path) for entry in records)
    seen = set()
    for doc in documents:
        if doc["id"] in seen:
            raise Fail(f"重复来源 ID: {doc['id']}")
        seen.add(doc["id"])
        searchable = json.dumps(doc, ensure_ascii=False)
        searchable = re.sub(r"https://[^ \")\]]+", "", searchable)
        if PRIVATE.search(searchable):
            raise Fail(f"{doc['id']}: 检测到可能的院内或个人标识")
    return documents


def render_html(data: dict) -> str:
    embedded = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c").replace(">", r"\u003e").replace("&", r"\u0026")
    template = (ROOT / "web" / "shell.html").read_text(encoding="utf-8")
    replacements = {
        "{{STYLES}}": ROOT / "web" / "site.css",
        "{{SEARCH}}": ROOT / "core" / "search.js",
        "{{APP}}": ROOT / "web" / "app.js",
    }
    template = re.sub(r"\{\{(STYLES|SEARCH|APP|DATA)\}\}", lambda match: (
        embedded if match[0] == "{{DATA}}" else replacements[match[0]].read_text(encoding="utf-8")
    ), template)
    return template


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="校验索引与 HTML 是否与源文件一致")
    args = parser.parse_args()
    documents = build_documents()
    data = {"schema": 1, "version": "v0.1", "documents": documents}
    compact = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    outputs = {ROOT / "data" / "library.json": compact + "\n", ROOT / "index.html": render_html(data)}
    for path, value in outputs.items():
        if args.check:
            if not path.is_file() or path.read_text(encoding="utf-8") != value:
                raise Fail(f"{path.name} 与源文件不一致，请运行 scripts/build_library.py")
        else:
            path.write_text(value, encoding="utf-8")
    print(f"{len(documents)} 份记录，{sum(len(doc['passages']) for doc in documents)} 个片段。")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (Fail, KeyError, TypeError, ValueError) as error:
        raise SystemExit(str(error)) from error
