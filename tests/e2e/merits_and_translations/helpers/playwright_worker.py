#!/usr/bin/env python3
"""
Pooled headless Chromium Playwright JSON-RPC worker for Sarva-Dhāraṇī-Kośa E2E tests.

Architecture:
- Launches ONE headless Chromium browser per test run (reused across tests for speed).
- Isolates every test in a fresh `BrowserContext` (clean localStorage, CacheStorage,
  routes, console & pageerror capture) closed in `finally`.
- Uses opaque-box accessible roles, ARIA labels, semantic attributes, and stable IDs
  (never fragile internal styling classes).
- Smart phase-based timeouts: generous (10s) for initial page/corpus hydration,
  snappy (2.5-3.0s) for toolbar probes so pre-M5 runs fail crisply without hanging.

Note: Intentionally named `playwright_worker.py` (never `test_*.py` / `*_test.py`)
for 0% interference with `pytest`.
"""

from __future__ import annotations

import gzip as gzip_mod
import json
import re
import signal
import sys
import time
import traceback
from typing import Any

from playwright.sync_api import Browser, BrowserContext, Page, Route, sync_playwright

# Shared browser-side helper for locating an open Language Switcher popover
# without EVER falling back to document.body (avoiding #sidebar-directory-search-input).
_FIND_OPEN_POPOVER_JS = """
const findOpenLangPopover = (scopeSel) => {
  const isVisible = (el) => {
    if (!el) return false;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const trigger = scopeSel
    ? document.querySelector(scopeSel + ' [data-e2e-lang-trigger="1"]')
    : document.querySelector('[data-e2e-lang-trigger="1"]');
  // Never treat an explicitly closed trigger (aria-expanded="false") as an open popover
  if (trigger && trigger.getAttribute('aria-expanded') === 'false') {
    return null;
  }

  const isTriggerOrControl = (el) =>
    !el || el === trigger || el.matches('button, summary, select, input, [data-e2e-lang-trigger="1"]');

  const isAllowedContainer = (el) =>
    Boolean(
      el &&
      isVisible(el) &&
      !el.closest('#sidebar-directory, nav.sidebar') &&
      !isTriggerOrControl(el) &&
      (!trigger || !el.contains(trigger) || el.matches('details[open]'))
    );

  const ascendFromListbox = (el) => {
    const dialogAnc = el.closest(
      '[data-scripture-lang-popover], [data-testid*="lang-popover"], [data-testid*="lang-menu"], [role="dialog"][aria-label*="语言"]'
    );
    if (dialogAnc && isAllowedContainer(dialogAnc)) {
      return dialogAnc;
    }
    let cur = el.parentElement;
    for (
      let depth = 0;
      depth < 3 && cur && cur !== document.body && cur !== document.documentElement;
      depth++, cur = cur.parentElement
    ) {
      if (cur.classList.contains('inline-original-toolbar') || cur.querySelector('#sidebar-directory-search-input')) {
        break;
      }
      if (trigger && cur.contains(trigger) && !cur.matches('details[open]')) {
        break;
      }
      if (cur.querySelector('input[type="search"], input[type="text"], input:not([type])')) {
        return cur;
      }
    }
    return el;
  };

  // Priority 1: Explicit popover / listbox / menu / dialog elements (excluding triggers & outer closed wrappers)
  const primaryList = Array.from(document.querySelectorAll(
    '[data-scripture-lang-popover], [data-testid*="lang-popover"], [data-testid*="lang-menu"], [role="dialog"][aria-label*="语言"], [role="listbox"], [role="menu"]'
  )).filter(isAllowedContainer);

  for (const el of primaryList) {
    const role = el.getAttribute('role') || '';
    if (role === 'listbox' || role === 'menu') {
      return ascendFromListbox(el);
    }
    return el;
  }

  // Priority 2: Trigger-associated <details open> or aria-controls target
  if (trigger) {
    const det = trigger.closest('details[open]');
    if (det && isVisible(det)) return det;
    const ctrlId = trigger.getAttribute('aria-controls');
    if (ctrlId) {
      const ctrlEl = document.getElementById(ctrlId);
      if (ctrlEl && isAllowedContainer(ctrlEl)) {
        const ctrlRole = ctrlEl.getAttribute('role') || '';
        return (ctrlRole === 'listbox' || ctrlRole === 'menu') ? ascendFromListbox(ctrlEl) : ctrlEl;
      }
    }
  }

  // Priority 3: Generic aria-label containers (strictly requiring >= 3 visible non-trigger option descendants)
  const genericList = Array.from(document.querySelectorAll(
    '[aria-label*="语言选择"], [aria-label*="切换语言"]'
  )).filter(isAllowedContainer);
  for (const el of genericList) {
    const visOpts = Array.from(
      el.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], [data-lang-code], [data-lang], button')
    ).filter((opt) => opt !== trigger && isVisible(opt));
    if (visOpts.length >= 3) {
      return el;
    }
  }

  // Priority 4: Visible sibling popover next to trigger containing >= 5 visible option buttons
  if (trigger) {
    const parent = trigger.parentElement;
    if (parent && parent !== document.body) {
      for (const child of Array.from(parent.children)) {
        if (child === trigger || !isVisible(child) || isTriggerOrControl(child)) continue;
        const visBtns = Array.from(
          child.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], [data-lang-code], [data-lang], button')
        ).filter((opt) => opt !== trigger && isVisible(opt));
        if (visBtns.length >= 5) return child;
      }
    }
  }
  return null;
};
"""


LANG_PATTERNS: dict[str, str] = {
    "original": r"原典原文|原典繁|Original",
    "lzh-Hans": r"原典简体|古文简体|简体原文",
    "zh-modern": r"现代汉语白话文|白话文|现代汉语",
    "en": r"\bEnglish\b|英语|英文",
    "ja": r"日本語|日语|日文",
    "ko": r"한국어|韩语|朝鮮語|韩文",
    "vi": r"Tiếng Việt|越南语",
    "th": r"ไทย|泰语",
    "bo": r"བོད་|藏语|藏文",
    "my": r"မြန်မာ|缅甸语",
    "si": r"සිංහල|僧伽罗语",
    "km": r"ខ្មែរ|高棉语|柬埔寨语",
    "lo": r"ລາວ|老挝语",
    "hi": r"हिन्दी|हिंदी|印地语",
    "mn": r"Монгол|蒙古语",
    "fr": r"Français|法语",
    "de": r"Deutsch|德语",
    "es": r"Español|西班牙语",
    "pt": r"Português|葡萄牙语",
    "it": r"Italiano|意大利语",
    "ru": r"Русский|俄语",
    "ar": r"العربية|阿拉伯语",
    "id": r"Bahasa Indonesia|Indonesia|印尼语",
    "ms": r"Bahasa Melayu|Melayu|马来语",
    "nl": r"Nederlands|荷兰语",
    "pl": r"Polski|波兰语",
    "tr": r"Türkçe|土耳其语",
    "uk": r"Українська|乌克兰语",
    "ne": r"नेपाली|尼泊尔语",
    "ta": r"தமிழ்|泰米尔语",
}


