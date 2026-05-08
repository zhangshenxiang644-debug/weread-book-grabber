// ==UserScript==
// @name         微信读书 · 全页选书助手
// @name:en      WeRead Book Grabber Pro
// @namespace    https://greasyfork.org/users/YOUR_ID
// @version      1.1.0
// @description  一键扫描当前微信读书页面所有书籍，智能评分排序，导出精美 HTML 报告
// @description:en Scan all books on current WeRead page, smart ranking, export HTML report
// @author       YOUR_NAME
// @match        https://weread.qq.com/*
// @grant        GM_setClipboard
// @grant        GM_registerMenuCommand
// @license      MIT
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // ─── 常量 ────────────────────────────────────────────────
  const PANEL_ID   = 'wr-helper-panel';
  const STYLE_ID   = 'wr-helper-style';
  const CONCURRENCY = 2;
  const MAX_SCROLL  = 50;

  const state = {
    books: [],
    filteredBooks: [],
    mode: 'fast',
    busy: false
  };

  // ─── 工具 ────────────────────────────────────────────────
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand  = (min, max) => sleep(Math.random() * (max - min) + min);

  function escapeHtml(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function csvCell(v) {
    return '"' + String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ') + '"';
  }

  function parseCount(str) {
    if (!str) return null;
    const m = String(str).match(/([\d.]+)/);
    if (!m) return null;
    const n = Number(m[1]);
    if (str.includes('亿')) return Math.round(n * 1e8);
    if (str.includes('万')) return Math.round(n * 1e4);
    return Math.round(n);
  }

  function parsePrice(str) {
    if (!str) return null;
    if (/免费/.test(str)) return 0;
    const m = String(str).match(/([\d.]+)/);
    return m ? Number(m[1]) : null;
  }

  // ─── 状态 & 面板控制 ──────────────────────────────────────
  function setStatus(msg, isError = false) {
    const el = document.getElementById('wr-status');
    if (!el) return;
    el.textContent = msg;
    el.className = isError ? 'wr-status error' : 'wr-status';
  }

  function setBusy(busy) {
    state.busy = busy;
    ['wr-fast-btn', 'wr-full-btn', 'wr-export-btn'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.disabled = busy;
    });
  }

  // ─── 样式 ────────────────────────────────────────────────
  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = `
      #${PANEL_ID} {
        position: fixed; top: 16px; right: 16px; width: 440px;
        max-height: calc(100vh - 32px); z-index: 2147483647;
        background: #fffdf8; color: #1d2a33;
        border: 1px solid #d7ccb8; border-radius: 20px;
        box-shadow: 0 18px 60px rgba(29,42,51,.18);
        overflow: hidden;
        font: 14px/1.5 "Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
      }
      #${PANEL_ID} * { box-sizing: border-box; }
      #${PANEL_ID}.collapsed .wr-body { display: none; }

      #${PANEL_ID} .wr-head {
        display: flex; justify-content: space-between; align-items: center;
        padding: 14px 16px; gap: 10px;
        background: linear-gradient(135deg,#156f5c,#0c5a4b); color: #fff;
        cursor: move; user-select: none;
      }
      #${PANEL_ID} .wr-title   { font-size: 15px; font-weight: 700; }
      #${PANEL_ID} .wr-sub     { font-size: 11px; opacity: .85; margin-top: 2px; }
      #${PANEL_ID} .wr-mini    {
        border: 0; border-radius: 999px;
        background: rgba(255,255,255,.15); color: #fff;
        padding: 5px 10px; cursor: pointer; font-size: 12px;
      }
      #${PANEL_ID} .wr-body    { padding: 14px 16px 20px; overflow-y: auto; max-height: calc(100vh - 90px); }

      #${PANEL_ID} .wr-tip     { padding: 9px 12px; border-radius: 10px; margin-bottom: 12px; font-size: 12px; background: #f8f2e7; color: #7a5f33; }
      #${PANEL_ID} .wr-status  { padding: 9px 12px; border-radius: 10px; margin-bottom: 12px; font-size: 12px; background: #eef7f4; color: #156f5c; }
      #${PANEL_ID} .wr-status.error { background: #fbeceb; color: #ab3f38; }

      #${PANEL_ID} .wr-row     { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
      #${PANEL_ID} button, #${PANEL_ID} select, #${PANEL_ID} input {
        min-height: 34px; border-radius: 9px; border: 1px solid #d7ccb8; font: inherit; outline: none;
      }
      #${PANEL_ID} button      { background: #fff; cursor: pointer; padding: 0 12px; font-size: 13px; }
      #${PANEL_ID} .wr-primary { background: #156f5c; border-color: #156f5c; color: #fff; font-weight: 600; }
      #${PANEL_ID} button:disabled { opacity: .55; cursor: not-allowed; }
      #${PANEL_ID} .wr-input   { flex: 1; padding: 0 10px; font-size: 13px; }

      #${PANEL_ID} .wr-stats   { display: grid; grid-template-columns: repeat(3,1fr); gap: 8px; margin-bottom: 12px; }
      #${PANEL_ID} .wr-stat    { background: #f7f3ec; border-radius: 10px; padding: 9px 10px; text-align: center; }
      #${PANEL_ID} .wr-stat-lb { color: #64707b; font-size: 11px; }
      #${PANEL_ID} .wr-stat-v  { font-weight: 700; font-size: 18px; color: #156f5c; }

      #${PANEL_ID} .wr-top     { background: #f7f3ec; border-radius: 12px; padding: 12px; margin-bottom: 12px; }
      #${PANEL_ID} .wr-top h4  { margin: 0 0 8px; font-size: 13px; color: #156f5c; }
      #${PANEL_ID} .wr-top-item{ font-size: 12px; margin-bottom: 6px; line-height: 1.5; }

      #${PANEL_ID} .tw          { border: 1px solid #eadfcd; border-radius: 12px; overflow: hidden; }
      #${PANEL_ID} table        { width: 100%; border-collapse: collapse; font-size: 12px; }
      #${PANEL_ID} th, #${PANEL_ID} td { padding: 7px 8px; border-bottom: 1px solid #f0e8dc; text-align: left; vertical-align: top; }
      #${PANEL_ID} thead th     { background: #f7f3ec; position: sticky; top: 0; font-size: 11px; color: #64707b; }
      #${PANEL_ID} tbody tr:hover { background: #fffbf5; }
      #${PANEL_ID} .wr-empty    { padding: 14px; color: #999; text-align: center; }

      #${PANEL_ID} .chip        { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; }
      #${PANEL_ID} .c-top    { color: #156f5c; background: rgba(21,111,92,.12); }
      #${PANEL_ID} .c-good   { color: #8b5a16; background: rgba(208,139,50,.14); }
      #${PANEL_ID} .c-normal { color: #56616b; background: rgba(100,112,123,.12); }
      #${PANEL_ID} .wr-link     { color: #156f5c; text-decoration: none; }
      #${PANEL_ID} .wr-muted    { color: #999; font-size: 11px; }
    `;
    document.head.appendChild(s);
  }

  // ─── 面板 ────────────────────────────────────────────────
  function createPanel() {
    if (document.getElementById(PANEL_ID)) return;
    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.innerHTML = `
      <div class="wr-head" id="wr-head">
        <div>
          <div class="wr-title">📚 微信读书选书助手</div>
          <div class="wr-sub">全页抓取 · 智能排序 · 导出报告</div>
        </div>
        <button class="wr-mini" id="wr-toggle">收起</button>
      </div>
      <div class="wr-body">
        <div class="wr-tip">打开任意微信读书页面，点"快速扫描"即可。完整模式会补全评分数据，推荐使用。</div>
        <div class="wr-status" id="wr-status">点击下方按钮开始</div>
        <div class="wr-row">
          <button class="wr-primary" id="wr-fast-btn">⚡ 快速扫描</button>
          <button id="wr-full-btn">🔍 完整扫描</button>
        </div>
        <div class="wr-row">
          <button id="wr-export-btn">📄 导出 HTML 报告</button>
          <button id="wr-csv-btn">⬇ 导出 CSV</button>
          <button id="wr-copy-btn">📋 复制 TOP2</button>
        </div>
        <div class="wr-row">
          <input id="wr-search" class="wr-input" placeholder="搜书名、作者…">
          <select id="wr-sort" style="min-width:100px">
            <option value="score">综合分</option>
            <option value="recommend">推荐值</option>
            <option value="review">点评数</option>
            <option value="read">阅读人数</option>
            <option value="price">价格</option>
          </select>
        </div>
        <div class="wr-stats">
          <div class="wr-stat"><div class="wr-stat-lb">已抓书数</div><div class="wr-stat-v" id="st-total">0</div></div>
          <div class="wr-stat"><div class="wr-stat-lb">强烈推荐</div><div class="wr-stat-v" id="st-top">0</div></div>
          <div class="wr-stat"><div class="wr-stat-lb">免费书</div><div class="wr-stat-v" id="st-free">0</div></div>
        </div>
        <div class="wr-top" id="wr-top-box">
          <h4>🏆 精选 TOP2</h4>
          <div class="wr-muted">扫描后显示</div>
        </div>
        <div class="tw">
          <table>
            <thead>
              <tr><th>#</th><th>建议</th><th>书名</th><th>分</th><th>价格</th></tr>
            </thead>
            <tbody id="wr-tbody"><tr><td colspan="5" class="wr-empty">请先扫描</td></tr></tbody>
          </table>
        </div>
      </div>
    `;
    document.body.appendChild(panel);
    makeDraggable(panel, document.getElementById('wr-head'));

    document.getElementById('wr-toggle').addEventListener('click', () => {
      panel.classList.toggle('collapsed');
      document.getElementById('wr-toggle').textContent = panel.classList.contains('collapsed') ? '展开' : '收起';
    });
    document.getElementById('wr-fast-btn').addEventListener('click', () => runScan('fast'));
    document.getElementById('wr-full-btn').addEventListener('click', () => runScan('full'));
    document.getElementById('wr-export-btn').addEventListener('click', exportHtml);
    document.getElementById('wr-csv-btn').addEventListener('click', exportCsv);
    document.getElementById('wr-copy-btn').addEventListener('click', copyTop2);
    document.getElementById('wr-search').addEventListener('input', applyFilters);
    document.getElementById('wr-sort').addEventListener('change', applyFilters);
  }

  // ─── 拖拽 ────────────────────────────────────────────────
  function makeDraggable(el, handle) {
    let sx, sy, sl, st;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      const r = el.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; sl = r.left; st = r.top;
      const mv = (ev) => {
        el.style.left  = sl + ev.clientX - sx + 'px';
        el.style.top   = st + ev.clientY - sy + 'px';
        el.style.right = 'auto';
      };
      const up = () => { document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); };
      document.addEventListener('mousemove', mv);
      document.addEventListener('mouseup', up);
    });
  }

  // ─── 自动展开页面 ─────────────────────────────────────────
  async function autoExpand() {
    const getH = () => document.body.scrollHeight;
    let stable = 0, last = 0;
    for (let i = 0; i < MAX_SCROLL; i++) {
      window.scrollTo({ top: getH(), behavior: 'instant' });
      await sleep(500);
      const h = getH();
      if (h === last) { if (++stable >= 3) break; } else stable = 0;
      last = h;
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
    await sleep(400);
  }

  // ─── 采集书籍 ────────────────────────────────────────────
  function collectBooks() {
    const anchors = Array.from(document.querySelectorAll(
      'a[href*="/web/reader/"],a[href*="/web/book"],a[href*="/web/bookDetail"]'
    ));

    // 兜底：data-bookid 卡片
    if (!anchors.length) {
      document.querySelectorAll('[data-bookid],[data-book-id]').forEach((el) => {
        const id = el.dataset.bookid || el.dataset.bookId;
        if (!id) return;
        const a = document.createElement('a');
        a.href = `https://weread.qq.com/web/bookDetail/${id}`;
        anchors.push(a);
      });
    }

    const seen = new Set();
    const books = [];

    anchors.forEach((anchor) => {
      const href = anchor.href;
      if (!href || !href.includes('weread.qq.com') || seen.has(href)) return;
      seen.add(href);

      const card = anchor.closest('[class*="card"],[class*="item"],[class*="book"],li,article') || anchor;
      const lines = (card.innerText || '').trim().split(/\n+/).map(l => l.trim()).filter(Boolean);
      const title = (anchor.title || anchor.innerText || lines[0] || '').trim();
      if (!title || title.length > 60) return;

      books.push({
        title,
        detailUrl: href,
        coverUrl : (card.querySelector('img[src]') || {}).src || '',
        authorGuess  : lines[1] || '',
        priceText    : lines.find(l => /免费|¥|￥|积分|折|券/.test(l)) || '',
        categoryGuess: lines.find(l => /小说|文学|历史|商业|心理|漫画|传记|科幻|悬疑|社科|经济|哲学|教育|艺术|科技|医学/.test(l)) || '',
        rawText: lines.join(' ')
      });
    });

    return books;
  }

  // ─── 详情抓取 ────────────────────────────────────────────
  async function fetchDetail(url) {
    await rand(250, 700);
    try {
      const res  = await fetch(url, { credentials: 'include' });
      if (!res.ok) return null;
      const doc  = new DOMParser().parseFromString(await res.text(), 'text/html');
      const txt  = doc.body?.innerText || '';
      const lines = txt.split(/\n+/).map(l => l.trim()).filter(Boolean);

      let ld = {};
      try { ld = JSON.parse(doc.querySelector('script[type="application/ld+json"]')?.textContent || '{}'); } catch {}

      const find   = (kw)  => lines.find(l => l.includes(kw)) || '';
      const after  = (key) => { const i = lines.findIndex(l => l === key); return i >= 0 ? lines[i + 1] || '' : ''; };
      const getMeta = (sel) => doc.querySelector(sel)?.content?.trim() || '';

      const authorLink = Array.from(doc.querySelectorAll('a')).find(
        a => a.href.includes('author=') && a.textContent.trim()
      );

      return {
        author         : ld.author?.name || authorLink?.textContent.trim() || '',
        recommendPct   : find('推荐值').match(/([\d.]+)%/)?.[1] || '',
        reviewText     : find('人点评'),
        readText       : after('阅读'),
        wordText       : after('字数'),
        rating         : lines.find(l => /[\d.]+\s*分/.test(l))?.match(/([\d.]+)/)?.[1] || '',
        summary        : ld.description || getMeta('meta[name="description"]') || getMeta('meta[property="og:description"]') || '',
        coverUrl       : ld.image || getMeta('meta[property="og:image"]') || ''
      };
    } catch {
      return null;
    }
  }

  // ─── 并发 ────────────────────────────────────────────────
  async function mapLimit(items, limit, fn) {
    const res = new Array(items.length);
    let idx = 0;
    const worker = async () => { while (idx < items.length) { const i = idx++; res[i] = await fn(items[i], i); } };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return res;
  }

  // ─── 评分 ────────────────────────────────────────────────
  function norm(v, max) { return v && max ? Math.min(1, v / max) : 0; }

  function computeScore(b) {
    return (
      norm(Number(b.recommendPct || 0), 100) * 35 +
      norm(parseCount(b.reviewText) || 0, 50000) * 25 +
      norm(parseCount(b.readText) || 0, 1e6) * 20 +
      norm(Number(b.rating || 0), 10) * 10 +
      (b.priceValue === 0 ? 10 : b.priceText ? 3 : 0)
    );
  }

  function enrichInsights(books) {
    return books.map(b => {
      const score = Math.round(computeScore(b) * 100) / 100;
      const cls   = score >= 0.75 ? 'c-top' : score >= 0.5 ? 'c-good' : 'c-normal';
      const label = score >= 0.75 ? '强烈推荐' : score >= 0.5 ? '值得一读' : '可以看看';
      const reasons = [];
      if (Number(b.recommendPct) >= 85)       reasons.push('推荐值高');
      if ((parseCount(b.readText) || 0) >= 1e5) reasons.push('热度高');
      if ((parseCount(b.reviewText) || 0) >= 5000) reasons.push('点评多');
      if (Number(b.rating) >= 8)              reasons.push(`评分${b.rating}`);
      if (b.priceValue === 0)                 reasons.push('免费');
      if (!reasons.length)                    reasons.push('建议人工复核');
      return { ...b, score, cls, label, reasons };
    });
  }

  // ─── 过滤 & 排序 ─────────────────────────────────────────
  function applyFilters() {
    const kw   = document.getElementById('wr-search').value.trim().toLowerCase();
    const sort = document.getElementById('wr-sort').value;

    let list = state.books.filter(b => {
      const hay = [b.title, b.author, b.reasons?.join(' ')].join(' ').toLowerCase();
      return !kw || hay.includes(kw);
    });

    const sortMap = {
      score    : (a, b) => b.score - a.score,
      recommend: (a, b) => Number(b.recommendPct || 0) - Number(a.recommendPct || 0),
      review   : (a, b) => (parseCount(b.reviewText) || 0) - (parseCount(a.reviewText) || 0),
      read     : (a, b) => (parseCount(b.readText) || 0) - (parseCount(a.readText) || 0),
      price    : (a, b) => (a.priceValue ?? 999) - (b.priceValue ?? 999)
    };
    list = list.sort(sortMap[sort] || sortMap.score);
    state.filteredBooks = list;
    render();
  }

  // ─── 渲染面板 ────────────────────────────────────────────
  function render() {
    const list = state.filteredBooks;
    document.getElementById('st-total').textContent = list.length;
    document.getElementById('st-top').textContent   = list.filter(b => b.label === '强烈推荐').length;
    document.getElementById('st-free').textContent  = list.filter(b => b.priceValue === 0).length;

    const top2 = [...list].sort((a, b) => b.score - a.score).slice(0, 2);
    document.getElementById('wr-top-box').innerHTML = `<h4>🏆 精选 TOP2</h4>` +
      (top2.length
        ? top2.map((b, i) => `<div class="wr-top-item"><strong>${i + 1}. ${escapeHtml(b.title)}</strong><br><span class="wr-muted">${Math.round(b.score * 100)}分 · ${escapeHtml(b.reasons.join(' / '))}</span></div>`).join('')
        : '<div class="wr-muted">扫描后显示</div>');

    const tbody = document.getElementById('wr-tbody');
    if (!list.length) { tbody.innerHTML = '<tr><td colspan="5" class="wr-empty">无结果</td></tr>'; return; }

    tbody.innerHTML = list.map((b, i) => `
      <tr>
        <td>${i + 1}</td>
        <td><span class="chip ${b.cls}">${escapeHtml(b.label)}</span></td>
        <td>
          <a class="wr-link" href="${escapeHtml(b.detailUrl)}" target="_blank">${escapeHtml(b.title)}</a>
          <br><span class="wr-muted">${escapeHtml(b.author || b.authorGuess || '-')}</span>
        </td>
        <td><b>${Math.round(b.score * 100)}</b></td>
        <td>${escapeHtml(b.priceText || '-')}</td>
      </tr>`).join('');
  }

  // ─── 主流程 ──────────────────────────────────────────────
  async function runScan(mode) {
    if (state.busy) return;
    setBusy(true);
    state.mode = mode;
    try {
      setStatus('正在展开页面，加载所有书籍…');
      await autoExpand();

      const raw = collectBooks();
      if (!raw.length) throw new Error('未检测到书籍，请确认当前页面有书单');

      setStatus(`识别到 ${raw.length} 本${mode === 'full' ? '，正在后台补全详情数据…' : ''}`);

      let books = raw;
      if (mode === 'full') {
        books = await mapLimit(raw, CONCURRENCY, async (b, i) => {
          if (i % 10 === 0) setStatus(`补全详情 ${i}/${raw.length}…`);
          const d = await fetchDetail(b.detailUrl);
          const merged = d ? { ...b, ...d, coverUrl: b.coverUrl || d.coverUrl } : b;
          merged.priceValue = parsePrice(merged.priceText);
          return merged;
        });
      } else {
        books = raw.map(b => ({ ...b, priceValue: parsePrice(b.priceText) }));
      }

      state.books = enrichInsights(books);
      state.filteredBooks = [...state.books].sort((a, b) => b.score - a.score);
      render();
      setStatus(`✅ 完成！共 ${state.books.length} 本，点"导出 HTML 报告"查看完整结果`);
    } catch (e) {
      setStatus(e.message, true);
    } finally {
      setBusy(false);
    }
  }

  // ─── 导出 HTML ────────────────────────────────────────────
  function exportHtml() {
    if (!state.filteredBooks.length) { setStatus('请先扫描', true); return; }
    const sorted = [...state.filteredBooks].sort((a, b) => b.score - a.score);
    const time   = new Date().toLocaleString('zh-CN');
    const src    = location.href;

    const top3Cards = sorted.slice(0, 3).map((b, i) => `
      <div class="top-card">
        <div class="tc-rank">${['🥇','🥈','🥉'][i]}</div>
        ${b.coverUrl ? `<img class="tc-cover" src="${escapeHtml(b.coverUrl)}" alt="">` : '<div class="tc-cover-ph">📖</div>'}
        <div class="tc-body">
          <a href="${escapeHtml(b.detailUrl)}" target="_blank" class="tc-title">${escapeHtml(b.title)}</a>
          <div class="tc-author">${escapeHtml(b.author || b.authorGuess || '未知作者')}</div>
          <div class="tc-score">${Math.round(b.score * 100)} 分</div>
          <div class="tc-reasons">${b.reasons.map(r => `<span>${escapeHtml(r)}</span>`).join('')}</div>
          ${b.priceText ? `<div class="tc-price${b.priceValue === 0 ? ' free' : ''}">💰 ${escapeHtml(b.priceText)}</div>` : ''}
        </div>
      </div>`).join('');

    const rows = sorted.map((b, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${Math.round(b.score * 100)}</td>
        <td><a href="${escapeHtml(b.detailUrl)}" target="_blank">${escapeHtml(b.title)}</a></td>
        <td>${escapeHtml(b.author || b.authorGuess || '-')}</td>
        <td>${b.recommendPct ? b.recommendPct + '%' : '-'}</td>
        <td>${escapeHtml(b.reviewText || '-')}</td>
        <td>${escapeHtml(b.readText || '-')}</td>
        <td>${escapeHtml(b.priceText || '-')}</td>
        <td>${escapeHtml(b.wordText || '-')}</td>
        <td>${escapeHtml(b.summary ? b.summary.slice(0, 60) + (b.summary.length > 60 ? '…' : '') : '-')}</td>
      </tr>`).join('');

    const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>微信读书选书报告 · ${time}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font:15px/1.6 "Segoe UI","PingFang SC",sans-serif;background:#f4efe6;color:#1d2a33}
  a{color:#156f5c;text-decoration:none}a:hover{text-decoration:underline}
  .wrap{max-width:1200px;margin:0 auto;padding:24px 20px 60px}
  .header{background:linear-gradient(135deg,#156f5c,#0c5a4b);color:#fff;padding:32px;border-radius:20px;margin-bottom:24px}
  .header h1{font-size:26px;margin-bottom:8px}
  .header p{opacity:.85;font-size:13px}
  .header .meta{margin-top:14px;display:flex;gap:20px;flex-wrap:wrap;font-size:13px}
  .header .meta span{background:rgba(255,255,255,.15);padding:3px 12px;border-radius:999px}
  .toolbar{position:sticky;top:0;z-index:100;background:#fff;border-bottom:1px solid #e0d8cc;padding:10px 20px;display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:20px}
  .toolbar input,.toolbar select{height:34px;border:1px solid #d7ccb8;border-radius:8px;padding:0 10px;font:inherit;outline:none}
  .toolbar input{width:200px}.toolbar select{min-width:120px}
  .toolbar button{height:34px;padding:0 14px;border:none;border-radius:8px;cursor:pointer;font:inherit;font-weight:600}
  .btn-primary{background:#156f5c;color:#fff}.btn-sec{background:#f0ebe2;color:#1d2a33}
  .view-btns{margin-left:auto;display:flex;gap:6px}
  .section{background:#fff;border-radius:16px;box-shadow:0 4px 16px rgba(0,0,0,.06);padding:24px;margin-bottom:24px}
  .section h2{font-size:18px;margin-bottom:16px}
  .stats{display:flex;gap:14px;margin-bottom:24px;flex-wrap:wrap}
  .stat{background:#fff;border-radius:12px;box-shadow:0 2px 8px rgba(0,0,0,.06);padding:16px 20px;flex:1;min-width:120px}
  .stat-label{font-size:12px;color:#64707b}
  .stat-value{font-size:24px;font-weight:700;color:#156f5c;margin-top:4px}
  .top3{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:16px}
  .top-card{border:1px solid #e5ddd0;border-radius:14px;padding:16px;display:flex;gap:14px;align-items:flex-start;transition:box-shadow .2s;position:relative}
  .top-card:hover{box-shadow:0 6px 20px rgba(0,0,0,.1)}
  .tc-rank{position:absolute;top:-10px;left:-10px;font-size:22px}
  .tc-cover{width:64px;height:86px;object-fit:cover;border-radius:6px;flex-shrink:0}
  .tc-cover-ph{width:64px;height:86px;background:#f0ebe2;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:24px;flex-shrink:0}
  .tc-body{flex:1}
  .tc-title{font-size:15px;font-weight:700;display:block;margin-bottom:4px}
  .tc-author{font-size:12px;color:#64707b;margin-bottom:6px}
  .tc-score{font-size:22px;font-weight:900;color:#156f5c}
  .tc-reasons{display:flex;flex-wrap:wrap;gap:4px;margin:8px 0}
  .tc-reasons span{font-size:11px;background:#f0ebe2;padding:2px 8px;border-radius:999px;color:#64707b}
  .tc-price{font-size:12px;color:#64707b}.tc-price.free{color:#156f5c;font-weight:700}
  .card-view{display:flex;flex-direction:column;gap:12px}
  .book-card{border:1px solid #e5ddd0;border-radius:12px;padding:14px;display:flex;gap:12px;align-items:flex-start;transition:box-shadow .2s}
  .book-card:hover{box-shadow:0 4px 16px rgba(0,0,0,.08)}
  .bc-rank{font-size:16px;font-weight:900;color:#ccc;min-width:28px;text-align:center;padding-top:4px}
  .bc-cover{width:56px;height:76px;object-fit:cover;border-radius:6px;flex-shrink:0}
  .bc-cover-ph{width:56px;height:76px;background:#f0ebe2;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:20px;flex-shrink:0}
  .bc-info{flex:1}
  .bc-title{font-size:14px;font-weight:700;display:block;margin-bottom:2px}
  .bc-author{font-size:12px;color:#64707b;margin-bottom:6px}
  .bc-meta{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px}
  .bc-meta span{font-size:11px;background:#f7f3ec;padding:2px 6px;border-radius:6px;color:#64707b}
  .bc-meta .free{background:rgba(21,111,92,.1);color:#156f5c;font-weight:700}
  .bc-chip{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700}
  .bc-chip.c-top{color:#156f5c;background:rgba(21,111,92,.12)}
  .bc-chip.c-good{color:#8b5a16;background:rgba(208,139,50,.14)}
  .bc-chip.c-normal{color:#56616b;background:rgba(100,112,123,.12)}
  .bc-summary{font-size:12px;color:#64707b;margin-top:6px;line-height:1.5}
  .bc-score{font-size:24px;font-weight:900;color:#156f5c;min-width:48px;text-align:right}
  .bc-score span{font-size:11px;color:#64707b;display:block;font-weight:400}
  .table-view{display:none;overflow-x:auto}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{padding:9px 10px;border-bottom:1px solid #f0e8dc;text-align:left}
  thead th{background:#f7f4ef;position:sticky;top:60px;font-size:11px;color:#64707b;white-space:nowrap}
  tbody tr:hover{background:#fffbf5;cursor:pointer}
  @media(max-width:600px){.wrap{padding:12px 12px 40px}.header{padding:20px}.top3{grid-template-columns:1fr}.bc-score{display:none}}
</style>
</head>
<body>
<div class="wrap">
  <div class="header">
    <h1>📚 微信读书选书报告</h1>
    <p>来源：<a href="${escapeHtml(src)}" style="color:#a8e6d8" target="_blank">${escapeHtml(src)}</a></p>
    <div class="meta">
      <span>共 <b>${sorted.length}</b> 本</span>
      <span>强烈推荐：<b>${sorted.filter(b => b.label === '强烈推荐').length}</b> 本</span>
      <span>免费书：<b>${sorted.filter(b => b.priceValue === 0).length}</b> 本</span>
      <span>生成：${time}</span>
    </div>
  </div>

  <div class="stats">
    <div class="stat"><div class="stat-label">全部书籍</div><div class="stat-value">${sorted.length}</div></div>
    <div class="stat"><div class="stat-label">强烈推荐</div><div class="stat-value">${sorted.filter(b => b.label === '强烈推荐').length}</div></div>
    <div class="stat"><div class="stat-label">值得一读</div><div class="stat-value">${sorted.filter(b => b.label === '值得一读').length}</div></div>
    <div class="stat"><div class="stat-label">免费书籍</div><div class="stat-value">${sorted.filter(b => b.priceValue === 0).length}</div></div>
  </div>

  <div class="section">
    <h2>🏆 Top 3 推荐</h2>
    <div class="top3">${top3Cards}</div>
  </div>

  <div class="toolbar">
    <input type="text" id="r-search" placeholder="搜书名、作者…" oninput="filterAll()">
    <select id="r-cat" onchange="filterAll()">
      <option value="">全部分类</option>
      ${[...new Set(sorted.map(b => b.categoryGuess).filter(Boolean))].map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}
    </select>
    <select id="r-sort" onchange="filterAll()">
      <option value="score">综合分</option>
      <option value="recommend">推荐值</option>
      <option value="review">点评数</option>
      <option value="price">价格</option>
    </select>
    <button class="btn-primary" onclick="exportCsvFromReport()">⬇ 导出 CSV</button>
    <div class="view-btns">
      <button class="btn-sec" id="vbtn-card" onclick="setView('card')">卡片</button>
      <button class="btn-sec" id="vbtn-table" onclick="setView('table')">表格</button>
    </div>
  </div>

  <div class="section">
    <h2 id="r-title">📋 全部书单（${sorted.length}）</h2>
    <div class="card-view" id="r-cards"></div>
    <div class="table-view" id="r-table">
      <table>
        <thead>
          <tr><th>#</th><th>综合分</th><th>书名</th><th>作者</th><th>推荐值</th><th>点评数</th><th>阅读人数</th><th>价格</th><th>字数</th><th>简介</th></tr>
        </thead>
        <tbody id="r-tbody">${rows}</tbody>
      </table>
    </div>
  </div>
</div>

<script>
const DATA = ${JSON.stringify(sorted.map(b => ({
  title: b.title, author: b.author || b.authorGuess || '',
  detailUrl: b.detailUrl, coverUrl: b.coverUrl || '',
  label: b.label, cls: b.cls, score: b.score,
  reasons: b.reasons, priceText: b.priceText || '',
  priceValue: b.priceValue, categoryGuess: b.categoryGuess || '',
  recommendPct: b.recommendPct || '', reviewText: b.reviewText || '',
  readText: b.readText || '', wordText: b.wordText || '',
  summary: b.summary || ''
})))};

let currentView = 'card';

function esc(s){ return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function pc(s){
  if(!s)return null;
  const m=String(s).match(/([\d.]+)/);if(!m)return null;
  const n=Number(m[1]);
  if(s.includes('亿'))return n*1e8;if(s.includes('万'))return n*1e4;return n;
}
const BADGE = {
  '强烈推荐':'color:#156f5c;background:rgba(21,111,92,.12)',
  '值得一读':'color:#8b5a16;background:rgba(208,139,50,.14)',
  '可以看看':'color:#56616b;background:rgba(100,112,123,.12)'
};

function setView(v){
  currentView=v;
  document.getElementById('r-cards').style.display = v==='card'?'flex':'none';
  document.getElementById('r-table').style.display = v==='table'?'block':'none';
  document.getElementById('vbtn-card').style.fontWeight = v==='card'?'700':'400';
  document.getElementById('vbtn-table').style.fontWeight = v==='table'?'700':'400';
}

function filterAll(){
  const kw  = document.getElementById('r-search').value.trim().toLowerCase();
  const cat  = document.getElementById('r-cat').value;
  const sort = document.getElementById('r-sort').value;
  let list = DATA.filter(b=>{
    const hay=[b.title,b.author,b.categoryGuess,(b.reasons||[]).join(' ')].join(' ').toLowerCase();
    return(!kw||hay.includes(kw))&&(!cat||b.categoryGuess===cat);
  });
  const sm={
    score:(a,b)=>b.score-a.score,
    recommend:(a,b)=>Number(b.recommendPct||0)-Number(a.recommendPct||0),
    review:(a,b)=>(pc(b.reviewText)||0)-(pc(a.reviewText)||0),
    price:(a,b)=>(a.priceValue??999)-(b.priceValue??999)
  };
  list=list.sort(sm[sort]||sm.score);
  document.getElementById('r-title').textContent='📋 全部书单（'+list.length+'）';
  renderCards(list);renderTable(list);
}

function renderCards(list){
  const el=document.getElementById('r-cards');
  if(!list.length){el.innerHTML='<p style="color:#999;padding:20px">无结果</p>';return;}
  el.innerHTML=list.map((b,i)=>\`
    <div class="book-card">
      <div class="bc-rank">\${i+1}</div>
      \${b.coverUrl?\`<img class="bc-cover" src="\${esc(b.coverUrl)}" loading="lazy" alt="">\`:'<div class="bc-cover-ph">📖</div>'}
      <div class="bc-info">
        <a class="bc-title" href="\${esc(b.detailUrl)}" target="_blank">\${esc(b.title)}</a>
        <div class="bc-author">\${esc(b.author||'未知作者')}</div>
        <div class="bc-meta">
          \${b.recommendPct?\`<span>👍\${b.recommendPct}%</span>\`:''}
          \${b.reviewText?\`<span>💬\${esc(b.reviewText)}</span>\`:''}
          \${b.readText?\`<span>👁\${esc(b.readText)}</span>\`:''}
          \${b.wordText?\`<span>📝\${esc(b.wordText)}</span>\`:''}
          \${b.priceText?\`<span class="\${b.priceValue===0?'free':''}">💰\${esc(b.priceText)}</span>\`:''}
        </div>
        <div>
          <span class="bc-chip \${b.cls}" style="\${BADGE[b.label]||''}">\${esc(b.label)}</span>
          \${(b.reasons||[]).map(r=>\`<span style="font-size:11px;background:#f0ebe2;padding:2px 6px;border-radius:6px;margin-left:4px">\${esc(r)}</span>\`).join('')}
        </div>
        \${b.summary?\`<div class="bc-summary">\${esc(b.summary.slice(0,100))}\${b.summary.length>100?'…':''}</div>\`:''}
      </div>
      <div class="bc-score">\${Math.round(b.score*100)}<span>分</span></div>
    </div>
  \`).join('');
}

function renderTable(list){
  const el=document.getElementById('r-tbody');
  if(!list.length){el.innerHTML='<tr><td colspan="10" style="text-align:center;color:#999;padding:20px">无结果</td></tr>';return;}
  el.innerHTML=list.map((b,i)=>\`
    <tr onclick="window.open('\${esc(b.detailUrl)}','_blank')" style="cursor:pointer">
      <td>\${i+1}</td><td><b>\${Math.round(b.score*100)}</b></td>
      <td><a href="\${esc(b.detailUrl)}" target="_blank">\${esc(b.title)}</a></td>
      <td>\${esc(b.author||'-')}</td>
      <td>\${b.recommendPct?b.recommendPct+'%':'-'}</td>
      <td>\${esc(b.reviewText||'-')}</td><td>\${esc(b.readText||'-')}</td>
      <td>\${esc(b.priceText||'-')}</td><td>\${esc(b.wordText||'-')}</td>
      <td>\${esc(b.summary?b.summary.slice(0,60)+(b.summary.length>60?'…':''):'-')}</td>
    </tr>
  \`).join('');
}

function exportCsvFromReport(){
  const kw=document.getElementById('r-search').value.trim().toLowerCase();
  const cat=document.getElementById('r-cat').value;
  let list=DATA.filter(b=>{
    const hay=[b.title,b.author,b.categoryGuess].join(' ').toLowerCase();
    return(!kw||hay.includes(kw))&&(!cat||b.categoryGuess===cat);
  });
  const cell=v=>'"'+String(v??'').replace(/"/g,'""').replace(/\\r?\\n/g,' ')+'"';
  const h=['建议','综合分','书名','作者','推荐值','点评数','阅读人数','价格','字数','分类','简介','链接'];
  const rows=list.map(b=>[b.label,Math.round(b.score*100),b.title,b.author,b.recommendPct,b.reviewText,b.readText,b.priceText,b.wordText,b.categoryGuess,b.summary,b.detailUrl].map(cell).join(','));
  const csv='\\uFEFF'+[h.map(cell).join(','),...rows].join('\\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8;'}));
  a.download='weread-'+new Date().toISOString().slice(0,10)+'.csv';a.click();
}

// 初始化
setView('card');
filterAll();
<\/script>
</body>
</html>`;

    download(html, `weread-report-${Date.now()}.html`, 'text/html;charset=utf-8;');
    setStatus('✅ HTML 报告已下载，双击打开即可使用');
  }

  // ─── 导出 CSV ────────────────────────────────────────────
  function exportCsv() {
    if (!state.filteredBooks.length) { setStatus('请先扫描', true); return; }
    const headers = ['建议','综合分','书名','作者','推荐值','点评数','阅读人数','价格','字数','分类','简介','链接'];
    const rows = state.filteredBooks.map(b => [
      b.label, Math.round(b.score * 100), b.title, b.author || b.authorGuess || '',
      b.recommendPct || '', b.reviewText || '', b.readText || '',
      b.priceText || '', b.wordText || '', b.categoryGuess || '',
      b.summary || '', b.detailUrl
    ].map(csvCell).join(','));
    const csv = '\uFEFF' + [headers.map(csvCell).join(','), ...rows].join('\n');
    download(csv, `weread-${new Date().toISOString().slice(0,10)}.csv`, 'text/csv;charset=utf-8;');
    setStatus('✅ CSV 已下载');
  }

  function download(content, filename, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ─── 复制 TOP2 ───────────────────────────────────────────
  function copyTop2() {
    const top2 = [...state.filteredBooks].sort((a, b) => b.score - a.score).slice(0, 2);
    if (!top2.length) { setStatus('请先扫描', true); return; }
    const text = top2.map((b, i) =>
      `TOP${i + 1}：${b.title}\n评分：${Math.round(b.score * 100)} 分\n理由：${b.reasons.join(' / ')}\n链接：${b.detailUrl}`
    ).join('\n\n');
    if (typeof GM_setClipboard === 'function') { GM_setClipboard(text); setStatus('✅ 已复制'); return; }
    navigator.clipboard.writeText(text).then(() => setStatus('✅ 已复制')).catch(() => setStatus('复制失败', true));
  }

  // ─── 启动 ────────────────────────────────────────────────
  function boot() {
    injectStyles();
    createPanel();
    new MutationObserver(() => { if (!document.getElementById(PANEL_ID)) createPanel(); })
      .observe(document.documentElement, { childList: true, subtree: true });
  }

  document.readyState === 'loading'
    ? document.addEventListener('DOMContentLoaded', boot, { once: true })
    : boot();
})();