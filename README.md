# 医疗器械知识库 · MedQC

面向医工同行的离线资料库，汇集医疗器械法规、标准与行业共识、厂商资料和通用排障参考。按**品牌、完整型号、标准号或关键词**找到摘要和来源。导入有权使用的 PDF 后，可以从型号直接查到手册的章节、原文、物理页码和相应原始 PDF。

## 下载后怎么用

1. 解压，**双击打开 [index.html](index.html)**。HTML 包含资料和检索代码，可单独复制到没有网络的电脑。
2. 输入设备型号或法规编号，例如「迈瑞 SV300」「IntelliVue MX750」「WS/T 654」。通过分类、品牌和资料类型进一步筛选。
3. 点开结果看型号、地区和资料范围。关联资料会标明「同品牌同型号」或「同主题」。联网时可以打开原始来源。
4. 想查手册原文时，在[厂商 PDF 官方来源清单](docs/PDF-SOURCES.md)按型号和版本选取原件。把自己有权使用的 PDF 批量导入，之后双击生成的本地库网页即可离线查原文。TXT、Markdown 及粘贴正文也可从网页临时导入。

网页无需安装程序、注册账号或接模型。正文和搜索可以离线使用，官方原始链接由发布机构或厂商托管。库内厂商记录附原创摘要，全文授权未明确的手册和彩页通过来源链接查阅。说明书、维修手册、彩页与政务数据库入口按类型区分；按型号查询时仍需核对地区、选配与软件版本。

## 知识范围

| 目录 | 内容 |
| --- | --- |
| [法规](catalog/law.json)、[补充法规](catalog/law_more.json) | 医疗器械监管、注册备案、生产经营、不良事件、配置许可与采购制度，以及少量明确标注地区的国际法规 |
| [标准](catalog/standards.json)、[机构指南](catalog/consensus.json)、[中文专家共识](catalog/consensus_cn.json) | 电气安全、计量、设备管理、质控、WHO 技术指南和原刊专家共识 |
| [厂商资料](catalog/) | 影像、监护除颤、呼吸麻醉、输注、检验、灭菌、电外科、放疗等官方资料。产品、手册和资料目录各自保留来源及可核验型号 |
| [法规速查](01_regulations/) 与 [排障参考](02_fault_trees/) | 医工常见制度问题及六类设备的通用离机核对 |

来源库是持续增补的公开资料快照。厂商官网展示的机型和配置不等同于对应地区的注册与供应信息。法规、标准和共识分别使用各自的证据口径。设备真实检修、患者处置与恢复使用遵循原厂手册与本机构授权。

## 用自己的 AI 或 Agent

- **网页里直接复制。** 打开一份资料，复制证据或下载 Markdown，连同问题交给自己的 AI。可附上[问答指引](03_prompts/strict_rag_system_prompt.md)。
- **导入既有知识库。** [data/library.json](data/library.json) 提供带原始来源、地区、型号和章节的结构化记录。可用自己的索引程序读取；CLI 可以把检索结果导出为 Markdown。
- **直接接 Agent。** 装有 Node.js 22 或以上时，使用标准输入输出 MCP 或命令行 JSON。工具只读，默认本地关键词检索，不调用模型。

```bash
node scripts/kb.js search "迈瑞 SV300 操作手册" --top 5
node scripts/kb.js search "医疗器械停用与报告" --format markdown
node scripts/kb.js get crit-mindray-sv300-manual
```

常见客户端可将以下配置加入其 MCP 设置。把脚本路径改成解压后的实际绝对路径；如果客户端启动时找不到 Node，请填写 Node 可执行文件的绝对路径。

```json
{
  "mcpServers": {
    "medqc": {
      "command": "node",
      "args": ["/你的目录/medqc-open-rag-kb/scripts/kb.js", "mcp"]
    }
  }
}
```

## 本地 PDF 批量导入

把有权使用的 PDF 放入仓库外的目录，按 `品牌/型号/文件.pdf` 排列。多型号、来源和版本需要精确对应时，可以用 JSON 清单填写。一家公司同型号的不同地区或软件版本应各自标记。

