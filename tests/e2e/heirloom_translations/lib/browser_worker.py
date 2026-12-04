#!/usr/bin/env python3
"""
tests/e2e/heirloom_translations/lib/browser_worker.py

Pooled headless Chromium Playwright JSON-RPC worker for the Sarva-Dhāraṇī-Kośa
Heirloom Translations E2E Suite.

Design guarantees:
- Intentionally named `browser_worker.py` (NEVER `test_*.py` / `*_test.py`) so
  `/opt/pipx/bin/pytest` never collects it.
- Launches ONE headless Chromium instance on demand and isolates every scenario
  inside a fresh `BrowserContext` (clean `window.caches`, `localStorage`,
  clipboard spy, `console`/`pageerror` capture).
- Closes contexts & Chromium unconditionally on `shutdown`, stdin EOF, `SIGINT`,
  `SIGTERM`, and `SIGHUP` so Chromium processes NEVER orphan.
"""

from __future__ import annotations

import json
import re
import signal
import sys
import traceback
from typing import Any

from playwright.sync_api import Browser, BrowserContext, Page, Route, sync_playwright


class BrowserWorkerSession:
    def __init__(self, browser: Browser) -> None:
        self.browser = browser
        self.context: BrowserContext | None = None
        self.page: Page | None = None
        self.console_errors: list[str] = []
        self.page_errors: list[str] = []

    def close_context(self, _params: dict[str, Any] | None = None) -> dict[str, Any]:
        if self.context is not None:
            try:
                self.context.close()
            except Exception:
                pass
        self.context = None
        self.page = None
        self.console_errors = []
        self.page_errors = []
        return {"ok": True}

    def require_page(self) -> Page:
        if self.page is None:
            raise RuntimeError("No active page; call new_context first")
        return self.page

    def new_context(self, params: dict[str, Any]) -> dict[str, Any]:
        self.close_context()
        viewport = params.get("viewport") or {"width": 1280, "height": 900}
        ctx = self.browser.new_context(
            viewport=viewport,
            locale=str(params.get("locale") or "zh-CN"),
        )
        self.context = ctx

        reject_clipboard = bool(params.get("rejectClipboard", False))
        clipboard_script = (
            """
            (() => {
              window.__e2eClipboardLog = [];
              const rejectMode = """
            + ("true" if reject_clipboard else "false")
            + """;
              const spy = async (txt) => {
                if (rejectMode) {
                  throw new DOMException('Clipboard write permission denied', 'NotAllowedError');
                }
                window.__e2eClipboardLog.push(String(txt));
              };
              try {
                Object.defineProperty(navigator, 'clipboard', {
                  value: {
                    writeText: spy,
                    readText: async () => window.__e2eClipboardLog[window.__e2eClipboardLog.length - 1] || '',
                  },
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
        ctx.add_init_script(clipboard_script)

        if params.get("initScript"):
            ctx.add_init_script(str(params["initScript"]))

        if not bool(params.get("allowExternal", False)):
            external_re = re.compile(r"^https?://(?!127\.0\.0\.1(?::\d+)?/|localhost(?::\d+)?/)")

            def _block_external(route: Route) -> None:
                route.abort("blockedbyclient")

            ctx.route(external_re, _block_external)

        page = ctx.new_page()
        self.page = page

        page.on(
            "console",
            lambda msg: self.console_errors.append(msg.text)
            if msg.type == "error" and "ERR_BLOCKED_BY_CLIENT" not in msg.text
            else None,
        )
        page.on("pageerror", lambda err: self.page_errors.append(str(err)))

        url = params.get("url")
        if url:
            page.goto(str(url), wait_until=str(params.get("waitUntil") or "load"), timeout=20000)

        return {"ok": True}

    def goto(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        url = str(params["url"])
        wait_until = str(params.get("waitUntil") or "load")
        timeout = int(params.get("timeoutMs") or 20000)
        page.goto(url, wait_until=wait_until, timeout=timeout)
        return {"ok": True, "url": page.url}

    def eval_js(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        expr = str(params["expr"])
        if "arg" in params:
            val = page.evaluate(expr, params["arg"])
        else:
            val = page.evaluate(expr)
        return {"ok": True, "value": val}

    def fill(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        selector = str(params["selector"])
        value = str(params.get("value", ""))
        timeout = int(params.get("timeoutMs") or 8000)
        loc = page.locator(selector).first
        loc.wait_for(state="visible", timeout=timeout)
        loc.fill(value, timeout=timeout)
        wait_ms = int(params.get("waitMs") or 80)
        if wait_ms > 0:
            page.wait_for_timeout(wait_ms)
        return {"ok": True}

    def click(self, params: dict[str, Any]) -> dict[str, Any]:
        page = self.require_page()
        selector = str(params["selector"])
        timeout = int(params.get("timeoutMs") or 8000)
        loc = page.locator(selector).first
        loc.wait_for(state="visible", timeout=timeout)
        loc.click(timeout=timeout)
        wait_ms = int(params.get("waitMs") or 100)
        if wait_ms > 0:
            page.wait_for_timeout(wait_ms)
        return {"ok": True}

    def get_diagnostics(self, _params: dict[str, Any] | None = None) -> dict[str, Any]:
        clipboard_log: list[str] = []
        if self.page is not None:
            try:
                raw = self.page.evaluate("() => Array.isArray(window.__e2eClipboardLog) ? window.__e2eClipboardLog : []")
                if isinstance(raw, list):
                    clipboard_log = [str(x) for x in raw]
            except Exception:
                pass
        return {
            "ok": True,
            "consoleErrors": list(self.console_errors),
            "pageErrors": list(self.page_errors),
            "clipboardLog": clipboard_log,
        }


class _StopWorker(BaseException):
    """Signal-triggered clean exit exception that breaks PEP 475 stdin retry."""


def main() -> int:
    def _on_signal(_signum: int, _frame: Any) -> None:
        raise _StopWorker()

    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)
    if hasattr(signal, "SIGHUP"):
        signal.signal(signal.SIGHUP, _on_signal)

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
        )
        session = BrowserWorkerSession(browser)
        try:
            print(json.dumps({"ready": True}), flush=True)
            for raw_line in sys.stdin:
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
                        session.close_context()
                        print(json.dumps({"id": req_id, "ok": True}), flush=True)
                        break
                    if cmd == "ping":
                        print(json.dumps({"id": req_id, "ok": True, "pong": True}), flush=True)
                        continue

                    handler = getattr(session, str(cmd), None)
                    if not callable(handler):
                        raise ValueError(f"Unknown browser_worker command: {cmd!r}")
                    result = handler(params)
                    print(json.dumps({"id": req_id, **result}, ensure_ascii=False), flush=True)
                except _StopWorker:
                    break
                except Exception as exc:
                    print(
                        json.dumps(
                            {
                                "id": req_id,
                                "ok": False,
                                "error": f"{type(exc).__name__}: {exc}",
                                "trace": traceback.format_exc(limit=5),
                            },
                            ensure_ascii=False,
                        ),
                        flush=True,
                    )
        except _StopWorker:
            pass
        finally:
            session.close_context()
            try:
                browser.close()
            except Exception:
                pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