class WorkerState:
    def __init__(self, browser: Browser) -> None:
        self.browser = browser
        self.context: BrowserContext | None = None
        self.page: Page | None = None
        self.console_errors: list[str] = []
        self.page_errors: list[str] = []
        self.requests: list[dict[str, Any]] = []
        self.failed_requests: list[dict[str, Any]] = []
        self.custom_route_patterns: list[str] = []
        self.deferred_routes: dict[str, list[tuple[Route, dict[str, Any]]]] = {}
        self.last_canon_id: str | None = None

    def close_context(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        for items in list(self.deferred_routes.values()):
            for route, _rule in items:
                try:
                    route.abort("failed")
                except Exception:
                    pass
        self.deferred_routes = {}
        if self.context is not None:
            try:
                self.context.close()
            except Exception:
                pass
        self.context = None
        self.page = None
        self.console_errors = []
        self.page_errors = []
        self.requests = []
        self.failed_requests = []
        self.custom_route_patterns = []
        self.last_canon_id = None
        return {"ok": True}

    def require_page(self) -> Page:
        if self.page is None:
            raise RuntimeError("No active BrowserContext/Page; call new_context first")
        return self.page

    def new_context(self, params: dict[str, Any]) -> dict[str, Any]:
        self.close_context()
        ctx = self.browser.new_context(
            viewport={"width": 1440, "height": 900},
            locale="zh-CN",
        )
        self.context = ctx

        # Spy on clipboard.writeText cleanly inside browser context
        ctx.add_init_script(
            """
            (() => {
              window.__e2eClipboardLog = [];
              const spy = async (txt) => { window.__e2eClipboardLog.push(String(txt)); };
              try {
                Object.defineProperty(navigator, 'clipboard', {
                  value: { writeText: spy, readText: async () => window.__e2eClipboardLog.at(-1) || '' },
                  configurable: true,
                });
              } catch {
                if (navigator.clipboard) {
                  try { navigator.clipboard.writeText = spy; } catch {}
                }
              }
            })();
            """
        )

        if params.get("init_script"):
            ctx.add_init_script(str(params["init_script"]))

        allow_external = bool(params.get("allow_external", False))

        # Block third-party external hosts ONLY (never intercept localhost/127.0.0.1!)
        # Avoiding "**/*" eliminates Playwright IPC round-trip latency on local dist/ assets.
        if not allow_external:
            external_re = re.compile(r"^https?://(?!127\.0\.0\.1(?::\d+)?/|localhost(?::\d+)?/)")

            def _block_external(route: Route) -> None:
                url = route.request.url
                self.requests.append({"url": url, "method": route.request.method, "blocked_external": True})
                route.abort("blockedbyclient")

            ctx.route(external_re, _block_external)

        for rule in params.get("routes") or []:
            self._install_route_rule(ctx, rule)

        page = ctx.new_page()
        self.page = page

        page.on(
            "console",
            lambda msg: self.console_errors.append(msg.text)
            if msg.type == "error" and "ERR_BLOCKED_BY_CLIENT" not in msg.text
            else None,
        )
        page.on("pageerror", lambda err: self.page_errors.append(str(err)))
        page.on(
            "request",
            lambda req: self.requests.append(
                {"url": req.url, "method": req.method}
            ),
        )
        page.on(
            "response",
            lambda resp: self.failed_requests.append(
                {"url": resp.url, "status": resp.status}
            )
            if resp.status >= 500
            else None,
        )

        # Optional pre-seeding of localStorage or CacheStorage on origin before main app load
        preseed_origin = params.get("preseed_origin")
        preseed_ls = params.get("preseed_local_storage") or {}
        preseed_caches = params.get("preseed_caches") or []
        if preseed_origin and (preseed_ls or preseed_caches):
            page.goto(f"{preseed_origin}/_e2e_seed_noop", wait_until="domcontentloaded", timeout=10000)
            if preseed_ls:
                page.evaluate(
                    """(entries) => {
                      for (const [k, v] of Object.entries(entries)) {
                        window.localStorage.setItem(k, String(v));
                      }
                    }""",
                    preseed_ls,
                )
            if preseed_caches:
                page.evaluate(
                    """async (items) => {
                      for (const item of items) {
                        const cache = await window.caches.open(item.bucket);
                        const resp = new Response(item.body, {
                          status: 200,
                          headers: { 'Content-Type': item.contentType || 'application/json' },
                        });
                        await cache.put(item.key, resp);
                      }
                    }""",
                    preseed_caches,
                )

        return {"ok": True}

    def _fulfill_route_rule(self, route: Route, rule: dict[str, Any]) -> None:
        if rule.get("abort"):
            route.abort("failed")
            return
        status = int(rule.get("status", 200))
        headers = dict(rule.get("headers") or {})
        headers.setdefault("Access-Control-Allow-Origin", "*")
        body = rule.get("body", "")
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False)
        body_str = str(body)
        if rule.get("gzip_body"):
            gz_bytes = gzip_mod.compress(body_str.encode("utf-8"))
            content_type = str(rule.get("content_type") or "application/gzip")
            route.fulfill(
                status=status,
                content_type=content_type,
                headers=headers,
                body=gz_bytes,
            )
            return
        content_type = str(rule.get("content_type") or "application/json; charset=utf-8")
        route.fulfill(
            status=status,
            content_type=content_type,
            headers=headers,
            body=body_str,
        )

    def _install_route_rule(self, ctx: BrowserContext, rule: dict[str, Any]) -> None:
        pattern = str(rule["url_pattern"])
        self.custom_route_patterns.append(pattern)
        defer_key = rule.get("defer_key")

        def _handler(route: Route) -> None:
            if defer_key:
                # Hold route genuinely in-flight without blocking worker or subsequent browser actions
                self.deferred_routes.setdefault(str(defer_key), []).append((route, rule))
                return
            delay_ms = int(rule.get("delay_ms") or 0)
            if delay_ms > 0:
                time.sleep(delay_ms / 1000.0)
            self._fulfill_route_rule(route, rule)

        ctx.route(pattern, _handler)

    def release_deferred_route(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        defer_key = str(params["defer_key"])
        wait_ms = int(params.get("wait_ms", 2000))
        settle_ms = int(params.get("settle_ms", 450))

        deadline = time.monotonic() + wait_ms / 1000.0
        while not self.deferred_routes.get(defer_key) and time.monotonic() < deadline:
            page.wait_for_timeout(50)

        captured = self.deferred_routes.pop(defer_key, [])
        released = 0
        aborted = 0
        for route, rule in captured:
            try:
                self._fulfill_route_rule(route, rule)
                released += 1
            except Exception:
                aborted += 1

        if settle_ms > 0:
            page.wait_for_timeout(settle_ms)
        return {
            "ok": True,
            "deferKey": defer_key,
            "capturedCount": len(captured),
            "releasedCount": released,
            "abortedCount": aborted,
        }

    def add_route(self, params: dict[str, Any]) -> dict[str, Any]:
        if self.context is None:
            raise RuntimeError("No active context")
        self._install_route_rule(self.context, params)
        return {"ok": True}

    def _ensure_canon_selected(self, page: Page, canon_id: str, timeout: int) -> None:
        """Recover deterministically from App.tsx deep-link race when canonCatalog hydrates asynchronously."""
        page.wait_for_timeout(350)
        already_selected = page.evaluate(
            """(cid) => {
              const title = document.querySelector('#reader-entry-title')?.textContent || '';
              const meta = document.querySelector('main')?.textContent || '';
              const origSec = document.querySelector('#reader-original-fulltext-section');
              return Boolean(origSec && (title.includes(cid) || meta.includes(cid)));
            }""",
            canon_id,
        )
        if not already_selected:
            page.wait_for_function(
                """() => {
                  const sel = document.querySelector('#sidebar-12db-select');
                  if (!sel) return false;
                  const opt = Array.from(sel.options).find((o) => o.value === 'cbeta_canon');
                  return Boolean(opt && !opt.text.includes('(0)'));
                }""",
                timeout=timeout,
            )
            page.locator("#sidebar-12db-select").select_option("cbeta_canon", timeout=5000)
            search_inp = page.locator("#sidebar-directory-search-input")
            search_inp.fill(canon_id, timeout=5000)
            item_sel = f'#catalog-item-canon-scripture-{canon_id}, [data-entry-id="canon-scripture-{canon_id}"] button'
            page.wait_for_selector(item_sel, state="attached", timeout=timeout)
            page.locator(item_sel).first.evaluate("el => el.click()")

    def _wait_for_translation_settle(
        self,
        page: Page,
        scope_sel: str,
        target_lang: str | None = None,
        pre_text: str | None = None,
        pre_lang: str | None = None,
        wait_ms: int = 4500,
    ) -> None:
        if wait_ms <= 0:
            return
        deadline = time.monotonic() + wait_ms / 1000.0
        start_time = time.monotonic()
        expected_prefix = (target_lang or "").split("-")[0].lower()
        while time.monotonic() < deadline:
            status = page.evaluate(
                """({ scopeSel, targetLang, expectedPrefix, preText, preLang }) => {
                  const root = document.querySelector(scopeSel);
                  if (!root) return { ready: false };
                  const body =
                    root.querySelector('.inline-original-body') ||
                    root.querySelector('.canon-text-body') ||
                    root.querySelector('[data-scripture-body]') ||
                    root;
                  const bodyTxt = (body.innerText || body.textContent || '').trim();

                  // Evaluate loading & unavailable notices strictly on non-paragraph chrome/notice text
                  // so Classical scripture body text (e.g. T09n0262 containing 尚未) can NEVER false-trigger!
                  const chromeClone = root.cloneNode(true);
                  chromeClone.querySelectorAll('[data-orig-para], [data-para-idx], [role="listbox"], [role="menu"]').forEach((el) => el.remove());
                  const chromeTxt = (chromeClone.textContent || '').trim();

                  const loading = Boolean(
                    root.querySelector('[aria-busy="true"], .canon-loading, .inline-original-loading') ||
                    /正在翻译|正在加载|加载译文|译文加载|加载中|翻译中/.test(chromeTxt)
                  );
                  if (loading) return { ready: false, loading: true };

                  const unavailNotice = /(?:暂未|尚未)(?:收录|翻译|提供|支持|译出|上线|入库)|未收录|暂无(?:译文|译本|翻译|此语言|收录)|暂缺|尚无(?:译文|译本|翻译|收录)|未提供|暂不支持|无此语言|unavailable|not\\s+(yet\\s+)?available/i.test(chromeTxt);
                  if (unavailNotice) return { ready: true, reason: 'unavailable' };

                  const matchesTargetLang = (langAttr) => {
                    const l = (langAttr || '').trim().toLowerCase();
                    if (!l) return false;
                    if (targetLang === 'zh-modern') return /^zh(?:-hans|-cn|-sg)?$/i.test(l) && !/^zh-hant/i.test(l);
                    if (targetLang === 'lzh-Hans') return /^(?:zh-hans|lzh-hans)$/i.test(l);
                    if (targetLang === 'original') return /^(?:lzh|zh-hant)$/i.test(l);
                    return expectedPrefix ? (l === expectedPrefix || l.startsWith(expectedPrefix + '-')) : false;
                  };

                  const isExcluded = (el) => Boolean(el.closest('.orig-cbeta-tt-box, .inline-mantra-wikilinks, .orig-section-context-note, .orig-merit-badge-inline, button'));
                  const rtlEl = (body.getAttribute('dir') === 'rtl' ? body : null) ||
                    Array.from(body.querySelectorAll('[dir="rtl"]')).find((el) => !isExcluded(el)) || null;
                  const curSnap = bodyTxt.slice(0, 600);
                  const alreadyInTarget = matchesTargetLang(preLang);

                  if (targetLang === 'ar') {
                    const arReady = Boolean(rtlEl) && (preText === null || curSnap !== preText || alreadyInTarget);
                    return { ready: arReady, reason: 'rtl' };
                  }

                  const bodyLang = (body.getAttribute('lang') || '').trim().toLowerCase();
                  const transPane = body.querySelector('[data-translation-pane][lang], [data-scripture-translation][lang]');
                  const innerNonOrig = Array.from(body.querySelectorAll('[lang]')).find((el) => {
                    if (isExcluded(el)) return false;
                    const l = (el.getAttribute('lang') || '').trim().toLowerCase();
                    return l && l !== 'zh-hant' && l !== 'lzh' && l !== 'sa-latn';
                  });
                  const curLang = ((transPane?.getAttribute('lang') || innerNonOrig?.getAttribute('lang') || bodyLang || '')).trim().toLowerCase();

                  if (!targetLang || targetLang === 'original') {
                    const origReady = bodyTxt.length > 0 && (preText === null || curSnap !== preText || alreadyInTarget);
                    return { ready: origReady, reason: 'original' };
                  }
                  if (preText !== null) {
                    if (curSnap !== preText && bodyTxt.length > 0) {
                      return { ready: true, reason: 'text-changed' };
                    }
                    if (alreadyInTarget && matchesTargetLang(curLang)) {
                      return { ready: true, reason: 'already-target' };
                    }
                    return { ready: false, curLang };
                  }
                  if (matchesTargetLang(curLang)) {
                    return { ready: true, reason: 'lang-matched' };
                  }
                  return { ready: false, curLang };
                }""",
                {
                    "scopeSel": scope_sel,
                    "targetLang": target_lang,
                    "expectedPrefix": expected_prefix,
                    "preText": pre_text,
                    "preLang": pre_lang,
                },
            )
            if status.get("ready"):
                page.wait_for_timeout(150)
                return
            # For synchronous lzh-Hans or already-active language with no loading indicator, allow clean exit after 600ms
            if (
                not status.get("loading")
                and target_lang in (None, "original", "lzh-Hans")
                and (time.monotonic() - start_time) >= 0.45
            ):
                return
            page.wait_for_timeout(120)

    def goto(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        url = str(params["url"])
        timeout = max(int(params.get("timeout_ms", 18000)), 15000)
        title_contains = params.get("title_contains")
        wait_for_fulltext = bool(params.get("wait_for_fulltext", False))
        canon_match = re.search(r"dharani=canon-scripture-([A-Za-z0-9_]+)", url)
        self.last_canon_id = canon_match.group(1) if canon_match else None

        page.goto(url, wait_until="domcontentloaded", timeout=timeout)
        page.wait_for_selector("#reader-entry-title", state="visible", timeout=timeout)

        if canon_match:
            self._ensure_canon_selected(page, canon_match.group(1), timeout)

        if title_contains:
            page.wait_for_function(
                """(needle) => {
                  const el = document.querySelector('#reader-entry-title');
                  return el && (el.textContent || '').includes(needle);
                }""",
                arg=str(title_contains),
                timeout=timeout,
            )

        if wait_for_fulltext:
            if not canon_match and page.locator("#reader-original-fulltext-section").count() == 0:
                orig_tab = page.locator("#parallel-tab-original")
                if orig_tab.count() > 0:
                    orig_tab.first.click(timeout=8000)
            page.wait_for_selector(
                "#reader-original-fulltext-section [data-orig-para]",
                state="visible",
                timeout=timeout,
            )
            saved_lang = page.evaluate("() => window.localStorage.getItem('sarva_scripture_lang_v1')")
            if saved_lang and saved_lang not in ("original", "lzh-Hans"):
                self._wait_for_translation_settle(
                    page,
                    "#reader-original-fulltext-section",
                    target_lang=str(saved_lang),
                    wait_ms=min(5000, timeout),
                )

        title = page.locator("#reader-entry-title").first.inner_text(timeout=5000).strip()
        return {"ok": True, "title": title, "url": page.url}

    def reload(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        wait_for_fulltext = bool(params.get("wait_for_fulltext", False))
        default_timeout = 18000 if wait_for_fulltext else 10000
        timeout = max(int(params.get("timeout_ms", default_timeout)), default_timeout)
        title_contains = params.get("title_contains")
        canon_id = params.get("canon_id")
        if not canon_id:
            url_match = re.search(r"dharani=canon-scripture-([A-Za-z0-9_]+)", page.url or "")
            canon_id = url_match.group(1) if url_match else (self.last_canon_id if wait_for_fulltext else None)

        page.reload(wait_until="domcontentloaded", timeout=timeout)
        page.wait_for_selector("#reader-entry-title", state="visible", timeout=timeout)

        if canon_id:
            self._ensure_canon_selected(page, str(canon_id), timeout)

        if title_contains:
            page.wait_for_function(
                """(needle) => {
                  const el = document.querySelector('#reader-entry-title');
                  return el && (el.textContent || '').includes(needle);
                }""",
                arg=str(title_contains),
                timeout=timeout,
            )

        if wait_for_fulltext:
            if page.locator("#reader-original-fulltext-section").count() == 0:
                orig_tab = page.locator("#parallel-tab-original")
                if orig_tab.count() > 0:
                    orig_tab.first.click(timeout=8000)
            page.wait_for_selector(
                "#reader-original-fulltext-section [data-orig-para]",
                state="visible",
                timeout=timeout,
            )
            saved_lang = page.evaluate("() => window.localStorage.getItem('sarva_scripture_lang_v1')")
            if saved_lang and saved_lang != "original":
                self._wait_for_translation_settle(
                    page,
                    "#reader-original-fulltext-section",
                    target_lang=str(saved_lang),
                    wait_ms=min(5500, timeout),
                )

        return {"ok": True, "title": page.locator("#reader-entry-title").first.inner_text(timeout=5000).strip(), "url": page.url}

    def click_tab(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        tab = str(params["tab"])
        tab_map = {
            "merits": "#parallel-tab-merits",
            "original": "#parallel-tab-original",
            "dharani": "#parallel-tab-dharani",
            "notes": "#parallel-tab-notes",
        }
        sel = tab_map.get(tab, tab)
        page.locator(sel).first.click(timeout=5000)
        if tab == "merits":
            page.wait_for_selector("#reader-merits-section", state="visible", timeout=8000)
        elif tab == "original":
            page.wait_for_selector("#reader-original-fulltext-section", state="visible", timeout=8000)
        return {"ok": True}

    def inspect_merits_panel(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        if page.locator("#reader-merits-section").count() == 0:
            page.locator("#parallel-tab-merits").first.click(timeout=5000)
            page.wait_for_selector("#reader-merits-section", state="visible", timeout=8000)

        # Wait briefly for merits hydration + CBETA paragraph matching
        wait_ms = int(params.get("wait_ms", 4000))
        deadline = time.monotonic() + wait_ms / 1000.0
        while time.monotonic() < deadline:
            ready = page.evaluate(
                """() => {
                  const sec = document.querySelector('#reader-merits-section');
                  if (!sec) return false;
                  const txt = sec.textContent || '';
                  if (txt.includes('正在加载') || txt.includes('加载中')) return false;
                  return true;
                }"""
            )
            if ready:
                break
            time.sleep(0.15)

        # Expand all quotes if collapsed (> 12)
        expand_btn = page.locator("#reader-merits-section button").filter(has_text=re.compile(r"展开全部.*原句"))
        if expand_btn.count() > 0:
            try:
                expand_btn.first.click(timeout=2000)
                time.sleep(0.2)
            except Exception:
                pass

        data = page.evaluate(
            """() => {
              const sec = document.querySelector('#reader-merits-section');
              const region = document.querySelector('[role="region"][aria-label="原典功德利益原句汇总"]');
              const items = [];
              if (region) {
                const btns = region.querySelectorAll('ol li button, ol li');
                const seen = new Set();
                for (const el of btns) {
                  const btn = el.tagName === 'BUTTON' ? el : el.querySelector('button');
                  const target = btn || el;
                  if (seen.has(target)) continue;
                  seen.add(target);
                  const rawText = (target.innerText || target.textContent || '').trim();
                  if (!rawText) continue;
                  items.push({ rawText });
                }
              }
              return {
                summaryText: sec ? (sec.innerText || sec.textContent || '').trim() : '',
                hasQuotesRegion: Boolean(region),
                items,
              };
            }"""
        )
        return {"ok": True, **data}

    def click_merit_quote(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        quote_idx = int(params.get("index", 0))
        region = page.locator('[role="region"][aria-label="原典功德利益原句汇总"]')
        if region.count() == 0:
            return {"ok": False, "error": "原典功德利益原句汇总 region not visible"}
        btns = region.locator("ol li button")
        count = btns.count()
        if count <= quote_idx:
            return {"ok": False, "error": f"Only {count} merit quote buttons found; cannot click index {quote_idx}"}
        clicked_text = btns.nth(quote_idx).inner_text(timeout=2000).strip()
        btns.nth(quote_idx).click(timeout=4000)
        page.wait_for_selector("#reader-original-fulltext-section", state="visible", timeout=6000)
        time.sleep(0.35)
        res = page.evaluate(
            """() => {
              const sec = document.querySelector('#reader-original-fulltext-section');
              if (!sec) return { markCount: 0, markTexts: [], activePara: null };
              const meritMarks = Array.from(sec.querySelectorAll('mark[data-merit-span], mark.orig-merit-mark'));
              const marks = meritMarks.length > 0 ? meritMarks : Array.from(sec.querySelectorAll('mark'));
              const focused =
                sec.querySelector('mark.orig-merit-mark.is-focused') ||
                sec.querySelector('.orig-merit-para-focus') ||
                sec.querySelector('[data-orig-para].is-focused, [data-orig-para][aria-current]') ||
                sec.querySelector('[data-orig-para] mark[data-merit-span], [data-orig-para] mark.orig-merit-mark') ||
                sec.querySelector('[data-orig-para] mark');
              const activeParaEl = focused ? focused.closest('[data-orig-para]') : null;
              return {
                markCount: marks.length,
                markTexts: marks.slice(0, 10).map((m) => (m.textContent || '').trim()),
                activePara: activeParaEl ? activeParaEl.getAttribute('data-orig-para') : null,
              };
            }"""
        )
        return {"ok": True, "clickedText": clicked_text, **res}

    def _scope_selector(self, scope: str) -> str:
        if scope == "canon_modal":
            return ':is([role="dialog"][aria-label*="原文全文"], [role="dialog"])'
        if scope == "fullscreen_modal":
            return '[role="dialog"]'
        return "#reader-original-fulltext-section"

    def ensure_full_text_scope(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        scope_sel = self._scope_selector(str(params.get("scope", "inline")))
        root = page.locator(scope_sel).first
        if root.count() == 0:
            return {"ok": False, "error": f"Scope container not found: {scope_sel}"}
        full_btn = root.locator("button").filter(has_text=re.compile(r"整卷全文"))
        if full_btn.count() > 0:
            try:
                full_btn.first.click(timeout=2000)
                time.sleep(0.25)
            except Exception:
                pass
        expand_btn = root.locator("button").filter(has_text=re.compile(r"展开全部|显示全部"))
        if expand_btn.count() > 0:
            try:
                expand_btn.first.click(timeout=2000)
                time.sleep(0.25)
            except Exception:
                pass
        return {"ok": True}

    def inspect_fulltext_panel(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        scope = str(params.get("scope", "inline"))
        scope_sel = self._scope_selector(scope)
        data = page.evaluate(
            """({ scopeSel, scope }) => {
              const root = document.querySelector(scopeSel);
              if (!root) return { found: false };
              const paraSel = scope === 'canon_modal' ? '[data-para-idx]' : '[data-orig-para]';
              // Prefer full scripture body container FIRST (never match a single inner bilingual [lang][dir] pane!)
              const body =
                root.querySelector('.inline-original-body') ||
                root.querySelector('.canon-text-body') ||
                root.querySelector('[data-scripture-body]') ||
                root.querySelector('[lang][dir]') ||
                root;
              const paras = Array.from(body.querySelectorAll(paraSel));

              const CHROME_SEL = '.orig-cbeta-tt-box, .inline-mantra-wikilinks, .orig-merit-badge-inline, .orig-section-context-note, button';
              const DHARANI_SEL = '.inline-orig-dharani, .inline-orig-dharani-wrap, .canon-dharani, [data-dharani], [data-para-kind="d"]';
              const isExcludedChrome = (el) => Boolean(el.closest(CHROME_SEL));

              // Scope rtlEl, langEl, marks, and dharaniEls strictly inside body (NEVER toolbar!)
              const rtlEl =
                (body.getAttribute('dir') === 'rtl' ? body : null) ||
                Array.from(body.querySelectorAll('[dir="rtl"]')).find((el) => !isExcludedChrome(el)) ||
                null;

              const findBodyLangEl = () => {
                const explicit = body.querySelector('[data-translation-pane][lang], [data-scripture-translation][lang]');
                if (explicit && !isExcludedChrome(explicit)) return explicit;
                if (rtlEl && rtlEl.getAttribute('lang') && !isExcludedChrome(rtlEl)) return rtlEl;
                const bodyLang = (body.getAttribute('lang') || '').trim();
                if (bodyLang && !/^(zh-Hant|lzh)$/i.test(bodyLang)) return body;
                const innerNonOrig = Array.from(body.querySelectorAll('[lang]')).find((el) => {
                  if (isExcludedChrome(el)) return false;
                  const l = (el.getAttribute('lang') || '').trim();
                  return l && !/^(zh-Hant|lzh|sa-Latn)$/i.test(l);
                });
                if (innerNonOrig) return innerNonOrig;
                if (bodyLang) return body;
                return Array.from(body.querySelectorAll('[lang]')).find((el) => !isExcludedChrome(el)) || null;
              };
              const langEl = findBodyLangEl();
              const targetEl = rtlEl || langEl || body;
              const computedDir = targetEl ? window.getComputedStyle(targetEl).direction : null;
              const marks = body.querySelectorAll('mark[data-merit-span], mark.orig-merit-mark, mark');
              const dharaniEls = Array.from(body.querySelectorAll('[data-dharani], [data-para-kind="d"], .inline-orig-dharani, .canon-dharani'));

              // Extract prose-only text excluding verbatim dhāraṇī blocks and Chinese UI chrome widgets
              const extractProseFromNode = (node) => {
                const clone = node.cloneNode(true);
                clone.querySelectorAll(DHARANI_SEL + ', ' + CHROME_SEL).forEach((el) => el.remove());
                return (clone.textContent || '').replace(/\\s+/g, ' ').trim();
              };
              const proseLines = [];
              if (paras.length > 0) {
                for (const p of paras) {
                  const isDharaniPara =
                    p.matches(DHARANI_SEL) ||
                    Boolean(p.querySelector('.inline-orig-dharani, .canon-dharani, [data-dharani], [data-para-kind="d"]'));
                  if (isDharaniPara) continue;
                  const cleaned = extractProseFromNode(p);
                  if (cleaned) proseLines.push(cleaned);
                }
              }
              const proseText = proseLines.length > 0 ? proseLines.join('\\n') : extractProseFromNode(body);

              return {
                found: true,
                paraCount: paras.length,
                text: (body.innerText || body.textContent || '').trim(),
                proseText,
                rootText: (root.innerText || root.textContent || '').trim(),
                lang: targetEl ? targetEl.getAttribute('lang') : null,
                dir: targetEl ? targetEl.getAttribute('dir') : null,
                hasRtlDescendant: Boolean(rtlEl),
                computedDir,
                markCount: marks.length,
                sampleParas: paras.slice(0, 6).map((p) => ({
                  idx: p.getAttribute('data-orig-para') ?? p.getAttribute('data-para-idx'),
                  text: (p.innerText || p.textContent || '').trim().slice(0, 200),
                })),
                tailParas: paras.slice(-3).map((p) => ({
                  idx: p.getAttribute('data-orig-para') ?? p.getAttribute('data-para-idx'),
                  text: (p.innerText || p.textContent || '').trim().slice(0, 200),
                })),
                dharaniTexts: dharaniEls.map((el) => (el.innerText || el.textContent || '').trim()),
              };
            }""",
            {"scopeSel": scope_sel, "scope": scope},
        )
        return {"ok": True, **data}

    def _locate_switcher_js(self, page: Page, scope_sel: str, timeout_ms: int = 1800) -> dict[str, Any]:
        """Opaque-box lookup of visible Language Switcher trigger inside scope with snappy timeout."""
        deadline = time.monotonic() + timeout_ms / 1000.0
        while time.monotonic() < deadline:
            res = page.evaluate(
                """(scopeSel) => {
                  // Clear any stale markers before tagging
                  document.querySelectorAll('[data-e2e-lang-trigger]').forEach((el) => el.removeAttribute('data-e2e-lang-trigger'));
                  const root = document.querySelector(scopeSel);
                  if (!root) return { found: false, reason: 'scope container not found: ' + scopeSel };
                  const langRe = /原典原文|原典简体|现代汉语白话文|白话文|经文语言|切换语言|译文语言|Language|English|日本語|العربية|한국어|Français|Deutsch/i;
                  const ariaRe = /语言|译文|language|scripture.*lang/i;
                  const excludeRe = /^(全屏|退出全屏|复制|本篇对应段落|整卷全文|功德原句|上一处|下一处|关闭|展开全部|原文对照|双语对照)/;
                  const candidates = Array.from(root.querySelectorAll('button, select, summary, [role="combobox"], [role="button"]'));
                  for (const el of candidates) {
                    // Skip hidden elements (e.g. buttons inside closed <details>)
                    const st = window.getComputedStyle(el);
                    const rect = el.getBoundingClientRect();
                    if (st.display === 'none' || st.visibility === 'hidden' || (el.offsetParent === null && st.position !== 'fixed') || (rect.width === 0 && rect.height === 0)) {
                      continue;
                    }
                    // Skip option buttons inside an open popover unless explicitly tagged as the trigger
                    const isExplicitTrigger = el.hasAttribute('data-scripture-lang-switcher') || Boolean(el.getAttribute('aria-haspopup'));
                    if (!isExplicitTrigger && el.matches('[role="option"], [role="menuitem"], [role="menuitemradio"], [data-lang-code], [data-lang]')) {
                      continue;
                    }
                    const text = (el.innerText || el.textContent || '').trim();
                    const aria = (el.getAttribute('aria-label') || '').trim();
                    const title = (el.getAttribute('title') || '').trim();
                    if (excludeRe.test(text) && !ariaRe.test(aria)) continue;
                    if (
                      isExplicitTrigger ||
                      el.getAttribute('data-testid')?.includes('lang') ||
                      ariaRe.test(aria) ||
                      ariaRe.test(title) ||
                      langRe.test(text)
                    ) {
                      el.setAttribute('data-e2e-lang-trigger', '1');
                      return {
                        found: true,
                        tag: el.tagName.toLowerCase(),
                        triggerText: text,
                        ariaLabel: aria,
                      };
                    }
                  }
                  return { found: false, reason: 'No language switcher control found inside ' + scopeSel };
                }""",
                scope_sel,
            )
            if res.get("found"):
                return res
            time.sleep(0.2)
        return {
            "found": False,
            "reason": f"Language switcher control not found in {scope_sel} within {timeout_ms}ms",
        }

    def find_and_open_lang_switcher(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        scope = str(params.get("scope", "inline"))
        timeout_ms = int(params.get("timeout_ms", 1800))
        scope_sel = self._scope_selector(scope)

        found = self._locate_switcher_js(page, scope_sel, timeout_ms=timeout_ms)
        if not found.get("found"):
            return {"ok": True, **found}

        trigger = page.locator(f'{scope_sel} [data-e2e-lang-trigger="1"]').first
        if found["tag"] == "select":
            opts = page.evaluate(
                """(scopeSel) => {
                  const sel = document.querySelector(scopeSel + ' [data-e2e-lang-trigger="1"]');
                  if (!sel) return { options: [], groupHeadings: [], hasSearchInput: false };
                  const groups = Array.from(sel.querySelectorAll('optgroup')).map((g) => g.label || '');
                  const opts = Array.from(sel.querySelectorAll('option')).map((o) => ({
                    value: o.value,
                    code: o.value,
                    text: (o.textContent || '').trim(),
                  }));
                  return { options: opts, groupHeadings: groups, hasSearchInput: false };
                }""",
                scope_sel,
            )
            return {"ok": True, **found, **opts}

        # Check if popover is ALREADY open so consecutive calls (e.g. T2-FT4-02 loop) never toggle-close it!
        already_open = page.evaluate(
            f"""(scopeSel) => {{
              {_FIND_OPEN_POPOVER_JS}
              const trig = document.querySelector(scopeSel + ' [data-e2e-lang-trigger="1"]');
              if (trig && trig.getAttribute('aria-expanded') === 'false') return false;
              if (trig && trig.getAttribute('aria-expanded') === 'true') return true;
              if (trig && trig.closest('details[open]')) return true;
              return Boolean(findOpenLangPopover(scopeSel));
            }}""",
            scope_sel,
        )
        if not already_open:
            trigger.click(timeout=2500)
            page.wait_for_timeout(250)

        menu_data = page.evaluate(
            f"""(scopeSel) => {{
              {_FIND_OPEN_POPOVER_JS}
              const trig = document.querySelector(scopeSel + ' [data-e2e-lang-trigger="1"]');
              const pop = findOpenLangPopover(scopeSel);
              if (!pop) {{
                return {{ popoverFound: false, options: [], groupHeadings: [], hasSearchInput: false }};
              }}
              const listbox = pop.matches('[role="listbox"], [role="menu"]')
                ? pop
                : pop.querySelector('[role="listbox"], [role="menu"]');
              const optRoot = listbox || pop;
              const clearAriaRe = /关闭|清空|重置|取消|clear|close/i;
              const clearTextRe = /^(关闭|清空|重置|取消|×|✕|clear|close)$/i;
              const isValidOptionBtn = (el) => {{
                if (el === trig) return false;
                const txt = (el.innerText || el.textContent || '').trim();
                const aria = (el.getAttribute('aria-label') || '').trim();
                return !clearTextRe.test(txt) && !clearAriaRe.test(aria);
              }};
              let optEls = Array.from(
                optRoot.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], [data-lang-code], [data-lang], button[data-code]')
              ).filter(isValidOptionBtn);
              if (optEls.length === 0) {{
                optEls = Array.from(optRoot.querySelectorAll('button')).filter(isValidOptionBtn);
              }}
              const options = optEls.map((el) => ({{
                code: el.getAttribute('data-lang-code') || el.getAttribute('data-lang') || el.getAttribute('data-code') || el.getAttribute('value') || '',
                text: (el.innerText || el.textContent || '').trim(),
                ariaLabel: el.getAttribute('aria-label') || '',
              }})).filter((o) => o.text || o.code);
              const groupHeadings = Array.from(
                pop.querySelectorAll('[role="group"] > *, h3, h4, [data-lang-group], .lang-group-label, .scripture-lang-group-label')
              ).map((el) => (el.textContent || '').trim()).filter((t) => t.length > 0 && t.length < 40);
              const searchInput = pop.querySelector('input[type="search"], input[type="text"], input:not([type])');
              return {{
                popoverFound: Boolean(pop || options.length > 0),
                options,
                groupHeadings: Array.from(new Set(groupHeadings)).slice(0, 12),
                hasSearchInput: Boolean(searchInput),
              }};
            }}""",
            scope_sel,
        )
        return {"ok": True, **found, **menu_data}

    def select_lang_mode(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        scope = str(params.get("scope", "inline"))
        lang_code = str(params["lang_code"])
        wait_ms = int(params.get("wait_ms", 4500))
        wait_for_settle = bool(params.get("wait_for_settle", True))
        scope_sel = self._scope_selector(scope)

        # Snapshot pre-click text and lang attribute so settle wait detects async updates accurately
        pre_snap = page.evaluate(
            """(scopeSel) => {
              const root = document.querySelector(scopeSel);
              if (!root) return { text: '', lang: '' };
              const body = root.querySelector('.inline-original-body') || root.querySelector('.canon-text-body') || root;
              const isExcluded = (el) => Boolean(el.closest('.orig-cbeta-tt-box, .inline-mantra-wikilinks, .orig-section-context-note, .orig-merit-badge-inline, button'));
              const langEl = body.querySelector('[data-translation-pane][lang], [data-scripture-translation][lang]') ||
                Array.from(body.querySelectorAll('[lang]')).find((el) => !isExcluded(el) && !/^(zh-Hant|lzh|sa-Latn)$/i.test((el.getAttribute('lang') || '').trim())) ||
                (body.getAttribute('lang') ? body : null);
              return {
                text: (body.innerText || body.textContent || '').trim().slice(0, 600),
                lang: (langEl?.getAttribute('lang') || '').trim().toLowerCase(),
              };
            }""",
            scope_sel,
        )

        opened = self.find_and_open_lang_switcher({"scope": scope, "timeout_ms": 1800})
        if not opened.get("found"):
            return {"ok": False, "error": opened.get("reason") or "Language switcher not found"}

        if opened["tag"] == "select":
            trigger = page.locator(f'{scope_sel} [data-e2e-lang-trigger="1"]').first
            trigger.select_option(lang_code, timeout=2500)
        else:
            pat = LANG_PATTERNS.get(lang_code, re.escape(lang_code))
            clicked = page.evaluate(
                f"""({{ scopeSel, langCode, pat }}) => {{
                  {_FIND_OPEN_POPOVER_JS}
                  const re = new RegExp(pat, 'i');
                  const trig = document.querySelector(scopeSel + ' [data-e2e-lang-trigger="1"]');
                  const pop = findOpenLangPopover(scopeSel);
                  if (!pop) return {{ clicked: false, reason: 'popover-not-found' }};
                  const listbox = pop.matches('[role="listbox"], [role="menu"]')
                    ? pop
                    : pop.querySelector('[role="listbox"], [role="menu"]');
                  const optRoot = listbox || pop;
                  const clearAriaRe = /关闭|清空|重置|取消|clear|close/i;
                  const isValidOptionBtn = (el) => el !== trig && !clearAriaRe.test((el.getAttribute('aria-label') || '').trim());
                  let els = Array.from(
                    optRoot.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], [data-lang-code], [data-lang], button[data-code]')
                  ).filter(isValidOptionBtn);
                  if (els.length === 0) {{
                    els = Array.from(optRoot.querySelectorAll('button')).filter(isValidOptionBtn);
                  }}
                  for (const el of els) {{
                    const code = el.getAttribute('data-lang-code') || el.getAttribute('data-lang') || el.getAttribute('data-code') || el.getAttribute('value') || '';
                    if (code === langCode) {{
                      el.click();
                      return {{ clicked: true, matchedBy: 'code', text: (el.innerText || '').trim() }};
                    }}
                  }}
                  for (const el of els) {{
                    const text = (el.innerText || el.textContent || '').trim();
                    const aria = (el.getAttribute('aria-label') || '').trim();
                    if (re.test(text) || re.test(aria)) {{
                      el.click();
                      return {{ clicked: true, matchedBy: 'label', text }};
                    }}
                  }}
                  return {{ clicked: false }};
                }}""",
                {"scopeSel": scope_sel, "langCode": lang_code, "pat": pat},
            )
            if not clicked.get("clicked"):
                return {"ok": False, "error": f"Language option '{lang_code}' not found in open switcher"}

        if wait_for_settle:
            self._wait_for_translation_settle(
                page,
                scope_sel,
                target_lang=lang_code,
                pre_text=pre_snap.get("text", ""),
                pre_lang=pre_snap.get("lang", ""),
                wait_ms=wait_ms,
            )
        else:
            # Give React a short tick to dispatch the fetch without waiting for response settlement
            page.wait_for_timeout(120)

        panel = self.inspect_fulltext_panel({"scope": scope})
        ls_val = page.evaluate("() => window.localStorage.getItem('sarva_scripture_lang_v1')")
        return {"ok": True, "selected": lang_code, "localStorageLang": ls_val, **panel}

    def search_lang_switcher(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        scope = str(params.get("scope", "inline"))
        query = str(params.get("query", ""))
        scope_sel = self._scope_selector(scope)

        opened = self.find_and_open_lang_switcher({"scope": scope, "timeout_ms": 1800})
        if not opened.get("found"):
            return {"ok": False, "error": opened.get("reason") or "Language switcher not found"}

        inp_found = page.evaluate(
            f"""(scopeSel) => {{
              {_FIND_OPEN_POPOVER_JS}
              document.querySelectorAll('[data-e2e-lang-search]').forEach((el) => el.removeAttribute('data-e2e-lang-search'));
              const pop = findOpenLangPopover(scopeSel);
              if (!pop) return false;
              const inp = pop.querySelector('input[type="search"], input[type="text"], input:not([type])');
              if (!inp) return false;
              inp.setAttribute('data-e2e-lang-search', '1');
              return true;
            }}""",
            scope_sel,
        )
        if not inp_found:
            return {"ok": False, "error": "Search input inside Language Switcher not found"}

        page.locator('[data-e2e-lang-search="1"]').first.fill(query, timeout=2500)
        page.wait_for_timeout(200)

        res = page.evaluate(
            f"""(scopeSel) => {{
              {_FIND_OPEN_POPOVER_JS}
              const trig = document.querySelector(scopeSel + ' [data-e2e-lang-trigger="1"]');
              const pop = findOpenLangPopover(scopeSel);
              if (!pop) return {{ visibleOptions: [], popoverText: '' }};
              const listbox = pop.matches('[role="listbox"], [role="menu"]')
                ? pop
                : pop.querySelector('[role="listbox"], [role="menu"]');
              const optRoot = listbox || pop;
              const clearAriaRe = /关闭|清空|重置|取消|clear|close/i;
              const clearTextRe = /^(关闭|清空|重置|取消|×|✕|clear|close)$/i;
              const isValidOptionBtn = (el) => {{
                if (el === trig) return false;
                const txt = (el.innerText || el.textContent || '').trim();
                const aria = (el.getAttribute('aria-label') || '').trim();
                return !clearTextRe.test(txt) && !clearAriaRe.test(aria);
              }};
              let els = Array.from(
                optRoot.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], [data-lang-code], [data-lang], button[data-code]')
              ).filter(isValidOptionBtn);
              if (els.length === 0) {{
                els = Array.from(optRoot.querySelectorAll('button')).filter(isValidOptionBtn);
              }}
              const opts = els.filter((el) => {{
                const st = window.getComputedStyle(el);
                const r = el.getBoundingClientRect();
                return st.display !== 'none' && st.visibility !== 'hidden' && (el.offsetParent !== null || st.position === 'fixed') && (r.width > 0 || r.height > 0);
              }}).map((el) => ({{
                code: el.getAttribute('data-lang-code') || el.getAttribute('data-lang') || el.getAttribute('data-code') || '',
                text: (el.innerText || el.textContent || '').trim(),
              }})).filter((o) => o.text || o.code);
              return {{
                visibleOptions: opts,
                popoverText: (pop.innerText || pop.textContent || '').trim(),
              }};
            }}""",
            scope_sel,
        )
        return {"ok": True, **res}

    def toggle_bilingual(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        scope = str(params.get("scope", "inline"))
        scope_sel = self._scope_selector(scope)
        deadline = time.monotonic() + 1800 / 1000.0
        found = False
        while time.monotonic() < deadline:
            found = page.evaluate(
                """(scopeSel) => {
                  const root = document.querySelector(scopeSel);
                  if (!root) return false;
                  const re = /原文对照|双语对照|双语模式|bilingual/i;
                  const els = Array.from(root.querySelectorAll('button, [role="switch"], input[type="checkbox"], label'));
                  for (const el of els) {
                    if (el.closest('.obsidian-wikilink-chip, .inline-mantra-wikilinks')) continue;
                    const txt = (el.innerText || el.textContent || '').trim();
                    const aria = (el.getAttribute('aria-label') || '').trim();
                    if (re.test(txt) || re.test(aria)) {
                      el.click();
                      return true;
                    }
                  }
                  return false;
                }""",
                scope_sel,
            )
            if found:
                break
            time.sleep(0.2)

        if not found:
            return {"ok": False, "error": f"Bilingual (原文对照) toggle not found in {scope_sel}"}

        page.wait_for_timeout(300)
        panel = self.inspect_fulltext_panel({"scope": scope})
        panes = page.evaluate(
            """(scopeSel) => {
              const root = document.querySelector(scopeSel);
              if (!root) return {};
              const body = root.querySelector('.inline-original-body') || root.querySelector('.canon-text-body') || root;
              const rtlPane = (body.getAttribute('dir') === 'rtl' ? body : null) || body.querySelector('[dir="rtl"]');
              const ltrPane = (body.getAttribute('dir') === 'ltr' ? body : null) || body.querySelector('[dir="ltr"], [lang="zh-Hant"]');
              return {
                hasRtlPane: Boolean(rtlPane),
                rtlLang: rtlPane ? rtlPane.getAttribute('lang') : null,
                hasLtrOrOriginalPane: Boolean(ltrPane),
                ltrLang: ltrPane ? ltrPane.getAttribute('lang') : null,
              };
            }""",
            scope_sel,
        )
        return {"ok": True, **panel, **panes}

    def use_merit_stepper(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        grp_sel = '#reader-original-fulltext-section [role="group"][aria-label="经文功德原句标亮与跳转"]'
        try:
            page.wait_for_selector(grp_sel, state="attached", timeout=5000)
        except Exception:
            return {"ok": False, "error": "Merit highlight toolbar group not found"}
        grp = page.locator(grp_sel)
        initial_marks = page.locator("#reader-original-fulltext-section mark[data-merit-span], #reader-original-fulltext-section mark").count()
        toggle_btn = grp.locator("button").filter(has_text=re.compile(r"功德原句")).first
        toggle_label = toggle_btn.inner_text(timeout=4000).strip()
        toggle_btn.evaluate("el => el.click()")
        time.sleep(0.25)
        after_first_toggle = page.locator("#reader-original-fulltext-section mark[data-merit-span], #reader-original-fulltext-section mark").count()
        toggle_btn.evaluate("el => el.click()")
        time.sleep(0.25)
        after_second_toggle = page.locator("#reader-original-fulltext-section mark[data-merit-span], #reader-original-fulltext-section mark").count()

        next_btn = grp.locator("button").filter(has_text=re.compile(r"下一处|下|↓|›"))
        stepped = False
        if next_btn.count() > 0:
            next_btn.first.evaluate("el => el.click()")
            time.sleep(0.2)
            stepped = True

        marked_paras = page.evaluate(
            """() => {
              const marks = Array.from(document.querySelectorAll('#reader-original-fulltext-section mark[data-merit-span], #reader-original-fulltext-section mark'));
              const idxs = new Set();
              for (const m of marks) {
                const p = m.closest('[data-orig-para]');
                if (p) idxs.add(Number(p.getAttribute('data-orig-para')));
              }
              return Array.from(idxs).sort((a, b) => a - b);
            }"""
        )
        return {
            "ok": True,
            "toggleLabel": toggle_label,
            "initialMarks": initial_marks,
            "afterFirstToggleMarks": after_first_toggle,
            "afterSecondToggleMarks": after_second_toggle,
            "stepped": stepped,
            "markedParaIndices": marked_paras,
        }

    def inline_search(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        query = str(params.get("query", ""))
        inp = page.locator(
            '#reader-original-fulltext-section input[placeholder*="检索本篇原文"], '
            '#reader-original-fulltext-section .inline-original-search-input, '
            '#reader-original-fulltext-section input[type="search"][placeholder*="检索"], '
            '#reader-original-fulltext-section input[placeholder*="检索"]'
        )
        if inp.count() == 0:
            return {"ok": False, "error": "Inline full-text search input not found"}
        inp.first.fill(query, timeout=3000)
        page.wait_for_timeout(350)
        res = page.evaluate(
            """() => {
              const sec = document.querySelector('#reader-original-fulltext-section');
              const paras = Array.from(sec.querySelectorAll('[data-orig-para]'));
              const body = sec.querySelector('.inline-original-body') || sec;
              return {
                visibleParaCount: paras.length,
                bodyText: (body.innerText || body.textContent || '').trim(),
              };
            }"""
        )
        return {"ok": True, **res}

    def click_copy_button(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        scope = str(params.get("scope", "inline"))
        scope_sel = self._scope_selector(scope)
        btn = page.locator(f"{scope_sel} button").filter(has_text=re.compile(r"复制"))
        if btn.count() == 0:
            return {"ok": False, "error": f"Copy button not found in {scope_sel}"}
        btn.first.click(timeout=2500)
        page.wait_for_timeout(250)
        copied = page.evaluate("() => (window.__e2eClipboardLog || []).at(-1) ?? null")
        return {"ok": True, "copiedText": copied}

    def open_fullscreen_modal(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        timeout = int(params.get("timeout_ms", 8000))
        btn = page.locator("#reader-original-fulltext-section button").filter(has_text=re.compile(r"全屏"))
        if btn.count() == 0:
            return {"ok": False, "error": "Fullscreen button not found"}
        btn.first.click(timeout=2500)
        page.wait_for_selector('[role="dialog"]', state="visible", timeout=timeout)
        page.wait_for_selector('[role="dialog"] [data-orig-para]', state="visible", timeout=timeout)
        saved_lang = page.evaluate("() => window.localStorage.getItem('sarva_scripture_lang_v1')")
        if saved_lang and saved_lang != "original":
            self._wait_for_translation_settle(
                page,
                '[role="dialog"]',
                target_lang=str(saved_lang),
                wait_ms=min(4000, timeout),
            )
        else:
            page.wait_for_timeout(200)
        panel = self.inspect_fulltext_panel({"scope": "fullscreen_modal"})
        return {"ok": True, **panel}

    def open_canon_library(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        timeout = int(params.get("timeout_ms", 10000))
        summary = page.locator("details.header-tools-dropdown > summary").first
        summary.click(timeout=timeout)
        canon_btn = page.locator("details.header-tools-dropdown button").filter(has_text=re.compile(r"CBETA.*藏经目录|藏经目录"))
        canon_btn.first.click(timeout=timeout)
        page.wait_for_selector('input[placeholder*="搜经名"]', state="visible", timeout=timeout)
        page.wait_for_timeout(400)
        return {"ok": True}

    def canon_filter_and_search(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        merit_tag = params.get("merit_tag")
        query = params.get("query")
        if merit_tag:
            region_sel = '[role="region"][aria-label="按功德利益筛选"]'
            try:
                page.wait_for_selector(f"{region_sel} button", state="attached", timeout=8000)
            except Exception:
                return {"ok": False, "error": f"Merit tag filter region did not render for '{merit_tag}'"}
            region = page.locator(region_sel)
            tag_btn = region.locator("button").filter(has_text=str(merit_tag))
            if tag_btn.count() == 0:
                return {"ok": False, "error": f"Merit tag filter '{merit_tag}' not found"}
            # Merit chips are toggles: only click if not already active!
            already_active = tag_btn.first.evaluate(
                "el => el.classList.contains('active') || el.getAttribute('aria-pressed') === 'true'"
            )
            if not already_active:
                tag_btn.first.evaluate("el => el.click()")
                time.sleep(0.3)
        if query is not None:
            inp = page.locator('input[placeholder*="搜经名"]').first
            inp.fill(str(query), timeout=5000)
            time.sleep(0.4)
        data = page.evaluate(
            """() => {
              const rows = Array.from(document.querySelectorAll('ul.canon-list > li, table tbody tr, [data-canon-id], .canon-row'));
              const texts = rows.slice(0, 30).map((r) => (r.innerText || r.textContent || '').trim());
              return { rowCount: rows.length, sampleRows: texts };
            }"""
        )
        return {"ok": True, **data}

    def open_canon_modal(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        canon_id = str(params["canon_id"])
        timeout = max(int(params.get("timeout_ms", 12000)), 12000)
        inp = page.locator('input[placeholder*="搜经名"]').first
        inp.fill(canon_id, timeout=5000)
        time.sleep(0.45)

        row_btn = page.locator("table tbody tr, button, [role='row']").filter(has_text=canon_id).first
        if row_btn.count() == 0:
            return {"ok": False, "error": f"Canon catalog row for {canon_id} not found"}
        inner_btn = row_btn.locator("button").first
        if inner_btn.count() > 0:
            inner_btn.evaluate("el => el.click()")
        else:
            row_btn.evaluate("el => el.click()")

        page.wait_for_selector('[role="dialog"][aria-label*="原文全文"]', state="visible", timeout=timeout)
        page.wait_for_selector('[role="dialog"] [data-para-idx]', state="visible", timeout=timeout)
        saved_lang = page.evaluate("() => window.localStorage.getItem('sarva_scripture_lang_v1')")
        if saved_lang and saved_lang != "original":
            self._wait_for_translation_settle(
                page,
                '[role="dialog"]',
                target_lang=str(saved_lang),
                wait_ms=min(5000, timeout),
            )
        else:
            time.sleep(0.3)

        # Expand modal merit quotes details if present
        details_summary = page.locator('[role="dialog"] details summary').filter(has_text=re.compile(r"功德原句汇总"))
        if details_summary.count() > 0:
            try:
                details_summary.first.click(timeout=2000)
                time.sleep(0.2)
            except Exception:
                pass

        info = page.evaluate(
            """() => {
              const dlg = document.querySelector('[role="dialog"][aria-label*="原文全文"]') || document.querySelector('[role="dialog"]');
              if (!dlg) return { opened: false };
              const paras = dlg.querySelectorAll('[data-para-idx]');
              const meritCard = dlg.querySelector('.canon-modal-merit-card, [aria-label*="功德"]');
              const details = dlg.querySelector('details');
              return {
                opened: true,
                ariaLabel: dlg.getAttribute('aria-label') || '',
                paraCount: paras.length,
                meritCardText: meritCard ? (meritCard.innerText || '').trim() : '',
                meritDetailsText: details ? (details.innerText || '').trim() : '',
              };
            }"""
        )
        return {"ok": True, **info}

    def eval_js(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        expr = str(params["expr"])
        arg = params.get("arg")
        val = page.evaluate(expr, arg) if "arg" in params else page.evaluate(expr)
        return {"ok": True, "value": val}

    def get_diagnostics(self, params: dict[str, Any]) -> dict[str, Any]:
        return {
            "ok": True,
            "consoleErrors": list(self.console_errors),
            "pageErrors": list(self.page_errors),
            "requests": list(self.requests),
            "failedRequests": list(self.failed_requests),
        }


def main() -> int:
    stop_flag = {"stop": False}

    def _on_signal(signum: int, frame: Any) -> None:
        stop_flag["stop"] = True

    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
        )
        state = WorkerState(browser)
        try:
            print(json.dumps({"ready": True}), flush=True)
            for raw_line in sys.stdin:
                if stop_flag["stop"]:
                    break
                line = raw_line.strip()
                if not line:
                    continue
                req_id = None
                try:
                    msg = json.loads(line)
                    req_id = msg.get("id")
                    cmd = msg.get("cmd")
                    params = msg.get("params") or {}

                    if cmd == "shutdown":
                        state.close_context()
                        print(json.dumps({"id": req_id, "ok": True}), flush=True)
                        break
                    if cmd == "ping":
                        print(json.dumps({"id": req_id, "ok": True, "pong": True}), flush=True)
                        continue

                    handler = getattr(state, cmd, None)
                    if not callable(handler):
                        raise ValueError(f"Unknown command: {cmd}")
                    result = handler(params)
                    print(json.dumps({"id": req_id, **result}, ensure_ascii=False), flush=True)
                except Exception as exc:
                    print(
                        json.dumps(
                            {
                                "id": req_id,
                                "ok": False,
                                "error": f"{type(exc).__name__}: {exc}",
                                "trace": traceback.format_exc(limit=4),
                            },
                            ensure_ascii=False,
                        ),
                        flush=True,
                    )
        finally:
            state.close_context()
            try:
                browser.close()
            except Exception:
                pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