批量导入需要 Python 3.10+ 和 Poppler 的 `pdfinfo`、`pdftotext`。可选安装 PyMuPDF 以读取 PDF 内置目录。使用 `--ocr chi_sim+eng` 时还需要 `pdftoppm`、Tesseract 和对应语言数据，生成的 OCR 文字会在页面中标出。

```bash
python3 scripts/import_manuals.py --directory "/本地原始手册" --output "/本地手册库"
python3 scripts/import_manuals.py --directory "/新增手册" --output "/本地手册库" --append
```

也可以传入 `--manifest "/本地原始手册/manifest.json"`。每条记录填写相对于清单的 `file`、`title`、`brand`、`models` 和 `kind`。下例使用虚构设备名称。

```json
[
  {
    "file": "原始文件/操作手册.pdf",
    "title": "设备 AB-100 操作手册",
    "brand": "示例品牌",
    "models": ["AB-100"],
    "kind": "manual",
    "version": "2.0",
    "region": "中国"
  }
]
```

`kind` 支持 `manual`、`service_manual`、`ifu`、`brochure`、`technical`、`guide` 和 `addendum`。还可填写公开 HTTPS `url`（PDF）与 `source_page`（发布页）、`language`、`date`、`aliases` 和 `tags`。

- 双击输出目录里的 `index.html`，可以打开「仅本地 PDF」过滤，输入型号与主题。点击「在原始 PDF 中打开第 … 页」核对图表和页面排版。页码按 PDF 文件物理页计数。移动本地库时，把整个目录一起移动。
- `manual-library.json` 可供 CLI、MCP 或自行搭建的 RAG 使用。`manuals/` 保存按 SHA-256 去重的原始 PDF，`import-report.json` 记录处理结果。`--append` 会保留已入库资料，省略该选项会按本次输入重建索引。
- 扫描页和图表仍可直接打开原 PDF。整份文档或某一页无可检索文字时，页面会显示状态。相同文件的不同来源只入库一次。

```bash
export MEDQC_LOCAL_LIBRARY="/本地手册库/manual-library.json"
node scripts/kb.js search "AB-100 电池" --strategy bm25 --top 5
node scripts/kb.js get local-替换为返回的document_id --page 12
```

接 MCP 时在客户端的环境配置中设置 `MEDQC_LOCAL_LIBRARY`，用 `medqc_search` 检索，用 `medqc_get` 的 `page` 读取命中页。调用方会收到命中页的文字，涉及内部材料时请使用获准读取这些材料的本地客户端和模型。

原始 PDF、生成的全文索引和本地网页保存在仓库外。公开版随仓提供原创摘要、检索工具与 285 份厂商 PDF 的官方来源索引。转载原文请核对具体文件的授权条款。

## 可选的 SAG2 式关联检索

网页使用中文关键词索引和可核验的型号、主题关联。CLI 的 `--strategy` 和 MCP 的 `strategy` 每次可以选择 `bm25` 或 `sag2`，默认 `bm25`。SAG2 式检索先取候选，由本机 OpenAI 兼容模型服务判断证据、选择关联词并重新排序。两种模式都能读本地 PDF 页级索引。

```bash
export MEDQC_JUDGE_URL="http://127.0.0.1:11434/v1/chat/completions"
export MEDQC_JUDGE_MODEL="替换为你的本地模型名称"
node scripts/kb.js search "大型设备配置许可与乙类设备集采" --strategy sag2
```

有鉴权时通过进程环境提供 MEDQC_JUDGE_KEY；如本机服务支持关闭思考，可配置 MEDQC_JUDGE_REASONING=off。判定端点限制为本机回环地址。失败时结果会明确标记已回退到 BM25。研究和本机对比见 [SAG2 研究记录](docs/SAG2.md)。

## 共建和构建

见 [贡献指南](CONTRIBUTING.md) 与 [来源说明](docs/SOURCES.md)。使用 Python 3.10 或以上运行下列命令可重建 HTML 和 JSON 发布资源。

```bash
python3 scripts/build_library.py
python3 scripts/build_library.py --check
python3 scripts/validate_kb.py
```

代码和本库原创资料采用 [MIT 许可证](LICENSE)。外部来源所链接的独立文档保持其原有权利。
