(function () {
  "use strict";

  const { SearchIndex, brandKey, importedDocument, markdown, excerpt, normalize } = MedQCLibrary;
  const byId = id => document.getElementById(id);
  const catalog = JSON.parse(byId("dataset").textContent);
  const items = catalog.documents.slice();
  let index = new SearchIndex(items);
  const sections = ["全部", "法规", "标准共识", "设备资料", "排障参考"];
  const state = { category: "", query: "", brand: "", kind: "", selected: "", visible: 25, pdfOnly: false };
  const form = byId("search-form");
  const search = byId("search");
  const detail = byId("detail");
  const dialog = byId("import-dialog");
  const importForm = byId("import-form");
  let noticeTimer = 0;

  function element(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function action(text, cls, listener) {
    const button = element("button", cls, text);
    button.type = "button";
    button.addEventListener("click", listener);
    return button;
  }

  function httpsLink(text, target, cls) {
    let url;
    try {
      url = new URL(target);
      if (url.protocol !== "https:" || url.username || url.password) throw new Error("invalid URL");
    } catch {
      return element("span", cls, text);
    }
    const anchor = element("a", cls, text);
    anchor.href = url.toString();
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    return anchor;
  }

  function pdfLink(record, page, label) {
    const anchor = element("a", "outline-button", label);
    anchor.href = record.path + "#page=" + (page || 1);
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    return anchor;
  }

  function pageLabel(page) {
    return "PDF 第 " + page + " 页";
  }

  function renderPdf(record, hit) {
    const section = element("section", "reading");
    const content = element("div", "pdf-transcript");
    const anchors = element("div", "detail-tools");
    const jump = element("form", "page-jump");
    const number = element("input");
    number.type = "number";
    number.min = "1";
    number.max = String(record.pdf_pages);
    number.required = true;
    number.setAttribute("aria-label", "PDF 页码");
    const jumpButton = element("button", "outline-button", "跳转");
    jumpButton.type = "submit";
    jump.append(number, jumpButton);
    const controls = element("div", "page-controls");
    const currentPage = element("span", "page-position");
    const previous = action("上一页", "outline-button", () => showPage(Number(number.value) - 1));
    const following = action("下一页", "outline-button", () => showPage(Number(number.value) + 1));
    controls.append(previous, currentPage, following, jump);
    jump.addEventListener("submit", event => { event.preventDefault(); showPage(Number(number.value)); });
    const pages = new Map(record.passages.filter(passage => passage.page).map(passage => [passage.page, passage]));
    const hits = state.query ? index.search(state.query, { id: record.id, top: 5, perDocument: 5 }) : [];
    const matches = element("div", "page-matches");
    for (const match of hits.filter(candidate => candidate.page)) {
      const button = action(pageLabel(match.page), "outline-button", () => showPage(match.page));
      button.title = match.section;
      matches.append(button);
    }
    section.append(element("h3", "", "本地 PDF"), controls);
    if (matches.children.length) section.append(element("p", "detail-summary", "手册内搜索页"), matches);
    section.append(content, anchors);

    function showPage(page) {
      if (!Number.isInteger(page) || page < 1 || page > record.pdf_pages) return;
      const passage = pages.get(page);
      number.value = String(page);
      currentPage.textContent = page + " / " + record.pdf_pages;
      previous.disabled = page === 1;
      following.disabled = page === record.pdf_pages;
      anchors.replaceChildren(pdfLink(record, page, "在原始 PDF 中打开第 " + page + " 页 ↗"));
      content.dataset.pdfPage = String(page);
      if (passage) {
        content.replaceChildren(element("h4", "", passage.section),
          element("p", "detail-summary", pageLabel(page) + (passage.ocr ? " · OCR 识别，请核对图像" : " · 原文")),
          element("pre", "pdf-text", passage.text));
        anchors.append(action("复制本页证据", "outline-button", () => copyEvidence(markdown({ ...passage, document: record }))),
          action("下载本页证据", "outline-button", () => downloadEvidence(markdown({ ...passage, document: record }))));
      } else {
        content.replaceChildren(element("p", "detail-summary", pageLabel(page) + "无可检索文字，可打开原始 PDF 查看版面。"));
      }
    }

    showPage(hit.page || 1);
    return section;
  }

  function inline(target, text) {
    const pattern = /\[([^\]\n]+)]\((https:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|`([^`\n]+)`/g;
    let end = 0;
    for (const match of text.matchAll(pattern)) {
      target.append(document.createTextNode(text.slice(end, match.index)));
      if (match[1]) target.append(httpsLink(match[1], match[2]));
      else target.append(element(match[3] ? "strong" : "code", "", match[3] || match[4]));
      end = match.index + match[0].length;
    }
    target.append(document.createTextNode(text.slice(end)));
    return target;
  }

  function bodyContents(text) {
    const article = element("article");
    const lines = text.split(/\r?\n/);
    let number = 0;
    while (number < lines.length) {
      const line = lines[number].trim();
      if (line.startsWith("|") && line.endsWith("|")) {
        const wrap = element("div", "table-wrap");
        const table = element("table");
        let isHeader = true;
        while (number < lines.length && lines[number].trim().startsWith("|")) {
          const cells = lines[number++].trim().split("|").slice(1, -1);
          if (cells.every(cell => /^:?-+:?$/.test(cell.trim()))) continue;
          const row = table.insertRow();
          for (const cell of cells) row.append(inline(element(isHeader ? "th" : "td"), cell.trim()));
          isHeader = false;
        }
        wrap.append(table);
        article.append(wrap);
      } else if (/^[-*]\s+/.test(line)) {
        const list = element("ul");
        while (number < lines.length && /^[-*]\s+/.test(lines[number].trim())) {
          list.append(inline(element("li"), lines[number++].trim().replace(/^[-*]\s+/, "")));
        }
        article.append(list);
      } else {
        number++;
        if (line) article.append(inline(element("p"), line.replace(/^(?:>\s*|#{1,6}\s+)/, "")));
      }
    }
    return article;
  }

  function notice(message) {
    const region = byId("notice");
    region.textContent = message;
    region.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { region.hidden = true; }, 2500);
  }

  async function copyEvidence(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = element("textarea");
      area.setAttribute("aria-label", "证据片段，可手动复制");
      area.style.position = "fixed";
      area.style.insetInlineStart = "-10000px";
      area.value = text;
      document.body.append(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      if (!copied) {
        downloadEvidence(text);
        notice("已下载证据 Markdown。");
        return;
      }
    }
    notice("证据与出处已复制。");
  }

  function downloadEvidence(text) {
    const href = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
    const anchor = element("a");
    anchor.href = href;
    anchor.download = "MedQC-证据.md";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  function updateInventory() {
    const models = new Set(items.flatMap(doc => doc.models.map(model =>
      brandKey(doc.brands[0]) + "/" + normalize(model).replace(/[\s._/-]+/g, "")
    )));
    const local = items.filter(item => item.pdf_pages);
    byId("inventory").textContent = items.length + " 份可离线查阅的资料 · " + models.size + " 个型号或系列索引"
      + (local.length ? " · " + local.length + " 份本地原始 PDF" : " · 法规、标准、设备资料与排障参考");
    byId("pdf-filter").hidden = !local.length;
    byId("version").textContent = "MedQC · " + catalog.version;
  }

  function updateFilters() {
    const brands = new Map();
    const kinds = new Set();
    for (const item of items) {
      if (state.category && item.category !== state.category) continue;
      for (const brand of item.brands) {
        const key = brandKey(brand);
        if (!brands.has(key) || /^\p{Script=Han}/u.test(brand)) brands.set(key, brand);
      }
      kinds.add(item.kind);
    }
    byId("brand").replaceChildren(new Option("全部品牌", ""), ...[...brands]
      .sort((a, b) => a[1].localeCompare(b[1], "zh"))
      .map(([key, label]) => new Option(label, key)));
    byId("kind").replaceChildren(new Option("全部类型", ""), ...[...kinds].sort((a, b) => a.localeCompare(b, "zh"))
      .map(kind => new Option(kind, kind)));
    byId("brand").value = state.brand;
    byId("kind").value = state.kind;
    byId("brand").disabled = !brands.size;
  }

  function filterChange() {
    state.selected = "";
    state.visible = 25;
    render();
  }

  function addList(container, item, hit) {
    const row = element("li");
    const type = element("span", "result-type",
      [item.category, item.kind, hit.page ? pageLabel(hit.page) : item.pdf_pages ? "本地 PDF" : ""].filter(Boolean).join(" · "));
    if (hit.exactModel) type.append(element("strong", "", " · 型号匹配"));
    const button = action("", "result", () => {
      state.selected = item.id;
      showSelection(container, hit, true);
    });
    button.dataset.record = item.id;
    button.setAttribute("aria-current", String(item.id === state.selected));
    button.append(type, element("span", "result-title", item.title), element("small", "",
      state.query ? (hit.page && hit.section !== "正文" ? hit.section : excerpt(hit)) : item.summary));
    row.append(button);
    container.append(row);
  }

  function showSelection(container, hit, moveFocus) {
    for (const button of container.querySelectorAll(".result")) {
      button.setAttribute("aria-current", String(button.dataset.record === state.selected));
    }
    renderDetail(hit);
    if (moveFocus) {
      detail.focus({ preventScroll: true });
      if (matchMedia("(max-width: 790px)").matches) detail.scrollIntoView({ block: "start" });
    }
  }

  function openRelated(documentId) {
    const record = index.byId.get(documentId);
    state.query = "";
    state.category = record.category;
    state.brand = "";
    state.kind = "";
    state.pdfOnly = false;
    byId("pdf-only").checked = false;
    state.selected = documentId;
    state.visible = 25;
    search.value = "";
    updateFilters();
    render();
    detail.focus({ preventScroll: true });
  }

  function renderText(record, hit) {
    const reading = element("section", "reading");
    reading.append(element("h3", "", record.passages.length > 1 ? "章节与证据" : "资料正文"));
    for (const passage of record.passages) {
      const box = element("details");
      box.open = passage.id === hit.id || record.passages.length === 1;
      box.append(element("summary", "", passage.section), bodyContents(passage.text));
      const button = action("复制此段", "outline-button", () => copyEvidence(markdown({ ...passage, document: record })));
      box.append(button);
      reading.append(box);
    }
    return reading;
  }

  function renderDetail(hit) {
    if (!hit) {
      detail.replaceChildren(element("p", "detail-summary", "可尝试缩短设备型号或标准号，或切换资料分类。"));
      return;
    }
    const record = hit.document;
    const meta = element("dl", "metadata");
    const metadata = [
      ["发布机构", record.issuer], ["适用地区", record.region], ["文档语言", record.language], ["日期", record.date],
      ["修订或软件版本", record.version], ["内容范围", record.content_scope], ["来源状态", record.status]
    ];
    for (const [key, value] of metadata) {
      if (value) meta.append(element("dt", "", key), element("dd", "", value));
    }
    const tools = element("div", "detail-tools");
    if (record.source_url) tools.append(httpsLink("打开原始来源 ↗", record.source_url, "outline-button"));
    const evidenceText = () => markdown({ ...hit, document: record });
    const hasPdf = record.pdf_pages && /^manuals\/local-[a-f0-9]{24}\.pdf$/.test(record.path);
    if (!hasPdf) tools.append(action("复制证据", "outline-button", () => copyEvidence(evidenceText())),
      action("下载证据", "outline-button", () => downloadEvidence(evidenceText())));
    const children = [element("div", "detail-type", [record.category, record.kind, record.id].join(" · ")),
      element("h2", "", record.title), element("p", "detail-summary", record.summary), meta];
    if (record.models.length) {
      const models = element("div", "model-list");
      for (const model of record.models) models.append(element("span", "model-token", model));
      children.push(models);
    }
    children.push(tools);

    children.push(hasPdf ? renderPdf(record, hit) : renderText(record, hit));

    const related = index.related(record.id, 6);
    if (related.length) {
      const section = element("section", "related");
      const list = element("ul");
      for (const link of related) {
        const row = element("li");
        const button = action(link.document.title, "", () => openRelated(link.document.id));
        button.append(element("small", "", link.relation));
        row.append(button);
        list.append(row);
      }
      section.append(element("h3", "", "关联资料"), list);
      children.push(section);
    }
    if (record.sources?.length > 1 || (!record.source_url && record.sources?.length)) {
      const section = element("section", "sources");
      const list = element("ul");
      for (const source of record.sources) {
        const li = element("li");
        li.append(httpsLink(source.title + " ↗", source.url));
        list.append(li);
      }
      section.append(element("h3", "", "来源链接"), list);
      children.push(section);
    }
    detail.replaceChildren(...children);
  }

  function render() {
    for (const button of byId("categories").querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.value === state.category));
    }
    const filters = { top: Math.max(25, items.length), category: state.category, brand: state.brand, kind: state.kind, pdfOnly: state.pdfOnly };
    const scope = index.queryScope(state.query, filters);
    const warning = index.scopeNotice(state.query, scope);
    byId("scope-warning").textContent = warning;
    byId("scope-warning").hidden = !warning;
    const hits = index.search(state.query, { ...filters, scope });
    const selected = hits.find(hit => hit.document.id === state.selected) ||
      (state.selected && !state.query ? index.search("", { ...filters, id: state.selected })[0] : undefined) || hits[0];
    state.selected = selected?.document.id || "";
    const container = byId("results");
    container.replaceChildren();
    for (const hit of hits.slice(0, state.visible)) addList(container, hit.document, hit);
    if (selected && !hits.slice(0, state.visible).includes(selected)) addList(container, selected.document, selected);
    byId("result-count").textContent = hits.length + (hits.length === 5000 ? "+ 条可查看" : " 条记录");
    byId("empty").hidden = hits.length !== 0;
    byId("show-more").hidden = hits.length <= state.visible;
    renderDetail(selected);
  }

  function doSearch(text) {
    state.query = text.trim();
    search.value = state.query;
    filterChange();
  }

  for (const category of sections) {
    const button = action(category, "", () => {
      state.category = button.value;
      state.brand = "";
      state.kind = "";
      updateFilters();
      filterChange();
    });
    button.value = category === "全部" ? "" : category;
    byId("categories").append(button);
  }

  form.addEventListener("submit", event => { event.preventDefault(); doSearch(search.value); });
  search.addEventListener("input", () => {
    if (!search.value && state.query) doSearch("");
  });
  byId("samples").addEventListener("click", event => {
    const button = event.target.closest("button[data-query]");
    if (button) {
      state.category = state.brand = state.kind = "";
      updateFilters();
      doSearch(button.dataset.query);
    }
  });
  byId("brand").addEventListener("change", event => { state.brand = event.target.value; filterChange(); });
  byId("kind").addEventListener("change", event => { state.kind = event.target.value; filterChange(); });
  byId("pdf-only").addEventListener("change", event => { state.pdfOnly = event.target.checked; filterChange(); });
  byId("reset").addEventListener("click", () => {
    state.pdfOnly = false;
    byId("pdf-only").checked = false;
    state.category = state.brand = state.kind = "";
    updateFilters();
    doSearch("");
    search.focus();
  });
  byId("show-more").addEventListener("click", () => { state.visible += 25; render(); });
  document.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !dialog.open) {
      event.preventDefault();
      search.focus();
      search.select();
    }
  });
  byId("shortcut").textContent = /Mac|iPhone|iPad/i.test(navigator.platform) ? "⌘ K" : "Ctrl K";

  byId("import-open").addEventListener("click", () => { byId("import-error").textContent = ""; dialog.showModal(); });
  byId("import-close").addEventListener("click", () => dialog.close());
  byId("file-input").addEventListener("change", async event => {
    if (!event.target.files.length) return;
    const file = event.target.files[0];
    try {
      if (!/\.(txt|md|markdown)$/i.test(file.name)) throw new Error("请选择 .txt 或 .md 文件。");
      if (file.size > 1200000) throw new Error("单次导入上限为 30 万字，请分批处理。");
      importForm.elements.text.value = await file.text();
      if (!importForm.elements.title.value) importForm.elements.title.value = file.name.replace(/\.[^.]+$/, "").slice(0, 180);
    } catch (error) {
      byId("import-error").textContent = error.message;
    }
  });
  importForm.addEventListener("submit", event => {
    event.preventDefault();
    try {
      const record = importedDocument(Object.fromEntries(new FormData(importForm)));
      items.unshift(record);
      index = new SearchIndex(items);
      updateInventory();
      dialog.close();
      importForm.reset();
      openRelated(record.id);
      notice("本地资料已导入当前页面。");
    } catch (error) {
      byId("import-error").textContent = error.message;
    }
  });

  updateInventory();
  updateFilters();
  state.selected = "REG-002";
  render();
})();
