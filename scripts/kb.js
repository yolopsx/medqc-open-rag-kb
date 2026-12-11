#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { execFileSync } = require("node:child_process");
const { parseArgs } = require("node:util");
const { pathToFileURL } = require("node:url");
const { SearchIndex, cite, importedDocument, markdown } = require("../core/search.js");
const { associate, settingsFromEnv } = require("../core/decision.js");

const version = "0.1.0";
const root = path.resolve(__dirname, "..");
const usage = [
  'node scripts/kb.js search "搜索词" [--top 8] [--format markdown] [--strategy sag2]',
  'node scripts/kb.js get <记录 ID> [--page PDF页码]',
  'node scripts/kb.js mcp',
  'node scripts/kb.js import --file <txt/md/pdf> --title <标题> --brand <品牌> --model <型号> --output <新的本地 JSON 文件>'
].join("\n");

function readJSON(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function loadIndex() {
  const builtIn = readJSON(path.join(root, "data", "library.json")).documents;
  const localFile = process.env.MEDQC_LOCAL_LIBRARY;
  if (!localFile) return new SearchIndex(builtIn);
  const local = readJSON(localFile).documents;
  if (!Array.isArray(local)) throw new Error("MEDQC_LOCAL_LIBRARY 需要由本地导入工具生成的 JSON 文件。");
  const seen = new Set(builtIn.map(doc => doc.id));
  for (const document of local) {
    if (!document?.id?.startsWith("local-") || seen.has(document.id) || !Array.isArray(document.passages) ||
        !["brands", "models", "aliases", "tags"].every(field => Array.isArray(document[field]))) {
      throw new Error("本地资料的格式或 ID 不正确。");
    }
    seen.add(document.id);
    if (document.pdf_pages && document.path === `manuals/${document.id}.pdf` && /^local-[a-f0-9]{24}$/.test(document.id)) {
      document.local_pdf_url = pathToFileURL(path.resolve(path.dirname(localFile), document.path)).href;
    }
  }
  return new SearchIndex(builtIn.concat(local));
}

async function searchLibrary(index, options) {
  const query = typeof options.query === "string" ? options.query.trim().slice(0, 500) : "";
  const top = Number(options.top ?? 8);
  const strategy = options.strategy || "bm25";
  if (!query) throw new Error("请提供待查的型号、标准号或问题。");
  if (!Number.isInteger(top) || top < 1 || top > 25) throw new Error("top 需要是 1–25 的整数。");
  if (!["bm25", "sag2"].includes(strategy)) throw new Error("strategy 应为 bm25 或 sag2。");
  const filters = { top, category: options.category || "", brand: options.brand || "" };
  filters.scope = index.queryScope(query, filters);
  const modelWarning = index.scopeNotice(query, filters.scope);
  let result;
  if (strategy === "sag2") {
    const config = settingsFromEnv();
    if (!config) throw new Error("请先配置 MEDQC_JUDGE_URL 与 MEDQC_JUDGE_MODEL，或使用 bm25。");
    result = await associate(index, query, filters, config);
  } else {
    result = {
      mode: strategy,
      hits: index.search(query, { ...filters, perDocument: 2 }),
      calls: 0
    };
  }
  const related = result.hits[0] ? index.related(result.hits[0].document.id, 5)
    .map(link => ({ id: link.document.id, title: link.document.title, relation: link.relation, source_url: link.document.source_url })) : [];
  return {
    ...result, query, exact_models: filters.scope.models, model_warning: modelWarning, hits: result.hits.map(cite), related,
    evidence_policy: "请核对型号、地区、版本与资料类型，引用 document_id、section、PDF page（若有）及出典。"
  };
}

function getDocument(index, id, page) {
  const document = index.byId.get(id);
  if (!document) throw new Error("未找到资料 " + id);
  if (page !== undefined && (!Number.isInteger(page) || page < 1 || page > (document.pdf_pages || 0))) {
    throw new Error("请填写此 PDF 的有效物理页码。");
  }
  const passages = page === undefined ? document.passages : document.passages.filter(passage => passage.page === page);
  return { ...document, ...(page === undefined ? {} : { page }),
    passages: passages.map(passage => cite({ ...passage, document })) };
}

function textResult(result) {
  return { content: [{ type: "text", text: JSON.stringify(result) }] };
}

const tools = [
  {
    name: "medqc_search", title: "检索医疗器械知识库",
    description: "检索本地医疗器械法规、标准、型号和排障资料。返回带出处的证据片段。只在已配置本地判定模型时选 sag2。",
    inputSchema: {
      type: "object", required: ["query"], additionalProperties: false,
      properties: {
        query: { type: "string", maxLength: 500 }, top: { type: "integer", minimum: 1, maximum: 25 },
        category: { type: "string", enum: ["法规", "标准共识", "设备资料", "排障参考"] },
        brand: { type: "string" }, strategy: { type: "string", enum: ["bm25", "sag2"] }
      }
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
  },
  {
    name: "medqc_get", title: "读取一份医疗器械资料",
    description: "按 document_id 读取资料，使用可选 page 读取 PDF 指定物理页。",
    inputSchema: { type: "object", required: ["id"], additionalProperties: false, properties: {
      id: { type: "string" }, page: { type: "integer", minimum: 1 }
    } },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
  }
];

async function serve(index) {
  const versions = new Set(["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]);
  function write(payload) {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\n");
  }
  async function handle(request) {
    if (request?.jsonrpc !== "2.0" || typeof request.method !== "string") {
      write({ id: request?.id ?? null, error: { code: -32600, message: "Invalid Request" } });
      return;
    }
    if (!Object.hasOwn(request, "id")) return;
    const { id, method, params = {} } = request;
    if (method === "initialize") {
      write({ id, result: {
        protocolVersion: versions.has(params.protocolVersion) ? params.protocolVersion : "2025-11-25",
        capabilities: { tools: {} }, serverInfo: { name: "medqc-open-rag-kb", version }
      } });
    } else if (method === "ping") {
      write({ id, result: {} });
    } else if (method === "tools/list") {
      write({ id, result: { tools } });
    } else if (method === "tools/call") {
      const args = params.arguments || {};
      try {
        let result;
        if (params.name === "medqc_search") result = await searchLibrary(index, args);
        else if (params.name === "medqc_get") result = getDocument(index, args.id, args.page);
        else throw new Error("未知工具 " + params.name);
        write({ id, result: textResult(result) });
      } catch (error) {
        write({ id, result: { ...textResult({ error: error.message }), isError: true } });
      }
    } else {
      write({ id, error: { code: -32601, message: "Method not found" } });
    }
  }

  const stream = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of stream) {
    if (!line.trim()) continue;
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      write({ id: null, error: { code: -32700, message: "Parse error" } });
      continue;
    }
    await handle(request);
  }
}

function importFile(args) {
  for (const name of ["file", "title", "brand", "model", "output"]) {
    if (!args[name]) throw new Error("缺少 --" + name);
  }
  const source = path.resolve(args.file);
  const extension = path.extname(source).toLowerCase();
  if (fs.statSync(source).size > 50 * 1024 * 1024) throw new Error("导入文件超过 50 MB。");
  let text;
  if (extension === ".pdf") {
    text = execFileSync("pdftotext", ["-layout", source, "-"], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 30000 });
  } else if ([".md", ".txt", ".markdown"].includes(extension)) text = fs.readFileSync(source, "utf8");
  else throw new Error("支持 TXT、Markdown、带可选文字的 PDF。");
  const record = importedDocument({ ...args, text, kind: args.kind || "本地手册" });
  fs.writeFileSync(args.output, JSON.stringify({ schema: 1, documents: [record] }, null, 2) + "\n", { encoding: "utf8", flag: "wx", mode: 0o600 });
  process.stdout.write("已写入本地资料 " + args.output + "\n");
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "--help") {
    process.stdout.write(usage + "\n");
    return;
  }
  if (cmd === "import") {
    const { values } = parseArgs({ args: rest, options: Object.fromEntries(
      ["file", "title", "brand", "model", "output", "tags", "region", "kind", "date"].map(name => [name, { type: "string" }])
    ) });
    importFile(values);
    return;
  }

  const index = loadIndex();
  if (cmd === "mcp") {
    await serve(index);
    return;
  }
  if (cmd === "get") {
    const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { page: { type: "string" } } });
    const page = values.page === undefined ? undefined : Number(values.page);
    process.stdout.write(JSON.stringify(getDocument(index, positionals[0], page), null, 2) + "\n");
    return;
  }
  if (cmd !== "search") throw new Error("未知命令。运行 --help 查看用法。");
  const { values, positionals } = parseArgs({
    args: rest, allowPositionals: true, options: Object.fromEntries(
      ["top", "strategy", "category", "brand", "format"].map(name => [name, { type: "string" }])
    )
  });
  if (values.format && !["json", "markdown"].includes(values.format)) throw new Error("format 应为 json 或 markdown。");
  const result = await searchLibrary(index, { ...values, query: positionals.join(" ") });
  if (values.format === "markdown") {
    const evidence = result.hits.map(markdown).join("\n\n");
    if (result.fallback) process.stderr.write("已回退到关键词检索：" + result.fallback + "\n");
    const warning = result.model_warning ? result.model_warning + "\n\n" : "";
    process.stdout.write(warning + (evidence || "本库未找到相关片段。") + "\n\n【问题】\n" + result.query + "\n");
  } else process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

if (require.main === module) main().catch(error => {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
});
module.exports = { searchLibrary };
