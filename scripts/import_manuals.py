#!/usr/bin/env python3
"""批量制作仓库外的离线手册库。支持品牌/型号/PDF 目录和 JSON 清单。"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import NamedTemporaryFile

from build_library import ROOT, build_documents, check_url, render_html


KINDS = {
    "manual": "操作手册", "service_manual": "维修手册", "ifu": "使用说明书",
    "brochure": "产品彩页", "technical": "技术资料",
    "guide": "快速指南", "addendum": "补充文件",
}
HEADING = re.compile(r"^\s*(\d{1,2}(?:\.\d{1,2}){1,4})[ \t]+([^\d\W][^\t]{3,86})\s*$", re.UNICODE)
LOCAL_SITE = "v0.1 · 本地手册库"
CACHE_SCHEMA = 4


def write_atomic(path: Path, value: str) -> None:
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        stream.write(value)
    temporary.replace(path)


def run(*args: str) -> str:
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          timeout=180, encoding="utf-8", errors="replace").stdout


def signature(path: Path) -> str:
    digest = sha256()
    with path.open("rb") as file:
        initial = file.read(1024)
        if b"%PDF-" not in initial:
            raise ValueError("文件头不是 PDF")
        digest.update(initial)
        while chunk := file.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def bookmarks(file: Path, page_count: int) -> dict[int, str]:
    try:
        import pymupdf
    except ImportError:
        return {}
    chapters = {}
    try:
        with pymupdf.open(file) as pdf:
            for _, title, page in pdf.get_toc():
                if 0 < page <= page_count and title.strip():
                    chapters.setdefault(page, title.strip()[:160])
    except (RuntimeError, ValueError):
        pass
    return chapters


def numbered_heading(text: str) -> str:
    for line in text.splitlines()[:20]:
        match = HEADING.fullmatch(line)
        if match and not re.search(r"\.{3,}|\s{4,}", match[2]):
            return line.strip()
    return ""


def recognize(file: Path, page: int, languages: str) -> str:
    image = subprocess.run(("pdftoppm", "-f", str(page), "-l", str(page), "-scale-to", "2100",
                            "-gray", str(file)), check=True, capture_output=True, timeout=60).stdout
    return subprocess.run(("tesseract", "stdin", "stdout", "-l", languages),
                          input=image, check=True, capture_output=True, timeout=90).stdout.decode("utf-8", errors="replace")


def extract(file: Path, languages: str) -> dict:
    info = run("pdfinfo", str(file))
    page_count = int(re.search(r"^Pages:\s+(\d+)", info, re.MULTILINE)[1])
    pages = run("pdftotext", "-layout", "-enc", "UTF-8", str(file), "-").split("\f")
    if len(pages) != page_count + 1 or pages[-1].strip():
        raise ValueError("文字分页与 PDF 页数不一致")
    outline = bookmarks(file, page_count)
    passages = []
    unreadable = []
    chapter = ""
    for page, raw in enumerate(pages[:-1], 1):
        text = "\n".join(line.rstrip() for line in raw.splitlines()).strip("\n")
        ocr = False
        if sum(character.isalnum() for character in text) < 36 and languages:
            recovered = recognize(file, page, languages).strip()
            if len(recovered) > len(text.strip()):
                text = recovered
                ocr = True
        if page in outline:
            chapter = outline[page]
        heading = "" if page in outline else numbered_heading(text)
        section = heading or chapter or "正文"
        if len(text.strip()) < 2:
            unreadable.append(page)
            continue
        passages.append({"page": page, "section": section, "text": text, **({"ocr": True} if ocr else {})})
    return {"pages": page_count, "unreadable_pages": unreadable, "passages": passages}


def entry_rows(directory: Path | None, manifest: Path | None):
    if manifest:
        rows = json.loads(manifest.read_text(encoding="utf-8"))
        if not isinstance(rows, list):
            raise ValueError("资料清单必须是 JSON 数组")
        for record in rows:
            yield manifest.parent, record, True
    if directory:
        for file in sorted(directory.rglob("*")):
            if file.is_symlink() or not file.is_file() or file.suffix.casefold() != ".pdf":
                continue
            parts = file.relative_to(directory).parts
            brand, model = parts[:2] if len(parts) >= 3 else ("", "")
            yield directory, {
                "file": file.relative_to(directory).as_posix(), "title": file.stem,
                "brand": brand, "models": [model] if model else [], "kind": "manual",
            }, False


def strings(value: list) -> list[str]:
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise ValueError("型号、别名和标签应为文本数组")
    return list(dict.fromkeys(item.strip() for item in value if item.strip()))


def load_candidate(base: Path, record: dict) -> tuple[Path, dict, str]:
    candidate = Path(record["file"])
    file = (base / candidate).resolve()
    if candidate.is_absolute() or not file.is_relative_to(base) or file.suffix.casefold() != ".pdf":
        raise ValueError("只支持清单目录内的相对 PDF 路径")
    for field in ("title", "brand"):
        if not isinstance(record.get(field), str) or not record[field].strip():
            raise ValueError("请填写资料标题和品牌，或使用品牌/型号/PDF 目录")
    models = strings(record["models"])
    if not models:
        raise ValueError("缺少明确型号")
    metadata = {
        "title": record["title"].strip(),
        "kind": KINDS[record.get("kind") or "manual"],
        "issuer": record["brand"].strip(),
        "region": str(record.get("region") or ""),
        "language": str(record.get("language") or ""),
        "version": str(record.get("version") or ""),
        "date": str(record.get("date") or ""),
        "brands": [record["brand"].strip()],
        "models": models,
        "aliases": strings(record.get("aliases") or []),
        "tags": strings(record.get("tags") or ([record["category"]] if record.get("category") else [])),
    }
    sources = {}
    for field, label in (("url", "官方 PDF"), ("source_page", "发布页面"), ("effective_url", "PDF 下载地址")):
        if value := record.get(field):
            sources.setdefault(check_url(value, label), label)
    metadata["source_url"] = next(iter(sources), "")
    metadata["sources"] = [{"title": label, "url": url} for url, label in sources.items()]
    return file, metadata, signature(file)


def build_one(output: Path, sha: str, file: Path, doc: dict, ocr: str) -> dict:
    doc_id = "local-" + sha[:24]
    relative = f"manuals/{doc_id}.pdf"
    original = output / relative
    if not original.exists():
        with NamedTemporaryFile(dir=original.parent, delete=False) as stream:
            staging = Path(stream.name)
            with file.open("rb") as source:
                shutil.copyfileobj(source, stream)
        if signature(staging) != sha:
            raise ValueError("导入期间原 PDF 发生变化")
        staging.replace(original)
    elif signature(original) != sha:
        raise ValueError("本地存档的 SHA-256 与原件不一致")
    cache = output / ".cache" / f"{doc_id}.json"
    key = [CACHE_SCHEMA, sha, ocr]
    data = json.loads(cache.read_text(encoding="utf-8")) if cache.is_file() else {}
    prior_key = data.get("key", [])
    if prior_key[:2] != key[:2] or (ocr and prior_key != key):
        data = {"key": key, **extract(original, ocr)}
        write_atomic(cache, json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    pages = data["pages"]
    missing = data["unreadable_pages"]
    passages = [{"id": f"{doc_id}:p{p['page']}", **p} for p in data["passages"]]
    return {
        **doc, "id": doc_id, "category": "设备资料", "sha256": sha,
        "status": "可离线打开原始 PDF", "path": relative, "pdf_pages": pages,
        "unreadable_pages": missing, "content_scope": "PDF 分页原文" if passages else "PDF 扫描件",
        "summary": f"原始 PDF 共 {pages} 页 · {len(passages)} 页可检索",
        "passages": passages or [{"id": f"{doc_id}:pdf", "section": "PDF 原件", "text": "此文件没有可检索的文字层。请打开本地 PDF 图像。"}],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, help="PDF 根目录，结构为 品牌/型号/文件.pdf")
    parser.add_argument("--manifest", type=Path, help="记录标题、型号、来源和相对文件路径的 JSON 数组")
    parser.add_argument("--output", type=Path, required=True, help="仓库外的离线库目录")
    parser.add_argument("--append", action="store_true", help="保留已有资料并加入本批文件")
    parser.add_argument("--ocr", metavar="LANG", default="", help="对缺文字页尝试本地 OCR，例如 chi_sim+eng")
    args = parser.parse_args()
    if not (args.manifest or args.directory):
        parser.error("至少需要 --directory 或 --manifest")
    if args.directory and not args.directory.is_dir():
        parser.error("--directory 必须指向已存在的目录")
    output = args.output.resolve()
    directory = args.directory.resolve() if args.directory else None
    if output.is_relative_to(ROOT) or (directory and (output.is_relative_to(directory) or directory.is_relative_to(output))):
        parser.error("输出需要在仓库外，并与输入目录分开")
    for program in ["pdfinfo", "pdftotext"] + (["pdftoppm", "tesseract"] if args.ocr else []):
        if not shutil.which(program):
            parser.error(f"缺少 {program}")
    for subdir in ("manuals", ".cache"):
        path = output / subdir
        if path.is_symlink():
            parser.error(f"{subdir} 不应是符号链接")
        path.mkdir(parents=True, exist_ok=True, mode=0o700)

    library = output / "manual-library.json"
    existing = json.loads(library.read_text(encoding="utf-8"))["documents"] if args.append and library.is_file() else []
    existing_by_hash = {doc["sha256"]: doc for doc in existing}
    candidates = {}
    duplicates = []
    failed = []
    manifest = args.manifest.resolve() if args.manifest else None
    for index, (base, record, from_manifest) in enumerate(entry_rows(directory, manifest), 1):
        try:
            source, metadata, sha = load_candidate(base, record)
            existing_doc = existing_by_hash.get(sha)
            if sha in candidates or (existing_doc and not (from_manifest or args.ocr)):
                duplicates.append({"entry": index, "title": metadata["title"], "sha256": sha,
                                   "official_url": metadata["source_url"]})
                continue
            if existing_doc:
                if not from_manifest:
                    metadata = {key: existing_doc.get(key, value) for key, value in metadata.items()}
                else:
                    metadata = {key: value or existing_doc.get(key, value) for key, value in metadata.items()}
            candidates[sha] = (source, metadata)
        except (OSError, KeyError, ValueError, TypeError, AttributeError) as error:
            failed.append({"entry": index, "file": record.get("file", "") if isinstance(record, dict) else "",
                           "reason": str(error)})
    with ThreadPoolExecutor(max_workers=min(6, os.cpu_count() or 1)) as workers:
        jobs = [(source, workers.submit(build_one, output, digest, source, record, args.ocr))
                for digest, (source, record) in candidates.items()]
        result = dict(existing_by_hash)
        for source, job in jobs:
            try:
                document = job.result()
                result[document["sha256"]] = document
            except (OSError, subprocess.SubprocessError, ValueError, TypeError) as error:
                failed.append({"file": source.name, "reason": str(error)})
    documents = list(result.values())
    report = {"pdfs": len(documents), "pages": sum(doc["pdf_pages"] for doc in documents),
              "text_pages": sum(doc["pdf_pages"] - len(doc["unreadable_pages"]) for doc in documents),
              "ocr_pages": sum(p.get("ocr", False) for doc in documents for p in doc["passages"]),
              "duplicates": duplicates, "failed": failed}
    write_atomic(output / "import-report.json", json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    if not documents:
        parser.exit(1, "没有可入库的 PDF，请检查 import-report.json。\n")
    write_atomic(library,
                 json.dumps({"schema": 1, "documents": documents}, ensure_ascii=False, separators=(",", ":")) + "\n")
    write_atomic(output / "index.html", render_html({
        "schema": 1, "version": LOCAL_SITE, "documents": documents + build_documents(),
    }))
    print(f"{report['pdfs']} 份原始 PDF，{report['pages']} 页，{report['text_pages']} 页可检索，"
          f"{len(duplicates)} 条重复，{len(failed)} 条失败。入口：{output / 'index.html'}")


if __name__ == "__main__":
    main()
