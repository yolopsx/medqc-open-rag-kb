(function (root, factory) {
  const library = factory();
  if (typeof module === "object" && module.exports) module.exports = library;
  else root.MedQCLibrary = library;
})(globalThis, function () {
  "use strict";

  const BRAND_NAMES = {
    "迈瑞": "mindray", "德尔格": "drager", "dräger": "drager", "飞利浦": "philips",
    "西门子": "siemens", "西门子医疗": "siemens", "siemens healthineers": "siemens",
    "通用电气": "ge", "ge healthcare": "ge", "ge医疗": "ge", "联影": "united imaging",
    "联影医疗": "united imaging", "佳能医疗": "canon", "canon medical": "canon",
    "哈美顿": "hamilton", "汉密尔顿": "hamilton", "hamilton medical": "hamilton",
    "洁定": "getinge", "捷迈": "zimmer biomet", "捷迈邦美": "zimmer biomet",
    "日本光电": "nihon kohden", "理邦": "edan", "科曼": "comen",
    "贝朗": "b. braun", "费森尤斯卡比": "fresenius kabi", "美敦力": "medtronic",
    "卓尔": "zoll", "史赛克": "stryker", "stryker / physio-control": "stryker",
    "physio-control": "stryker", "罗氏": "roche", "雅培": "abbott", "韦尔奇艾伦": "welch allyn",
    "canon medical systems": "canon", "富士": "fujifilm healthcare", "fujifilm": "fujifilm healthcare",
    "sonosite": "fujifilm sonosite",
    "philips respironics": "philips", "飞利浦伟康": "philips",
    "费森尤斯": "fresenius medical care", "fresenius": "fresenius medical care",
    "鱼跃": "yuwell", "三诺": "sinocare"
  };
  const WORDS_TO_IGNORE = new Set("医疗 医用 器械 设备 管理 资料 相关 官方 公开 什么 哪些 如何 怎么 可以 能否 请问 这个 那个 应该 介绍 情况 是否 哪个 哪种 有关 有没有 用于 要求 有什么 说明 document manual product device guide".split(" "));
  const TECHNICAL_TERMS = new Set("spo2 fio2 co2 etco2 o2 h2o h2o2 n2o n2 v0.1 v0.2 v1 v2 510k".split(" "));

  const SECTION_TERMS = [
    [/报警|告警/, "alarm alarms"], [/电池|续航/, "battery batteries"], [/供电|电源/, "power supply"],
    [/清洁|消毒/, "cleaning disinfection"], [/再处理/, "reprocessing"], [/灭菌/, "sterilization"],
    [/预操作|操作前|使用前|开机自检/, "preoperational preoperational-check pre-use pre-use-check checkout 使用前的检查 操作前检查"],
    [/系统自检|自检/, "self-test self-tests"], [/功能检查|性能检查/, "functional performance inspection"],
    [/保养|预防性维护|定期维护/, "preventive maintenance"], [/故障排查|故障诊断/, "troubleshooting fault"],
    [/校准|校正/, "calibration calibrate"], [/充电/, "charging recharge"],
    [/安装/, "installation setup"], [/更换/, "replacement replacing"], [/技术规格|规格参数/, "specifications"],
    [/存放|存储/, "storage"], [/滤网|过滤器/, "filter filters"], [/保险丝/, "fuse fuses"],
    [/血氧/, "spo2 oximetry"], [/电极/, "electrode electrodes pads"], [/探头/, "probe transducer"],
    [/报警音|声音/, "audio audible sound"], [/锁屏/, "screen lock"]
  ];

  function normalize(text) {
    return String(text || "").normalize("NFKC").toLowerCase()
      .replace(/[‐‑‒–—−]/g, "-").replace(/\s+/g, " ").trim();
  }

  function tokens(text) {
    const out = [];
    for (const match of normalize(text).matchAll(/[\p{Script=Han}]+|[a-z][a-z0-9]*(?:[./_-][a-z0-9]+)*|\d+(?:[.-]\d+)*/gu)) {
      const word = match[0];
      if (/^\p{Script=Han}/u.test(word)) {
        const chars = Array.from(word);
        for (let start = 0; start + 1 < chars.length; start++) {
          const pair = chars.slice(start, start + 2).join("");
          if (!WORDS_TO_IGNORE.has(pair)) out.push(pair);
        }
        if (chars.length === 1) out.push(word);
      } else if (word.length > 1 && !WORDS_TO_IGNORE.has(word)) {
        out.push(word);
        if (/[a-z].*\d|\d.*[a-z]/.test(word)) {
          const compact = word.replace(/[._/-]/g, "");
          if (compact !== word) out.push(compact);
        }
      }
    }
    return out;
  }

  function matchesPhrase(text, phrase) {
    if (!phrase) return false;
    const escaped = phrase.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
    const prefix = /^[a-z0-9]/.test(phrase) ? "(^|[^a-z0-9])" : "";
    const suffix = /[a-z0-9]$/.test(phrase) ? "($|[^a-z0-9])" : "";
    return new RegExp(prefix + escaped + suffix, "u").test(text);
  }

  const modelKey = value => normalize(value).replace(/[\s._/-]+/g, "");
  function shortModel(value) {
    const parts = normalize(value).split(/[^a-z0-9]+/);
    const last = parts.at(-1);
    return parts.length > 1 && /^[a-z]+\d[a-z0-9]*$/.test(last) ? last : "";
  }
  const brandKey = value => {
    const cleaned = normalize(value);
    return BRAND_NAMES[cleaned] || cleaned;
  };

  function excerpt(hit) {
    const paragraph = hit.text.replace(/^[-*|#>\s]+/, "").replace(/\*\*/g, "")
      .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1").replace(/\s+/g, " ").trim();
    return paragraph.length > 122 ? paragraph.slice(0, 122) + "…" : paragraph;
  }

  function applies(document, filters) {
    return (!filters.category || document.category === filters.category)
      && (!filters.brand || document.brands.some(brand => brandKey(brand) === brandKey(filters.brand)))
      && (!filters.kind || document.kind === filters.kind)
      && (!filters.pdfOnly || document.pdf_pages)
      && (!filters.id || document.id === filters.id);
  }

  class SearchIndex {
    constructor(documents) {
      this.documents = documents;
      this.byId = new Map();
      this.postings = new Map();
      this.passages = [];
      this.modelForms = new Map();
      this.longModels = new Map();
      this.brandForms = new Map(Object.entries(BRAND_NAMES));
      this.names = new Map();
      let wordCount = 0;
      for (const document of documents) {
        this.byId.set(document.id, document);
        for (const brand of document.brands) this.brandForms.set(normalize(brand), brandKey(brand));
        for (const model of document.models) {
          const name = normalize(model);
          const short = shortModel(name);
          if (short) for (const brand of document.brands) {
            const key = brandKey(brand) + "/" + short;
            if (!this.longModels.has(key)) this.longModels.set(key, new Set());
            this.longModels.get(key).add(modelKey(model));
          }
          for (const form of [name, short]) {
            if (!form) continue;
            if (form.length < 3 && !/^[a-z]\d$/.test(form)) continue;
            if (!this.modelForms.has(form)) this.modelForms.set(form, new Map());
            this.modelForms.get(form).set(modelKey(model), model);
          }
        }
        const metadata = [document.title, ...document.models, ...document.brands, ...document.aliases, ...document.tags];
        this.names.set(document.id, metadata.map(normalize).filter(Boolean));
        const metadataTokens = tokens(metadata.join(" "));
        const titleTokens = tokens([document.title, ...document.models, ...document.aliases].join(" "));
        document.passages.forEach((passage, position) => {
          const heading = tokens(passage.section);
          const important = passage.page ? heading : titleTokens.concat(heading);
          const allTerms = important.concat(important,
            passage.page ? (position === 0 ? metadataTokens : []) : metadataTokens, tokens(passage.text));
          const frequencies = new Map();
          for (const term of allTerms) frequencies.set(term, (frequencies.get(term) || 0) + 1);
          for (const [term, tf] of frequencies) {
            if (!this.postings.has(term)) this.postings.set(term, []);
            this.postings.get(term).push(this.passages.length, tf);
          }
          wordCount += allTerms.length;
          this.passages.push({ ...passage, document, length: allTerms.length });
        });
      }
      this.average = wordCount / Math.max(1, this.passages.length);
    }

    modelIdentity(model, brand) {
      const key = modelKey(model);
      const long = this.longModels.get(brandKey(brand) + "/" + normalize(model));
      return long?.size === 1 ? long.values().next().value : key;
    }

    queryScope(query, filters = {}) {
      const normalized = normalize(query);
      const compact = normalized.replace(/([a-z])[-\s]+(?=\d)/g, "$1");
      const brandMatches = [...this.brandForms].filter(([name]) => matchesPhrase(normalized, name));
      const brands = new Set(brandMatches.map(([, key]) => key));
      if (filters.brand) brands.add(brandKey(filters.brand));
      const forms = [...this.modelForms.keys()].sort((a, b) => b.length - a.length)
        .filter(model => matchesPhrase(normalized, model) || matchesPhrase(compact, modelKey(model)));
      const modelNames = new Map(forms.filter((form, i) => !forms.slice(0, i).some(previous => matchesPhrase(previous, form)))
        .flatMap(form => {
          const alternatives = [...this.modelForms.get(form)];
          const exact = alternatives.filter(([, model]) => normalize(model) === form);
          return exact.length ? exact : alternatives;
        }));
      const unknown = [...new Set(normalized.match(/\b[a-z][a-z0-9.-]*\d[a-z0-9.-]*\b/g) || [])]
        .filter(value => !TECHNICAL_TERMS.has(value) && !/^(gb|wst|yy|jjg|jjf|iso|iec)\W?\d/.test(value)
          && !forms.some(form => matchesPhrase(form, value) || modelKey(form) === modelKey(value)));
      const names = new Set(modelNames.keys());
      const modelMatches = (doc, model) => names.has(modelKey(model)) ||
        doc.brands.some(brand => [...modelNames.values()].some(name =>
          this.modelIdentity(name, brand) === this.modelIdentity(model, brand)));
      const modelDocuments = this.documents.filter(doc => doc.models.some(model => modelMatches(doc, model)));
      const conflict = Boolean(brands.size && modelDocuments.length
        && !modelDocuments.some(doc => doc.brands.some(brand => brands.has(brandKey(brand)))));
      const allowedModels = modelDocuments.filter(doc => !brands.size || doc.brands.some(brand => brands.has(brandKey(brand))))
        .flatMap(doc => doc.models.filter(model => modelMatches(doc, model)));
      const materialOnly = Boolean((modelNames.size || unknown.length) &&
        /手册|说明书|彩页|白皮书|service manual|brochure|instructions for use|\bifu\b/.test(normalized) &&
        !/法规|监管|标准|召回|配置许可|采购制度/.test(normalized));
      const identityWords = new Set([...forms, ...brandMatches.map(([name]) => name)].flatMap(tokens));
      return { models: [...new Set(allowedModels)], brands, keys: new Set(allowedModels.map(modelKey)), unknown, conflict, materialOnly, identityWords };
    }

    queryModels(query) { return this.queryScope(query).models; }

    scopeNotice(query, scope) {
      if (scope.conflict) return "品牌与型号记录不一致。请核对铭牌上的品牌、完整型号和资料版本。";
      if (scope.unknown.length) return "本库未确认这些型号：" + scope.unknown.map(value => value.toUpperCase()).join("、") + "。请核对完整型号。";
      if (/维修手册|service manual/.test(normalize(query)) && scope.keys.size && !this.documents.some(doc =>
        doc.kind === "维修手册" && doc.models.some(model => scope.keys.has(modelKey(model))) &&
        (!scope.brands.size || doc.brands.some(brand => scope.brands.has(brandKey(brand))))
      )) return "本库暂无该型号的维修手册。下方显示现有资料类型和出处。";
      return "";
    }

    search(query, options = {}) {
      const text = normalize(query).slice(0, 500);
      const top = Math.max(1, Math.min(Number(options.top) || 12, 5000));
      const perDocument = Math.max(1, Number(options.perDocument) || 1);
      if (!text) {
        return this.documents.filter(document => applies(document, options)).slice(0, top)
          .map(document => ({ ...document.passages[0], document, score: 0, exactModel: false }));
      }
      const scope = options.scope || this.queryScope(text, options);
      if (scope.conflict) return [];
      const exactDocuments = new Map();
      const asksForService = /维修手册|service manual/.test(text);
      for (const doc of this.documents) {
        if (!applies(doc, options)) continue;
        if (scope.materialOnly && !options.category && doc.category !== "设备资料") continue;
        const exactModel = doc.models.some(model => scope.keys.has(modelKey(model)));
        if (doc.category === "设备资料") {
          if (scope.brands.size && !doc.brands.some(brand => scope.brands.has(brandKey(brand)))) continue;
          if ((scope.keys.size || scope.unknown.length) && !exactModel) continue;
        }
        const documentBoost = asksForService && doc.kind === "维修手册" ? 16 : 0;
        const exact = this.names.get(doc.id).some(name => name.length >= 3 && matchesPhrase(text, name));
        exactDocuments.set(doc.id, { exact, exactModel, documentBoost });
      }
      const scores = new Map();
      const expandedWords = SECTION_TERMS.filter(([pattern]) => pattern.test(text)).map(([, words]) => words).join(" ");
      const expanded = new Set(tokens(expandedWords));
      const textTokens = new Set(tokens(text));
      const sectionWords = new Set([...textTokens, ...expanded]);
      const formWords = new Set(tokens("维修手册 操作手册 使用手册 说明书 service manual instructions for use"));
      const headingWords = new Set([...sectionWords].filter(word => !scope.identityWords?.has(word) && !formWords.has(word)));
      for (const token of sectionWords) {
        const occurrences = this.postings.get(token);
        if (!occurrences) continue;
        const documentFrequency = occurrences.length / 2;
        const idf = Math.log(1 + (this.passages.length - documentFrequency + 0.5) / (documentFrequency + 0.5));
        for (let i = 0; i < occurrences.length; i += 2) {
          const id = occurrences[i];
          const tf = occurrences[i + 1];
          const passage = this.passages[id];
          if (!exactDocuments.has(passage.document.id) ||
              (!passage.page && !textTokens.has(token)) ||
              (passage.page && expanded.size && !headingWords.has(token))) continue;
          const ratio = passage.length / Math.max(1, this.average);
          const score = idf * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * ratio));
          scores.set(id, (scores.get(id) || 0) + score);
        }
      }
      const ranked = [];
      for (let id = 0; id < this.passages.length; id++) {
        const passage = this.passages[id];
        const doc = passage.document;
        if (!exactDocuments.has(doc.id)) continue;
        const { exact, exactModel, documentBoost } = exactDocuments.get(doc.id);
        if (!scores.has(id) && !exact && !exactModel) continue;
        if (options.exactModelOnly && !exactModel) continue;
        const sectionMatch = normalize(passage.section).includes(text);
        const pageBoost = passage.page && exactModel ? 18 : 0;
        const handbookBoost = pageBoost && /操作手册|使用说明书|维修手册/.test(doc.kind) ? 8 : 0;
        const headingHits = passage.page ? [...new Set(tokens(passage.section))].filter(term => headingWords.has(term)).length : 0;
        const score = (scores.get(id) || 0) + (sectionMatch ? 8 : 0) + (exact ? 8 : 0) + (exactModel ? 32 : 0)
          + pageBoost + handbookBoost + documentBoost + Math.min(headingHits, 5) * 4;
        ranked.push({ ...passage, score, exactModel });
      }
      ranked.sort((a, b) => b.score - a.score || (a.page || 0) - (b.page || 0) || a.id.localeCompare(b.id));
      const counts = new Map();
      return ranked.filter(hit => {
        const id = hit.document.id;
        const count = counts.get(id) || 0;
        counts.set(id, count + 1);
        return count < perDocument;
      }).slice(0, top);
    }

    related(id, top = 7) {
      const anchor = this.byId.get(id);
      if (!anchor) return [];
      const brands = new Set(anchor.brands.map(brandKey));
      const tags = new Set(anchor.tags.map(normalize).filter(tag => !WORDS_TO_IGNORE.has(tag)));
      const results = [];
      for (const document of this.documents) {
        if (document.id === id) continue;
        const commonBrands = document.brands.filter(brand => brands.has(brandKey(brand)));
        const sameBrand = commonBrands.length > 0;
        const model = document.models.find(name => commonBrands.some(brand => anchor.models.some(model =>
          this.modelIdentity(name, brand) === this.modelIdentity(model, brand))));
        const terms = document.tags.filter(tag => tags.has(normalize(tag)));
        if (!model && !terms.length) continue;
        const relation = model ? "同品牌同型号 · " + model : "同主题 · " + terms.slice(0, 2).join(" / ");
        results.push({ document, relation, score: (model ? 30 : 0) + (sameBrand ? 1 : 0) + terms.length * 3 });
      }
      return results.sort((a, b) => b.score - a.score || a.document.title.localeCompare(b.document.title, "zh"))
        .slice(0, top);
    }
  }

  function cite(hit) {
    const { document, section, text, id } = hit;
    return {
      id, document_id: document.id, title: document.title, section, text,
      source_url: document.source_url, sources: document.sources || [], issuer: document.issuer, date: document.date,
      status: document.status, category: document.category, kind: document.kind, models: document.models,
      region: document.region, language: document.language || "", version: document.version || "", content_scope: document.content_scope, path: document.path || "",
      ...(hit.page ? { page: hit.page, local_pdf: (document.local_pdf_url || document.path) + "#page=" + hit.page,
        ...(hit.ocr ? { ocr: true } : {}) } : {}),
      ...(hit.score === undefined ? {} : { score: +hit.score.toFixed(3) }),
      ...(hit.via ? { via: hit.via } : {})
    };
  }

  function markdown(hit) {
    const evidence = hit.document ? cite(hit) : hit;
    const ref = evidence.source_url || evidence.path || evidence.issuer;
    const scope = [evidence.issuer, evidence.region, evidence.language, evidence.version, evidence.date, evidence.content_scope].filter(Boolean).join(" · ");
    return [
      "### " + evidence.title + " · " + evidence.section,
      "[来源: " + evidence.document_id + " § " + evidence.section + "]",
      scope, evidence.page ? "PDF 第 " + evidence.page + " 页" + (evidence.ocr ? " · OCR 识别" : "") : undefined,
      evidence.local_pdf, ref, "", evidence.text
    ].filter(value => value !== undefined).join("\n");
  }

  function importedDocument(entry) {
    const title = String(entry.title || "").trim().slice(0, 180);
    const text = String(entry.text || "").trim();
    if (!title || !text || text.length > 300000) throw new Error("请填写标题并导入不超过 30 万字的文本。");
    const list = value => String(value || "").split(/[,，、]/).map(item => item.trim()).filter(Boolean).slice(0, 12);
    const brands = list(entry.brand);
    const models = list(entry.model);
    if (!brands.length || !models.length) throw new Error("请填写设备品牌和准确型号，以关联对应资料。");
    const id = entry.id || "local-" + Date.now().toString(36);
    const passages = [];
    let section = "正文";
    let buffer = [];
    let length = 0;
    const addPassage = () => {
      const text = buffer.join("\n").trim();
      if (text) passages.push({ id: id + ":" + (passages.length + 1), section, text });
      buffer = [];
      length = 0;
    };
    for (const line of text.split(/\r?\n/)) {
      const heading = line.match(/^#{1,6}\s+(.+)$/);
      if (heading) {
        addPassage();
        section = heading[1].trim().slice(0, 120);
        continue;
      }
      for (let start = 0; start < Math.max(1, line.length); start += 1400) {
        const part = line.slice(start, start + 1400);
        if (length + part.length > 1600) addPassage();
        buffer.push(part);
        length += part.length + 1;
      }
    }
    addPassage();
    if (!passages.length) throw new Error("文本中没有可检索的正文。");
    return {
      id, title, summary: "本机导入 · " + brands.join(" / ") + " " + models.join(" / "),
      category: "设备资料", kind: entry.kind || "本地手册", issuer: brands.join(" / "),
      source_url: "", region: entry.region || "", date: entry.date || "",
      status: "本地导入", content_scope: "本地文件正文",
      brands, models, aliases: [], tags: list(entry.tags), passages
    };
  }

  return { SearchIndex, importedDocument, cite, markdown, excerpt, tokens, brandKey, normalize };
});
