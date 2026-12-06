"""
tests/unit/test_translation_backend.py

Milestone M4 (Amended) automated verification suite covering:
  - Part 1 (AC-1 Clean Revert Guard): Verifies no live `/api/translate` runtime
    endpoint or `translation_engine.py` remains in `hf-buddhist-qa-space/`
    (per User Steering Directive: offline pre-built translation database ONLY).
  - Part 2 (AC-2 / Contract 2): `scripts/deploy-hf-and-cf.sh` syntax (`bash -n`),
    unknown-flag rejection, `SIGTERM`/`SIGINT` immediate exit (`143`/`130`) +
    temp-dir cleanup, Static Space `delete_patterns` bloat fix & merits v2
    preservation, production workflow isolation, and real subprocess tests of
    `bash scripts/deploy-hf-and-cf.sh --sync-translations-only` against an
    ephemeral local HTTP server, stub `huggingface_hub`, and isolated `TMPDIR`
    (missing descriptor, empty bundles, malformed JSON/schema incl. port-only
    `https://:443/x`, idempotent remote version skip, `FORCE_SYNC_TRANSLATIONS=1`,
    `sizeBytes` mismatch, SHA-256 mismatch + temp cleanup, dotdot/absolute/
    symlink/hardlink tar-slip rejection, missing/mismatched `manifest.json.gz`,
    valid direct & `translations/`-wrapped & multi-bundle uploads).
  - Part 3 (AC-3): `vite.config.ts` `/translations/*` & `/hf-cdn/translations/*`
    static proxy configuration checks + live isolated Vite server verification
    of raw gzip headers (no double-gzip `Content-Encoding`), `HEAD`/`OPTIONS`/`405`,
    traversal / `%3f` / `%23` / `%7f` -> `400` JSON, symlink escape blocking,
    and upstream miss non-HTML / cache guard.
  - Part 4 (F18 / Contract 3): `scripts/package_translations_release.py`
    default non-`v*`, non-branch-colliding Release tag (`translations-cdn-v1`),
    `validate_release_tag` / `validate_gh_repo` / `resolve_git_remote_url`
    fail-closed guards, `git ls-remote --heads` branch-collision blocking
    (both mocked and real offline bare git repo), fail-closed error handling,
    offline raw-branch `--base-url` compatibility, `--check-ref-collision`,
    and end-to-end Contract 3 `deploy-hf-and-cf.sh --sync-translations-only`
    integration.
"""
from __future__ import annotations

import functools
import glob
import gzip
import hashlib
import http.client
import http.server
import io
import json
import os
import pathlib
import signal
import site
import socket
import subprocess
import sys
import tarfile
import threading
import time
import zlib
from typing import Any

import pytest

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
QA_SPACE_DIR = REPO_ROOT / "hf-buddhist-qa-space"
DEPLOY_SCRIPT = REPO_ROOT / "scripts" / "deploy-hf-and-cf.sh"
PROD_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "deploy-cloudflare-prod.yml"
PROD_DEPLOY_SCRIPT = REPO_ROOT / "scripts" / "deploy-cf-prod.sh"
VITE_CONFIG = REPO_ROOT / "vite.config.ts"


def _ensure_hf_hub_dep() -> None:
    """
    Bridge Python 3.x pyenv / user site-packages when pytest executes inside an
    isolated pipx venv (`/opt/pipx/venvs/pytest`) while `huggingface_hub` lives
    in the system pyenv / user-site of the same CPython major.minor ABI.
    """
    try:
        import huggingface_hub  # noqa: F401
        return
    except ImportError:
        pass

    ver = f"{sys.version_info.major}.{sys.version_info.minor}"
    candidates: list[str] = []
    try:
        user_site = site.getusersitepackages()
        if isinstance(user_site, str):
            candidates.append(user_site)
    except Exception:
        pass

    candidates.append(os.path.expanduser(f"~/.local/lib/python{ver}/site-packages"))
    candidates.extend(
        sorted(glob.glob(f"/opt/pyenv/versions/{ver}.*/lib/python{ver}/site-packages"), reverse=True)
    )

    for path_str in candidates:
        if path_str and os.path.isdir(path_str) and path_str not in sys.path:
            sys.path.append(path_str)


_ensure_hf_hub_dep()


# ---------------------------------------------------------------------------
# Part 1: AC-1 Clean Revert Guard (No Live `/api/translate` Runtime Endpoint)
# ---------------------------------------------------------------------------


def test_no_live_translate_endpoint_in_qa_space() -> None:
    assert not (QA_SPACE_DIR / "translation_engine.py").exists()
    app_text = (QA_SPACE_DIR / "app.py").read_text(encoding="utf-8")
    assert "/api/translate" not in app_text
    assert "translation_engine" not in app_text


# ---------------------------------------------------------------------------
# Part 2: Deploy Script Syntax, Signal Traps, Bloat Fix & Real CDN Sync Tests
# ---------------------------------------------------------------------------


def test_deploy_script_bash_syntax_and_unknown_flag_rejection() -> None:
    syntax = subprocess.run(
        ["bash", "-n", str(DEPLOY_SCRIPT)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert syntax.returncode == 0, syntax.stderr

    bad_flag = subprocess.run(
        ["bash", str(DEPLOY_SCRIPT), "--unknown-flag"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert bad_flag.returncode == 2


@pytest.mark.parametrize(("sig", "expected_rc"), [(signal.SIGTERM, 143), (signal.SIGINT, 130)])
def test_deploy_script_signal_trap_exits_immediately_and_cleans_tempdirs(
    tmp_path: pathlib.Path,
    sig: signal.Signals,
    expected_rc: int,
) -> None:
    script_text = DEPLOY_SCRIPT.read_text(encoding="utf-8")
    assert "trap cleanup_temp_dirs EXIT" in script_text
    assert "trap '' INT TERM" in script_text
    assert "trap 'handle_signal INT 130' INT" in script_text
    assert "trap 'handle_signal TERM 143' TERM" in script_text
    assert '"-fsSLg"' in script_text
    assert '"--connect-timeout", "30"' in script_text
    assert '"--", url' in script_text

    # Extract exact CLEANUP_DIRS + handle_signal + trap lines and verify live signal handling
    lines = script_text.splitlines()
    trap_start = next(i for i, ln in enumerate(lines) if ln.startswith("CLEANUP_DIRS=()"))
    trap_end = next(i for i, ln in enumerate(lines) if ln.startswith("trap 'handle_signal TERM 143' TERM")) + 1
    trap_snippet = "\n".join(lines[trap_start:trap_end])

    probe_dir = tmp_path / "registered_temp"
    probe_dir.mkdir()
    (probe_dir / "payload.bin").write_bytes(b"temporary")
    ready_file = tmp_path / "ready"
    sentinel_after = tmp_path / "should_not_exist_after_signal"

    harness = tmp_path / "signal_harness.sh"
    harness.write_text(
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        f"{trap_snippet}\n"
        f'CLEANUP_DIRS+=("{probe_dir}")\n'
        "sleep 30 &\n"
        "ACTIVE_CHILD_PID=$!\n"
        f'touch "{ready_file}"\n'
        'wait "${ACTIVE_CHILD_PID}"\n'
        f'touch "{sentinel_after}"\n',
        encoding="utf-8",
    )

    proc = subprocess.Popen(
        ["bash", str(harness)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    try:
        deadline = time.monotonic() + 5.0
        while not ready_file.exists() and time.monotonic() < deadline:
            time.sleep(0.02)
        assert ready_file.exists(), "Signal test harness failed to become ready"

        proc.send_signal(sig)
        rc = proc.wait(timeout=5.0)
    finally:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        if proc.stdout:
            proc.stdout.close()
        if proc.stderr:
            proc.stderr.close()

    assert rc == expected_rc, f"Expected exit code {expected_rc} on {sig.name}, got {rc}"
    assert not sentinel_after.exists(), "Script continued executing commands after signal!"
    assert not probe_dir.exists(), "Registered temp dir in CLEANUP_DIRS was not cleaned up!"


def test_deploy_script_static_space_delete_patterns_and_merits_v2_preservation() -> None:
    import re

    script_text = DEPLOY_SCRIPT.read_text(encoding="utf-8")

    # 1. Static Space upload_folder includes exact delete_patterns
    m_dp = re.search(r'repo_type="space"[\s\S]{0,200}?delete_patterns=\[(.*?)\]', script_text, re.S)
    assert m_dp is not None, "Static Space upload_folder delete_patterns missing"
    space_delete_patterns = re.findall(r'"([^"]+)"', m_dp.group(1))
    assert "assets/*" in space_delete_patterns
    assert "corpus/shard-*.json" in space_delete_patterns
    assert "corpus/merits-index-v2.json.gz" not in space_delete_patterns
    assert "corpus/merits-catalog-patch.json.gz" not in space_delete_patterns

    # 2. Verify huggingface_hub.utils.filter_repo_objects (or stdlib fnmatch equivalent) on Static Space paths
    try:
        from huggingface_hub.utils import filter_repo_objects
    except ImportError:
        import fnmatch

        def filter_repo_objects(  # type: ignore[misc]
            items: list[str],
            *,
            allow_patterns: list[str] | str | None = None,
        ):
            patterns = (
                [allow_patterns]
                if isinstance(allow_patterns, str)
                else list(allow_patterns or [])
            )
            for item in items:
                if any(fnmatch.fnmatch(item, pat) for pat in patterns):
                    yield item

    sample_space_files = [
        ".gitattributes",
        "README.md",
        "_headers",
        "index.html",
        "assets/index-oldhash.js",
        "assets/vendor-oldhash.js",
        "fonts/siddham.woff2",
        "data/catalog.json",
        "corpus/shard-12db.json",
        "corpus/shard-12db.json.gz",
        "corpus/shard-curated.json",
        "corpus/shard-curated.json.gz",
        "corpus/merits-index-v2.json.gz",
        "corpus/merits-catalog-patch.json.gz",
    ]
    matched = list(
        filter_repo_objects(
            sample_space_files,
            allow_patterns=space_delete_patterns,
        )
    )
    assert "assets/index-oldhash.js" in matched
    assert "assets/vendor-oldhash.js" in matched
    assert "corpus/shard-12db.json" in matched
    assert "corpus/shard-curated.json" in matched
    assert "corpus/shard-curated.json.gz" in matched
    # Phase 2A (#24): Static Space prunes stale corpus/shard-*.json.gz before atomically uploading fresh dist/corpus/*.json.gz
    assert "corpus/shard-12db.json.gz" in matched
    assert "corpus/merits-index-v2.json.gz" not in matched
    assert "corpus/merits-catalog-patch.json.gz" not in matched
    assert "README.md" not in matched
    assert "index.html" not in matched

    # 3. Merits v2 corpus sync & translations Model Hub isolation checks
    assert 'folder_path="public/corpus"' in script_text
    assert 'path_in_repo="corpus"' in script_text
    assert 'path_in_repo="translations"' in script_text
    assert 'sync_translations_to_hf "${MODEL_ID}" "${TRANSLATIONS_RELEASE_FILE}"' in script_text

    # 4. Production workflow read-only isolation check
    prod_text = PROD_WORKFLOW.read_text(encoding="utf-8")
    assert "production" in prod_text
    assert "deploy-hf-and-cf.sh" not in prod_text
    assert PROD_DEPLOY_SCRIPT.is_file()


def _write_stub_huggingface_hub(
    stub_dir: pathlib.Path,
    calls_log: pathlib.Path,
    *,
    remote_manifest: dict[str, Any] | None = None,
) -> None:
    stub_dir.mkdir(parents=True, exist_ok=True)
    remote_manifest_path = stub_dir / "remote_manifest.json.gz"
    if remote_manifest is not None:
        with gzip.open(remote_manifest_path, "wt", encoding="utf-8") as fh:
            json.dump(remote_manifest, fh, ensure_ascii=False)

    stub_code = f"""
import json
import pathlib
import shutil

CALLS_LOG = pathlib.Path({str(calls_log)!r})
REMOTE_MANIFEST = pathlib.Path({str(remote_manifest_path)!r})
HAS_REMOTE = {remote_manifest is not None!r}


def _record(event: dict) -> None:
    existing = []
    if CALLS_LOG.exists():
        existing = json.loads(CALLS_LOG.read_text(encoding="utf-8"))
    existing.append(event)
    CALLS_LOG.write_text(json.dumps(existing, ensure_ascii=False, indent=2), encoding="utf-8")


class HfApi:
    def __init__(self, token=None):
        self.token = token

    def file_exists(self, repo_id, filename, repo_type=None):
        _record({{"op": "file_exists", "repo_id": repo_id, "filename": filename, "repo_type": repo_type}})
        return bool(HAS_REMOTE and filename == "translations/manifest.json.gz")

    def hf_hub_download(self, repo_id, filename, repo_type=None, cache_dir=None, force_download=False):
        _record({{
            "op": "hf_hub_download",
            "repo_id": repo_id,
            "filename": filename,
            "repo_type": repo_type,
            "force_download": force_download,
        }})
        if not HAS_REMOTE:
            raise FileNotFoundError(filename)
        out_dir = pathlib.Path(cache_dir or ".")
        out_dir.mkdir(parents=True, exist_ok=True)
        dest = out_dir / "downloaded_manifest.json.gz"
        shutil.copy2(REMOTE_MANIFEST, dest)
        return str(dest)

    def repo_info(self, repo_id, repo_type=None):
        _record({{"op": "repo_info", "repo_id": repo_id, "repo_type": repo_type}})
        return {{"id": repo_id, "type": repo_type}}

    def create_repo(self, repo_id, repo_type=None, exist_ok=True, private=False):
        _record({{"op": "create_repo", "repo_id": repo_id, "repo_type": repo_type}})

    def upload_folder(self, folder_path, repo_id, repo_type=None, path_in_repo=None, **kwargs):
        root = pathlib.Path(folder_path)
        files = sorted(
            str(p.relative_to(root).as_posix())
            for p in root.rglob("*")
            if p.is_file()
        )
        _record({{
            "op": "upload_folder",
            "repo_id": repo_id,
            "repo_type": repo_type,
            "path_in_repo": path_in_repo,
            "files": files,
            "delete_patterns": kwargs.get("delete_patterns"),
            "commit_message": kwargs.get("commit_message"),
        }})
"""
    (stub_dir / "huggingface_hub.py").write_text(stub_code, encoding="utf-8")


def _run_translations_sync(
    tmp_path: pathlib.Path,
    release_file: pathlib.Path,
    *,
    remote_manifest: dict[str, Any] | None = None,
    extra_env: dict[str, str] | None = None,
) -> tuple[subprocess.CompletedProcess[str], list[dict[str, Any]], pathlib.Path]:
    stub_dir = tmp_path / "stub_site"
    calls_log = tmp_path / "hf_calls.json"
    isolated_tmp = tmp_path / "isolated_tmp"
    isolated_tmp.mkdir(parents=True, exist_ok=True)
    _write_stub_huggingface_hub(stub_dir, calls_log, remote_manifest=remote_manifest)

    env = os.environ.copy()
    env["PYTHONPATH"] = f"{stub_dir}:{env.get('PYTHONPATH', '')}".rstrip(":")
    env["TMPDIR"] = str(isolated_tmp)
    env["TRANSLATIONS_RELEASE_FILE"] = str(release_file)
    env["HF_TOKEN"] = "hf_test_stub_token"
    if extra_env:
        env.update(extra_env)

    proc = subprocess.run(
        ["bash", str(DEPLOY_SCRIPT), "--sync-translations-only"],
        cwd=str(REPO_ROOT),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    calls = json.loads(calls_log.read_text(encoding="utf-8")) if calls_log.exists() else []
    return proc, calls, isolated_tmp


def _build_tar_gz(archive_path: pathlib.Path, entries: dict[str, bytes]) -> tuple[str, int]:
    with tarfile.open(archive_path, mode="w:gz") as tf:
        for arcname, raw_bytes in entries.items():
            info = tarfile.TarInfo(name=arcname)
            info.size = len(raw_bytes)
            tf.addfile(info, io.BytesIO(raw_bytes))
    data = archive_path.read_bytes()
    return hashlib.sha256(data).hexdigest(), len(data)


class _CountingHTTPHandler(http.server.SimpleHTTPRequestHandler):
    request_counter: list[str] = []

    def do_GET(self) -> None:
        self.request_counter.append(self.path)
        super().do_GET()

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return


class _LocalBundleServer:
    def __init__(self, directory: pathlib.Path) -> None:
        self.directory = directory
        self.requests: list[str] = []
        handler_cls = type(
            "_BoundHandler",
            (_CountingHTTPHandler,),
            {"request_counter": self.requests},
        )
        handler = functools.partial(handler_cls, directory=str(directory))
        self._httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.port = self._httpd.server_address[1]
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def __enter__(self) -> "_LocalBundleServer":
        self._thread.start()
        return self

    def __exit__(self, *_exc: Any) -> None:
        self._httpd.shutdown()
        self._httpd.server_close()
        self._thread.join(timeout=5)


def test_translations_sync_skips_cleanly_when_descriptor_missing(tmp_path: pathlib.Path) -> None:
    missing_file = tmp_path / "nonexistent-translations-release.json"
    proc, calls, isolated_tmp = _run_translations_sync(tmp_path, missing_file)
    assert proc.returncode == 0, proc.stderr
    assert calls == []
    assert list(isolated_tmp.iterdir()) == []


def test_translations_sync_skips_cleanly_when_bundles_empty(tmp_path: pathlib.Path) -> None:
    release_file = tmp_path / "release.json"
    release_file.write_text(json.dumps({"version": "1.0.0", "bundles": []}), encoding="utf-8")
    proc, calls, isolated_tmp = _run_translations_sync(tmp_path, release_file)
    assert proc.returncode == 0, proc.stderr
    assert calls == []
    assert list(isolated_tmp.iterdir()) == []


@pytest.mark.parametrize(
    "bad_content",
    [
        "{not-json",
        json.dumps({"bundles": []}),
        json.dumps({"version": "1.0.0", "bundles": "not-a-list"}),
        json.dumps(
            {
                "version": "1.0.0",
                "bundles": [{"name": "a.tar.gz", "url": "https://example.com/a.tar.gz", "sha256": "short"}],
            }
        ),
        json.dumps(
            {
                "version": "1.0.0",
                "bundles": [
                    {
                        "name": "a.tar.gz",
                        "url": "http://evil.example.com/a.tar.gz",
                        "sha256": "a" * 64,
                    }
                ],
            }
        ),
        json.dumps(
            {
                "version": "1.0.0",
                "bundles": [
                    {
                        "name": "a.tar.gz",
                        "url": "https://example.com/a.tar.gz",
                        "sha256": "a" * 64,
                        "sizeBytes": True,
                    }
                ],
            }
        ),
        json.dumps(
            {
                "version": "1.0.0",
                "bundles": [
                    {
                        "name": "a.tar.gz",
                        "url": "https://example.com/a.tar.gz",
                        "sha256": "a" * 64,
                        "sizeBytes": -1,
                    }
                ],
            }
        ),
        json.dumps(
            {
                "version": "1.0.0",
                "bundles": [
                    {
                        "name": "port-only.tar.gz",
                        "url": "https://:443/x",
                        "sha256": "a" * 64,
                    }
                ],
            }
        ),
    ],
)
def test_translations_sync_rejects_malformed_descriptor(
    tmp_path: pathlib.Path,
    bad_content: str,
) -> None:
    release_file = tmp_path / "bad-release.json"
    release_file.write_text(bad_content, encoding="utf-8")
    proc, calls, isolated_tmp = _run_translations_sync(tmp_path, release_file)
    assert proc.returncode != 0
    assert not any(c["op"] == "upload_folder" for c in calls)
    assert list(isolated_tmp.iterdir()) == []


def test_translations_sync_rejects_port_only_https_url_at_validation(tmp_path: pathlib.Path) -> None:
    release_file = tmp_path / "port-only.json"
    release_file.write_text(
        json.dumps(
            {
                "version": "1.0.0",
                "bundles": [
                    {
                        "name": "bad-host.tar.gz",
                        "url": "https://:443/x",
                        "sha256": "a" * 64,
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    proc, calls, isolated_tmp = _run_translations_sync(tmp_path, release_file)
    assert proc.returncode != 0
    assert "missing host" in proc.stderr.lower()
    assert calls == []
    assert list(isolated_tmp.iterdir()) == []


def test_translations_sync_idempotent_skip_when_remote_version_matches(
    tmp_path: pathlib.Path,
) -> None:
    serve_dir = tmp_path / "serve"
    serve_dir.mkdir()
    bundle_path = serve_dir / "bundle.tar.gz"
    sha, size = _build_tar_gz(bundle_path, {"manifest.json.gz": gzip.compress(b"{}")})

    with _LocalBundleServer(serve_dir) as srv:
        release_file = tmp_path / "release.json"
        release_file.write_text(
            json.dumps(
                {
                    "version": "1.0.0",
                    "bundles": [
                        {
                            "name": "translations-v1.tar.gz",
                            "url": f"{srv.base_url}/bundle.tar.gz",
                            "sha256": sha,
                            "sizeBytes": size,
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        proc, calls, isolated_tmp = _run_translations_sync(
            tmp_path,
            release_file,
            remote_manifest={"version": "1.0.0", "languages": ["zh-modern"], "scriptures": {}},
        )
        assert proc.returncode == 0, proc.stderr
        assert srv.requests == []
        assert not any(c["op"] == "upload_folder" for c in calls)
        assert any(c["op"] == "hf_hub_download" for c in calls)
        assert list(isolated_tmp.iterdir()) == []


def test_translations_sync_force_sync_bypasses_matching_remote_version(tmp_path: pathlib.Path) -> None:
    serve_dir = tmp_path / "serve"
    serve_dir.mkdir()
    bundle_path = serve_dir / "bundle.tar.gz"
    manifest_obj = {
        "version": "1.0.0",
        "languages": ["zh-modern"],
        "scriptures": {"T20n1153": ["zh-modern"]},
    }
    sha, size = _build_tar_gz(
        bundle_path,
        {
            "manifest.json.gz": gzip.compress(json.dumps(manifest_obj).encode("utf-8")),
            "zh-modern/T/T20n1153.json.gz": gzip.compress(b"{}"),
        },
    )

    with _LocalBundleServer(serve_dir) as srv:
        release_file = tmp_path / "release.json"
        release_file.write_text(
            json.dumps(
                {
                    "version": "1.0.0",
                    "bundles": [
                        {
                            "name": "bundle.tar.gz",
                            "url": f"{srv.base_url}/bundle.tar.gz",
                            "sha256": sha,
                            "sizeBytes": size,
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        proc, calls, isolated_tmp = _run_translations_sync(
            tmp_path,
            release_file,
            remote_manifest=manifest_obj,
            extra_env={"FORCE_SYNC_TRANSLATIONS": "1"},
        )
        assert proc.returncode == 0, proc.stderr
        assert not any(c["op"] == "hf_hub_download" for c in calls)
        uploads = [c for c in calls if c["op"] == "upload_folder"]
        assert len(uploads) == 1
        assert uploads[0]["files"] == ["manifest.json.gz", "zh-modern/T/T20n1153.json.gz"]
        assert list(isolated_tmp.iterdir()) == []


def test_translations_sync_aborts_on_size_bytes_mismatch(tmp_path: pathlib.Path) -> None:
    serve_dir = tmp_path / "serve"
    serve_dir.mkdir()
    bundle_path = serve_dir / "bundle.tar.gz"
    sha, size = _build_tar_gz(
        bundle_path,
        {
            "manifest.json.gz": gzip.compress(
                json.dumps({"version": "1.0.0", "languages": ["zh-modern"], "scriptures": {}}).encode()
            )
        },
    )

    with _LocalBundleServer(serve_dir) as srv:
        release_file = tmp_path / "release.json"
        release_file.write_text(
            json.dumps(
                {
                    "version": "1.0.0",
                    "bundles": [
                        {
                            "name": "bundle.tar.gz",
                            "url": f"{srv.base_url}/bundle.tar.gz",
                            "sha256": sha,
                            "sizeBytes": size + 1,
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        proc, calls, isolated_tmp = _run_translations_sync(tmp_path, release_file)
        assert proc.returncode != 0
        assert "size mismatch" in proc.stderr.lower()
        assert not any(c["op"] == "upload_folder" for c in calls)
        assert list(isolated_tmp.iterdir()) == []


def test_translations_sync_aborts_on_sha256_mismatch_and_cleans_tempdir(
    tmp_path: pathlib.Path,
) -> None:
    serve_dir = tmp_path / "serve"
    serve_dir.mkdir()
    bundle_path = serve_dir / "bundle.tar.gz"
    _sha, size = _build_tar_gz(
        bundle_path,
        {
            "manifest.json.gz": gzip.compress(
                json.dumps({"version": "1.0.0", "languages": ["zh-modern"], "scriptures": {}}).encode()
            )
        },
    )

    with _LocalBundleServer(serve_dir) as srv:
        release_file = tmp_path / "release.json"
        release_file.write_text(
            json.dumps(
                {
                    "version": "1.0.0",
                    "bundles": [
                        {
                            "name": "translations-v1.tar.gz",
                            "url": f"{srv.base_url}/bundle.tar.gz",
                            "sha256": "0" * 64,
                            "sizeBytes": size,
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        proc, calls, isolated_tmp = _run_translations_sync(tmp_path, release_file)
        assert proc.returncode != 0
        assert "sha-256 mismatch" in proc.stderr.lower()
        assert not any(c["op"] == "upload_folder" for c in calls)
        assert list(isolated_tmp.iterdir()) == []


@pytest.mark.parametrize("attack_kind", ["dotdot", "absolute", "symlink", "hardlink"])
def test_translations_sync_rejects_tar_traversal_symlinks_and_hardlinks(
    tmp_path: pathlib.Path,
    attack_kind: str,
) -> None:
    serve_dir = tmp_path / "serve"
    serve_dir.mkdir()
    archive_path = serve_dir / "evil.tar.gz"
    escaped_probe = tmp_path / "isolated_tmp" / "escaped.txt"

    with tarfile.open(archive_path, mode="w:gz") as tf:
        if attack_kind == "dotdot":
            info = tarfile.TarInfo(name="../escaped.txt")
            data = b"pwned"
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))
        elif attack_kind == "absolute":
            info = tarfile.TarInfo(name="/tmp/sarva_should_never_write.txt")
            data = b"pwned"
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))
        elif attack_kind == "symlink":
            info = tarfile.TarInfo(name="manifest.json.gz")
            info.type = tarfile.SYMTYPE
            info.linkname = "/etc/passwd"
            tf.addfile(info)
        elif attack_kind == "hardlink":
            info = tarfile.TarInfo(name="manifest.json.gz")
            info.type = tarfile.LNKTYPE
            info.linkname = "/etc/passwd"
            tf.addfile(info)

    raw = archive_path.read_bytes()
    sha = hashlib.sha256(raw).hexdigest()

    with _LocalBundleServer(serve_dir) as srv:
        release_file = tmp_path / "release.json"
        release_file.write_text(
            json.dumps(
                {
                    "version": "1.0.0",
                    "bundles": [
                        {
                            "name": "evil.tar.gz",
                            "url": f"{srv.base_url}/evil.tar.gz",
                            "sha256": sha,
                            "sizeBytes": len(raw),
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        proc, calls, isolated_tmp = _run_translations_sync(tmp_path, release_file)
        assert proc.returncode != 0
        assert not any(c["op"] == "upload_folder" for c in calls)
        assert not escaped_probe.exists()
        assert not pathlib.Path("/tmp/sarva_should_never_write.txt").exists()
        assert list(isolated_tmp.iterdir()) == []


@pytest.mark.parametrize("failure_mode", ["missing_manifest", "version_mismatch"])
def test_translations_sync_aborts_on_missing_or_mismatched_manifest(
    tmp_path: pathlib.Path,
    failure_mode: str,
) -> None:
    serve_dir = tmp_path / "serve"
    serve_dir.mkdir()
    bundle_path = serve_dir / "bundle.tar.gz"

    if failure_mode == "missing_manifest":
        entries = {"zh-modern/T/T20n1153.json.gz": gzip.compress(b"{}")}
    else:
        entries = {
            "manifest.json.gz": gzip.compress(
                json.dumps(
                    {"version": "0.9.9", "languages": ["zh-modern"], "scriptures": {"T20n1153": ["zh-modern"]}}
                ).encode("utf-8")
            )
        }

    sha, size = _build_tar_gz(bundle_path, entries)

    with _LocalBundleServer(serve_dir) as srv:
        release_file = tmp_path / "release.json"
        release_file.write_text(
            json.dumps(
                {
                    "version": "1.2.0",
                    "bundles": [
                        {
                            "name": "bundle.tar.gz",
                            "url": f"{srv.base_url}/bundle.tar.gz",
                            "sha256": sha,
                            "sizeBytes": size,
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        proc, calls, isolated_tmp = _run_translations_sync(tmp_path, release_file)
        assert proc.returncode != 0
        assert not any(c["op"] == "upload_folder" for c in calls)
        assert list(isolated_tmp.iterdir()) == []


@pytest.mark.parametrize("prefix", ["", "translations/"])
def test_translations_sync_downloads_verifies_unpacks_and_uploads_valid_bundles(
    tmp_path: pathlib.Path,
    prefix: str,
) -> None:
    serve_dir = tmp_path / "serve"
    serve_dir.mkdir()
    bundle_path = serve_dir / "translations-v1.2.0.tar.gz"

    manifest_obj = {
        "version": "1.2.0",
        "generatedAt": "2026-12-01T10:00:00Z",
        "models": {"zh-modern": "Qwen/Qwen3.5-122B-A10B"},
        "languages": ["zh-modern", "en"],
        "scriptures": {"T20n1153": ["zh-modern", "en"]},
        "counts": {"zh-modern": 1, "en": 1},
    }
    scripture_obj = {
        "id": "T20n1153",
        "lang": "zh-modern",
        "title": "大随求陀罗尼经",
        "model": "Qwen/Qwen3.5-122B-A10B",
        "standard": "academic-v1",
        "generatedAt": "2026-12-01T10:00:00Z",
        "paragraphs": [["h", "卷上"], ["t", "我曾听闻"], ["d", "oṃ svāhā"]],
    }

    sha, size = _build_tar_gz(
        bundle_path,
        {
            f"{prefix}manifest.json.gz": gzip.compress(
                json.dumps(manifest_obj, ensure_ascii=False).encode("utf-8")
            ),
            f"{prefix}zh-modern/T/T20n1153.json.gz": gzip.compress(
                json.dumps(scripture_obj, ensure_ascii=False).encode("utf-8")
            ),
        },
    )

    with _LocalBundleServer(serve_dir) as srv:
        release_file = tmp_path / "release.json"
        release_file.write_text(
            json.dumps(
                {
                    "version": "1.2.0",
                    "bundles": [
                        {
                            "name": "../../ignored-unsafe-name.tar.gz",
                            "url": f"{srv.base_url}/translations-v1.2.0.tar.gz",
                            "sha256": sha.upper(),
                            "sizeBytes": size,
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        proc, calls, isolated_tmp = _run_translations_sync(
            tmp_path,
            release_file,
            remote_manifest={"version": "1.0.0", "languages": ["zh-modern"], "scriptures": {}},
        )
        assert proc.returncode == 0, proc.stderr

        uploads = [c for c in calls if c["op"] == "upload_folder"]
        assert len(uploads) == 1
        up = uploads[0]
        assert up["repo_id"] == "bhrum108/sarva-dharani-kosa-tts"
        assert up["repo_type"] == "model"
        assert up["path_in_repo"] == "translations"
        assert up["delete_patterns"] == ["*"]
        assert up["files"] == ["manifest.json.gz", "zh-modern/T/T20n1153.json.gz"]

        # Ensure zero pollution of public/translations or dist/translations and clean TMPDIR
        assert not (REPO_ROOT / "public" / "translations").exists()
        assert not (REPO_ROOT / "dist" / "translations").exists()
        assert list(isolated_tmp.iterdir()) == []


@pytest.mark.parametrize("prefix", ["", "translations/"])
def test_translations_sync_multi_bundle_merges_cleanly(
    tmp_path: pathlib.Path,
    prefix: str,
) -> None:
    serve_dir = tmp_path / "serve"
    serve_dir.mkdir()
    manifest_obj = {
        "version": "2.0.0",
        "languages": ["zh-modern", "en"],
        "scriptures": {"T20n1153": ["zh-modern", "en"]},
    }
    b1_path = serve_dir / "bundle-zh.tar.gz"
    b2_path = serve_dir / "bundle-en.tar.gz"
    sha1, size1 = _build_tar_gz(
        b1_path,
        {
            f"{prefix}manifest.json.gz": gzip.compress(json.dumps(manifest_obj).encode("utf-8")),
            f"{prefix}zh-modern/T/T20n1153.json.gz": gzip.compress(b'{"lang":"zh-modern"}'),
        },
    )
    sha2, size2 = _build_tar_gz(
        b2_path,
        {
            f"{prefix}en/T/T20n1153.json.gz": gzip.compress(b'{"lang":"en"}'),
        },
    )

    with _LocalBundleServer(serve_dir) as srv:
        release_file = tmp_path / "release-multi.json"
        release_file.write_text(
            json.dumps(
                {
                    "version": "2.0.0",
                    "bundles": [
                        {
                            "name": "bundle-zh.tar.gz",
                            "url": f"{srv.base_url}/bundle-zh.tar.gz",
                            "sha256": sha1,
                            "sizeBytes": size1,
                        },
                        {
                            "name": "bundle-en.tar.gz",
                            "url": f"{srv.base_url}/bundle-en.tar.gz",
                            "sha256": sha2,
                            "sizeBytes": size2,
                        },
                    ],
                }
            ),
            encoding="utf-8",
        )
        proc, calls, isolated_tmp = _run_translations_sync(tmp_path, release_file)
        assert proc.returncode == 0, proc.stderr
        uploads = [c for c in calls if c["op"] == "upload_folder"]
        assert len(uploads) == 1
        assert uploads[0]["repo_id"] == "bhrum108/sarva-dharani-kosa-tts"
        assert uploads[0]["path_in_repo"] == "translations"
        assert uploads[0]["files"] == [
            "en/T/T20n1153.json.gz",
            "manifest.json.gz",
            "zh-modern/T/T20n1153.json.gz",
        ]
        assert list(isolated_tmp.iterdir()) == []


@pytest.mark.parametrize(
    "case",
    [
        "direct_then_wrapped_no_manifest",
        "direct_then_wrapped_with_manifest",
        "wrapped_then_direct_no_manifest",
        "wrapped_nested_translations",
    ],
)
def test_translations_sync_rejects_mixed_direct_then_wrapped_layouts(
    tmp_path: pathlib.Path,
    case: str,
) -> None:
    serve_dir = tmp_path / "serve"
    serve_dir.mkdir()
    manifest_gz = gzip.compress(
        json.dumps(
            {
                "version": "2.1.0",
                "languages": ["zh-modern", "en"],
                "scriptures": {"T20n1153": ["zh-modern", "en"]},
            }
        ).encode("utf-8")
    )

    if case == "direct_then_wrapped_no_manifest":
        bundle_defs = [
            {
                "manifest.json.gz": manifest_gz,
                "zh-modern/T/T20n1153.json.gz": gzip.compress(b'{"lang":"zh-modern"}'),
            },
            {
                "translations/en/T/T20n1153.json.gz": gzip.compress(b'{"lang":"en"}'),
            },
        ]
    elif case == "direct_then_wrapped_with_manifest":
        bundle_defs = [
            {
                "manifest.json.gz": manifest_gz,
                "zh-modern/T/T20n1153.json.gz": gzip.compress(b'{"lang":"zh-modern"}'),
            },
            {
                "translations/manifest.json.gz": manifest_gz,
                "translations/en/T/T20n1153.json.gz": gzip.compress(b'{"lang":"en"}'),
            },
        ]
    elif case == "wrapped_then_direct_no_manifest":
        bundle_defs = [
            {
                "translations/manifest.json.gz": manifest_gz,
                "translations/zh-modern/T/T20n1153.json.gz": gzip.compress(b'{"lang":"zh-modern"}'),
            },
            {
                "en/T/T20n1153.json.gz": gzip.compress(b'{"lang":"en"}'),
            },
        ]
    else:
        bundle_defs = [
            {
                "translations/manifest.json.gz": manifest_gz,
                "translations/translations/en/T/T20n1153.json.gz": gzip.compress(b'{"lang":"en"}'),
            }
        ]

    descriptor_bundles: list[dict[str, Any]] = []
    with _LocalBundleServer(serve_dir) as srv:
        for idx, entries in enumerate(bundle_defs):
            archive_name = f"bundle-{idx}.tar.gz"
            sha, size = _build_tar_gz(serve_dir / archive_name, entries)
            descriptor_bundles.append(
                {
                    "name": archive_name,
                    "url": f"{srv.base_url}/{archive_name}",
                    "sha256": sha,
                    "sizeBytes": size,
                }
            )
        release_file = tmp_path / "release-mixed.json"
        release_file.write_text(
            json.dumps({"version": "2.1.0", "bundles": descriptor_bundles}),
            encoding="utf-8",
        )
        proc, calls, isolated_tmp = _run_translations_sync(tmp_path, release_file)
        assert proc.returncode == 1, f"{case}: expected rc=1, got {proc.returncode}; stderr={proc.stderr}"
        assert "consistent root layout" in proc.stderr.lower()
        assert not any(c["op"] == "upload_folder" for c in calls)
        assert list(isolated_tmp.iterdir()) == []


class _SlowBundleServer:
    """Ephemeral HTTP server serving `/slow.tar.gz` gated by a threading.Event."""

    def __init__(self, payload: bytes) -> None:
        self.payload = payload
        self.request_started = threading.Event()
        self.release_event = threading.Event()
        started = self.request_started
        release = self.release_event

        class _SlowHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                started.set()
                if not release.wait(timeout=10.0):
                    return
                try:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/gzip")
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                except (BrokenPipeError, ConnectionResetError, OSError):
                    return

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

        self._httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _SlowHandler)
        self._httpd.daemon_threads = True
        self.port = self._httpd.server_address[1]
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def __enter__(self) -> "_SlowBundleServer":
        self._thread.start()
        return self

    def __exit__(self, *_exc: Any) -> None:
        self.release_event.set()
        self._httpd.shutdown()
        self._httpd.server_close()
        self._thread.join(timeout=5)


@pytest.mark.parametrize(
    ("sig", "expected_rc", "release_after_signal"),
    [
        (signal.SIGTERM, 143, False),
        (signal.SIGINT, 130, False),
        (signal.SIGTERM, 143, True),
    ],
)
def test_translations_sync_direct_pid_sigterm_and_sigint_abort_immediately(
    tmp_path: pathlib.Path,
    sig: signal.Signals,
    expected_rc: int,
    release_after_signal: bool,
) -> None:
    manifest_obj = {
        "version": "3.0.0",
        "languages": ["zh-modern"],
        "scriptures": {"T20n1153": ["zh-modern"]},
    }
    tar_path = tmp_path / "slow.tar.gz"
    sha, size = _build_tar_gz(
        tar_path,
        {
            "manifest.json.gz": gzip.compress(json.dumps(manifest_obj).encode("utf-8")),
            "zh-modern/T/T20n1153.json.gz": gzip.compress(b'{"lang":"zh-modern"}'),
        },
    )
    payload = tar_path.read_bytes()

    stub_dir = tmp_path / "stub_site"
    calls_log = tmp_path / "hf_calls.json"
    isolated_tmp = tmp_path / "isolated_tmp"
    isolated_tmp.mkdir(parents=True, exist_ok=True)
    _write_stub_huggingface_hub(stub_dir, calls_log, remote_manifest=None)

    with _SlowBundleServer(payload) as srv:
        release_file = tmp_path / "release-slow.json"
        release_file.write_text(
            json.dumps(
                {
                    "version": "3.0.0",
                    "bundles": [
                        {
                            "name": "slow.tar.gz",
                            "url": f"{srv.base_url}/slow.tar.gz",
                            "sha256": sha,
                            "sizeBytes": size,
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )

        env = os.environ.copy()
        env["PYTHONPATH"] = f"{stub_dir}:{env.get('PYTHONPATH', '')}".rstrip(":")
        env["TMPDIR"] = str(isolated_tmp)
        env["TRANSLATIONS_RELEASE_FILE"] = str(release_file)
        env["HF_TOKEN"] = "hf_test_stub_token"

        proc = subprocess.Popen(
            ["bash", str(DEPLOY_SCRIPT), "--sync-translations-only"],
            cwd=str(REPO_ROOT),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
        release_timer: threading.Timer | None = None
        try:
            assert srv.request_started.wait(timeout=8.0), "curl never contacted local slow HTTP server"
            assert list(isolated_tmp.iterdir()), "Expected active temp dir in TMPDIR while downloading"

            t0 = time.monotonic()
            # Direct-PID signal (NOT process-group killpg)
            os.kill(proc.pid, sig)
            if release_after_signal:
                # Simulate delayed-release race: release valid tarball shortly after SIGTERM
                release_timer = threading.Timer(0.15, srv.release_event.set)
                release_timer.daemon = True
                release_timer.start()
            rc = proc.wait(timeout=2.5)
            elapsed = time.monotonic() - t0

            # Confirm bash waited for python3 and python3 reaped curl (zero orphaned children)
            with pytest.raises(ProcessLookupError):
                os.killpg(proc.pid, 0)
        finally:
            if release_timer is not None:
                release_timer.cancel()
            srv.release_event.set()
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            if proc.stdout:
                proc.stdout.close()
            if proc.stderr:
                proc.stderr.close()

    calls = json.loads(calls_log.read_text(encoding="utf-8")) if calls_log.exists() else []
    assert rc == expected_rc, f"Expected exit {expected_rc} on direct-PID {sig.name}, got {rc}"
    assert elapsed < 2.5, f"Direct-PID {sig.name} took too long: {elapsed:.2f}s"
    assert not any(c["op"] == "upload_folder" for c in calls), f"Upload executed after {sig.name}!"
    assert list(isolated_tmp.iterdir()) == [], f"Leaked temp dirs: {list(isolated_tmp.iterdir())}"


@pytest.mark.parametrize("bad_url", ["https://[invalid/x", "https://example.com:99999/x"])
def test_translations_sync_rejects_invalid_ipv6_url_cleanly(
    tmp_path: pathlib.Path,
    bad_url: str,
) -> None:
    release_file = tmp_path / "invalid-url.json"
    release_file.write_text(
        json.dumps(
            {
                "version": "1.0.0",
                "bundles": [
                    {
                        "name": "bad-url.tar.gz",
                        "url": bad_url,
                        "sha256": "a" * 64,
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    proc, calls, isolated_tmp = _run_translations_sync(tmp_path, release_file)
    assert proc.returncode == 1
    assert "invalid" in proc.stderr.lower()
    assert "Traceback" not in proc.stderr
    assert calls == []
    assert list(isolated_tmp.iterdir()) == []


def test_translations_sync_rejects_tar_file_then_subdir_collision_cleanly(
    tmp_path: pathlib.Path,
) -> None:
    serve_dir = tmp_path / "serve"
    serve_dir.mkdir()
    archive_path = serve_dir / "collide.tar.gz"
    sha, size = _build_tar_gz(
        archive_path,
        {
            "bar": b"file-first",
            "bar/child.txt": b"subdir-collision",
        },
    )
    with _LocalBundleServer(serve_dir) as srv:
        release_file = tmp_path / "release-collide.json"
        release_file.write_text(
            json.dumps(
                {
                    "version": "1.0.0",
                    "bundles": [
                        {
                            "name": "collide.tar.gz",
                            "url": f"{srv.base_url}/collide.tar.gz",
                            "sha256": sha,
                            "sizeBytes": size,
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        proc, calls, isolated_tmp = _run_translations_sync(tmp_path, release_file)
        assert proc.returncode == 1
        assert "collision" in proc.stderr.lower()
        assert "Traceback" not in proc.stderr
        assert not any(c["op"] == "upload_folder" for c in calls)
        assert list(isolated_tmp.iterdir()) == []


@pytest.mark.parametrize(
    ("case_name", "target_mode", "sig1", "sig2", "delay_s", "expected_rc"),
    [
        ("double_sigterm_50ms", "pid", signal.SIGTERM, signal.SIGTERM, 0.05, 143),
        ("sigterm_then_sigint_20ms", "pid", signal.SIGTERM, signal.SIGINT, 0.02, 143),
        ("double_killpg_sigterm_50ms", "pg", signal.SIGTERM, signal.SIGTERM, 0.05, 143),
    ],
)
def test_translations_sync_rapid_double_signals_exit_cleanly_without_orphans(
    tmp_path: pathlib.Path,
    case_name: str,
    target_mode: str,
    sig1: signal.Signals,
    sig2: signal.Signals,
    delay_s: float,
    expected_rc: int,
) -> None:
    """
    Regression test for re-entrant signal handling (`trap '' INT TERM` in `handle_signal()`):
    uses a slow-teardown mock `curl` (traps SIGTERM/SIGINT and sleeps ~200ms before exiting,
    reproducing the real ~116ms huggingface_hub + curl teardown window) and sends a second
    signal mid-teardown to verify bash exits with 143 (NOT -15 / -2), reaps all children
    (zero orphans), performs zero uploads, and cleans all temp dirs.
    """
    fake_bin = tmp_path / "fake_bin"
    fake_bin.mkdir()
    curl_ready = tmp_path / f"curl_ready_{case_name}"
    mock_curl = fake_bin / "curl"
    mock_curl.write_text(
        "#!/usr/bin/env bash\n"
        "set -u\n"
        'SLEEP_PID=""\n'
        "on_term() {\n"
        "  trap '' TERM INT\n"
        '  if [ -n "${SLEEP_PID}" ]; then\n'
        '    kill "${SLEEP_PID}" 2>/dev/null || true\n'
        '    wait "${SLEEP_PID}" 2>/dev/null || true\n'
        "  fi\n"
        "  sleep 0.2\n"
        "  exit 143\n"
        "}\n"
        "trap on_term TERM INT\n"
        "sleep 30 &\n"
        "SLEEP_PID=$!\n"
        'touch "${MOCK_CURL_READY_FILE}"\n'
        'wait "${SLEEP_PID}" || true\n',
        encoding="utf-8",
    )
    mock_curl.chmod(0o755)

    stub_dir = tmp_path / "stub_site"
    calls_log = tmp_path / "hf_calls.json"
    isolated_tmp = tmp_path / "isolated_tmp"
    isolated_tmp.mkdir(parents=True, exist_ok=True)
    _write_stub_huggingface_hub(stub_dir, calls_log, remote_manifest=None)

    release_file = tmp_path / "release-double-sig.json"
    release_file.write_text(
        json.dumps(
            {
                "version": "3.1.0",
                "bundles": [
                    {
                        "name": "slow-teardown.tar.gz",
                        "url": "https://example.com/slow-teardown.tar.gz",
                        "sha256": "a" * 64,
                        "sizeBytes": 1024,
                    }
                ],
            }
        ),
        encoding="utf-8",
    )

    env = os.environ.copy()
    env["PATH"] = f"{fake_bin}:{env.get('PATH', '')}"
    env["PYTHONPATH"] = f"{stub_dir}:{env.get('PYTHONPATH', '')}".rstrip(":")
    env["TMPDIR"] = str(isolated_tmp)
    env["TRANSLATIONS_RELEASE_FILE"] = str(release_file)
    env["HF_TOKEN"] = "hf_test_stub_token"
    env["MOCK_CURL_READY_FILE"] = str(curl_ready)

    proc = subprocess.Popen(
        ["bash", str(DEPLOY_SCRIPT), "--sync-translations-only"],
        cwd=str(REPO_ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    try:
        deadline = time.monotonic() + 8.0
        while not curl_ready.exists() and time.monotonic() < deadline:
            time.sleep(0.01)
        assert curl_ready.exists(), f"{case_name}: slow-teardown mock curl never started"
        assert list(isolated_tmp.iterdir()), f"{case_name}: expected active temp dir while downloading"

        t0 = time.monotonic()
        if target_mode == "pg":
            os.killpg(proc.pid, sig1)
            time.sleep(delay_s)
            try:
                os.killpg(proc.pid, sig2)
            except ProcessLookupError:
                pass
        else:
            os.kill(proc.pid, sig1)
            time.sleep(delay_s)
            try:
                os.kill(proc.pid, sig2)
            except ProcessLookupError:
                pass

        rc = proc.wait(timeout=2.5)
        elapsed = time.monotonic() - t0

        # Must have waited for child teardown so zero orphaned processes remain in the group
        with pytest.raises(ProcessLookupError):
            os.killpg(proc.pid, 0)
    finally:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        if proc.stdout:
            proc.stdout.close()
        if proc.stderr:
            proc.stderr.close()

    calls = json.loads(calls_log.read_text(encoding="utf-8")) if calls_log.exists() else []
    assert rc == expected_rc, f"{case_name}: expected rc={expected_rc}, got {rc}"
    assert elapsed < 2.5, f"{case_name}: signal teardown took too long ({elapsed:.3f}s)"
    assert elapsed >= 0.15, f"{case_name}: bash exited prematurely ({elapsed:.3f}s) before 200ms child teardown"
    assert not any(c["op"] == "upload_folder" for c in calls), f"{case_name}: upload executed after signal!"
    assert list(isolated_tmp.iterdir()) == [], f"{case_name}: leaked temp dirs: {list(isolated_tmp.iterdir())}"


@pytest.mark.parametrize(
    "bad_url",
    [
        "https://example.com/\x00evil.tar.gz",
        "https://example.com/a\r\nb.tar.gz",
        "https://example.com/a\x7fb.tar.gz",
    ],
)
def test_translations_sync_rejects_control_char_urls_before_hf_and_curl(
    tmp_path: pathlib.Path,
    bad_url: str,
) -> None:
    fake_bin = tmp_path / "fake_bin"
    fake_bin.mkdir()
    curl_invoked = tmp_path / "curl_invoked"
    spy_curl = fake_bin / "curl"
    spy_curl.write_text(
        f'#!/usr/bin/env bash\ntouch "{curl_invoked}"\nexit 99\n',
        encoding="utf-8",
    )
    spy_curl.chmod(0o755)

    release_file = tmp_path / "control-char-url.json"
    release_file.write_text(
        json.dumps(
            {
                "version": "1.0.0",
                "bundles": [
                    {
                        "name": "ctrl-url.tar.gz",
                        "url": bad_url,
                        "sha256": "a" * 64,
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    proc, calls, isolated_tmp = _run_translations_sync(
        tmp_path,
        release_file,
        extra_env={"PATH": f"{fake_bin}:{os.environ.get('PATH', '')}"},
    )
    combined = proc.stdout + proc.stderr
    assert proc.returncode == 1
    assert "Traceback" not in combined
    assert "control characters" in proc.stderr.lower()
    assert not curl_invoked.exists(), "curl must never be invoked for URL with control characters"
    assert calls == [], f"HfApi must never be called for invalid URL, got {calls}"
    assert not any(c["op"] == "upload_folder" for c in calls)
    assert list(isolated_tmp.iterdir()) == []


def _corrupt_deflate_stream_for_zlib_error(raw_gz: bytes, *, probe_tar: bool) -> bytes:
    """
    Flip a byte deep inside a multi-block gzip stream and prove it genuinely raises
    raw `zlib.error` during decompression (and, for tar.gz, specifically AFTER
    `tarfile.open()` succeeds so it exercises `safe_extract_tar_gz()`'s `tf.getmembers()`).
    """
    assert len(raw_gz) > 1024
    start = 2500 if probe_tar else 32
    step = 100 if probe_tar else 17
    for offset in range(start, len(raw_gz) - 32, step):
        candidate = bytearray(raw_gz)
        candidate[offset] ^= 0xFF
        candidate_bytes = bytes(candidate)
        if probe_tar:
            try:
                tf = tarfile.open(fileobj=io.BytesIO(candidate_bytes), mode="r:gz")
            except (tarfile.TarError, EOFError, OSError, zlib.error):
                continue
            try:
                with tf:
                    tf.getmembers()
            except zlib.error:
                return candidate_bytes
            except (tarfile.TarError, EOFError, OSError):
                continue
        else:
            try:
                with gzip.open(io.BytesIO(candidate_bytes), "rt", encoding="utf-8") as fh:
                    fh.read()
            except zlib.error:
                return candidate_bytes
            except (EOFError, OSError, UnicodeDecodeError):
                continue
    raise AssertionError("Failed to construct deterministic mid-stream zlib.error gzip payload")


@pytest.mark.parametrize("corruption_target", ["tar_gz_deflate", "manifest_gz_deflate"])
def test_translations_sync_handles_mid_stream_deflate_corruption_without_traceback(
    tmp_path: pathlib.Path,
    corruption_target: str,
) -> None:
    serve_dir = tmp_path / "serve"
    serve_dir.mkdir()
    archive_path = serve_dir / "corrupt-deflate.tar.gz"

    chunk = "\n".join(
        f"line {i:05d} sutra {(i * 2654435761) & 0xFFFF:04x} text {(i * 40503) & 0xFFFF:04x}"
        for i in range(4000)
    ).encode("utf-8")

    if corruption_target == "tar_gz_deflate":
        manifest_gz = gzip.compress(
            json.dumps(
                {"version": "1.0.0", "languages": ["zh-modern"], "scriptures": {}}
            ).encode("utf-8")
        )
        _build_tar_gz(
            archive_path,
            {
                "manifest.json.gz": manifest_gz,
                "zh-modern/T/chunk-a.txt": chunk,
                "zh-modern/T/chunk-b.txt": chunk,
            },
        )
        corrupt_bytes = _corrupt_deflate_stream_for_zlib_error(
            archive_path.read_bytes(),
            probe_tar=True,
        )
        archive_path.write_bytes(corrupt_bytes)
        sha = hashlib.sha256(corrupt_bytes).hexdigest()
        size = len(corrupt_bytes)
    else:
        large_manifest = {
            "version": "1.0.0",
            "languages": ["zh-modern", "en", "ja"],
            "scriptures": {
                f"T20n{i:04d}_{(i * 2654435761) & 0xFFFF:04x}": ["zh-modern", "en", "ja"]
                for i in range(2000)
            },
        }
        valid_manifest_gz = gzip.compress(json.dumps(large_manifest).encode("utf-8"))
        corrupt_manifest_gz = _corrupt_deflate_stream_for_zlib_error(
            valid_manifest_gz,
            probe_tar=False,
        )
        sha, size = _build_tar_gz(
            archive_path,
            {
                "manifest.json.gz": corrupt_manifest_gz,
            },
        )

    with _LocalBundleServer(serve_dir) as srv:
        release_file = tmp_path / "release-corrupt-deflate.json"
        release_file.write_text(
            json.dumps(
                {
                    "version": "1.0.0",
                    "bundles": [
                        {
                            "name": "corrupt-deflate.tar.gz",
                            "url": f"{srv.base_url}/corrupt-deflate.tar.gz",
                            "sha256": sha,
                            "sizeBytes": size,
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        proc, calls, isolated_tmp = _run_translations_sync(tmp_path, release_file)
        combined = proc.stdout + proc.stderr
        assert proc.returncode == 1
        assert "Traceback" not in combined
        assert "❌ [translations-sync]" in proc.stderr
        assert not any(c["op"] == "upload_folder" for c in calls)
        assert list(isolated_tmp.iterdir()) == []


# ---------------------------------------------------------------------------
# Part 3: Vite `/translations/*` & `/hf-cdn/translations/*` Static Proxy Tests
# ---------------------------------------------------------------------------


def test_vite_config_translations_static_proxy_guards() -> None:
    cfg = VITE_CONFIG.read_text(encoding="utf-8")
    assert "function serveTranslationsAsset(" in cfg
    assert "function sanitizeRelativeAssetPath(" in cfg
    assert "/[\\x00-\\x1f?#\\x7f]/.test(decoded)" in cfg
    assert "fs.realpathSync(" in cfg
    assert "safeRel.split('/').map(encodeURIComponent).join('/')" in cfg
    assert "if (pathname.startsWith('/translations/'))" in cfg
    assert "if (rel.startsWith('translations/'))" in cfg
    assert "if (upstreamResp.ok)" in cfg


def test_vite_live_translations_middleware_headers_security_and_symlink_blocking(
    tmp_path: pathlib.Path,
) -> None:
    trans_dir = tmp_path / "translations"
    (trans_dir / "zh-modern" / "T").mkdir(parents=True)

    manifest_payload = {
        "version": "1.0.0",
        "languages": ["zh-modern"],
        "scriptures": {"T20n1153": ["zh-modern"]},
    }
    manifest_gz = gzip.compress(json.dumps(manifest_payload).encode("utf-8"))
    (trans_dir / "manifest.json.gz").write_bytes(manifest_gz)

    # > 10 KB gzipped file to confirm Vite's auto-gzip wrapper does NOT double-compress it
    large_scripture = {
        "id": "T20n1153",
        "lang": "zh-modern",
        "paragraphs": [["t", f"学术白话文段落 {i} —— 诸佛菩萨大悲愿力无量无边。"] for i in range(600)],
    }
    scripture_gz = gzip.compress(json.dumps(large_scripture, ensure_ascii=False).encode("utf-8"))
    (trans_dir / "zh-modern" / "T" / "T20n1153.json.gz").write_bytes(scripture_gz)

    # Symlink escape probe pointing outside translations root to REPO_ROOT/package.json
    (trans_dir / "evil.json.gz").symlink_to(REPO_ROOT / "package.json")

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]

    use_preview = (REPO_ROOT / "dist" / "index.html").is_file()
    cmd = (
        ["npx", "vite", "preview", "--host", "127.0.0.1", "--port", str(port), "--strictPort"]
        if use_preview
        else ["npx", "vite", "--host", "127.0.0.1", "--port", str(port), "--strictPort"]
    )
    env = os.environ.copy()
    env["SARVA_TRANSLATIONS_DIR"] = str(trans_dir)

    proc = subprocess.Popen(
        cmd,
        cwd=str(REPO_ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )

    def raw_req(
        method: str,
        path: str,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        try:
            conn.putrequest(method, path, skip_accept_encoding=True)
            for k, v in (headers or {}).items():
                conn.putheader(k, v)
            conn.endheaders()
            resp = conn.getresponse()
            body = resp.read()
            return resp.status, {k.lower(): v for k, v in resp.getheaders()}, body
        finally:
            conn.close()

    try:
        deadline = time.monotonic() + 25.0
        ready = False
        while time.monotonic() < deadline:
            try:
                st, _, _ = raw_req("GET", "/translations/manifest.json.gz")
                if st == 200:
                    ready = True
                    break
            except Exception:
                time.sleep(0.25)
        assert ready, "Vite server did not become ready within 25s"

        # 1. Valid local .json.gz assets on both /translations/* and /hf-cdn/translations/*
        for url_path, expected_bytes in (
            ("/translations/manifest.json.gz", manifest_gz),
            ("/hf-cdn/translations/manifest.json.gz", manifest_gz),
            ("/translations/manifest.json.gz?v=1.0.0", manifest_gz),
            ("/translations/zh-modern/T/T20n1153.json.gz", scripture_gz),
            ("/hf-cdn/translations/zh-modern/T/T20n1153.json.gz", scripture_gz),
        ):
            st, hdrs, body = raw_req("GET", url_path, {"Accept-Encoding": "gzip, deflate, br"})
            assert st == 200, f"{url_path}: expected 200, got {st}"
            assert hdrs.get("content-type") == "application/gzip"
            assert "content-encoding" not in hdrs, f"{url_path}: unexpected Content-Encoding"
            assert hdrs.get("access-control-allow-origin") == "*"
            assert hdrs.get("cache-control") == "no-cache"
            assert body == expected_bytes
            assert body[:2] == b"\x1f\x8b"

        # 2. HTTP methods: HEAD 200, OPTIONS 204, POST/DELETE 405 JSON
        st_h, hdrs_h, body_h = raw_req("HEAD", "/translations/manifest.json.gz")
        assert st_h == 200 and body_h == b"" and hdrs_h.get("content-type") == "application/gzip"

        st_o, hdrs_o, _ = raw_req("OPTIONS", "/translations/manifest.json.gz")
        assert st_o == 204 and hdrs_o.get("access-control-allow-origin") == "*"

        for bad_method in ("POST", "DELETE"):
            st_m, hdrs_m, body_m = raw_req(bad_method, "/translations/manifest.json.gz")
            assert st_m == 405
            assert "application/json" in (hdrs_m.get("content-type") or "")
            assert "error" in json.loads(body_m.decode("utf-8"))

        # 3. Path traversal, double-encoding, empty path, and encoded ? / # / DEL -> 400 JSON
        for bad_path in (
            "/translations/",
            "/hf-cdn/translations/",
            "/translations/../package.json",
            "/translations/%2e%2e/package.json",
            "/translations/%252e%252e/package.json",
            "/translations/foo%3fbar=1",
            "/translations/foo%23bar",
            "/translations/foo%7fbar",
            "/hf-cdn/translations/foo%3fbar=1",
            "/hf-cdn/translations/foo%23bar",
        ):
            st, hdrs, body = raw_req("GET", bad_path)
            assert st == 400, f"{bad_path}: expected 400, got {st}"
            assert "application/json" in (hdrs.get("content-type") or "")
            assert hdrs.get("access-control-allow-origin") == "*"
            assert "error" in json.loads(body.decode("utf-8"))

        # 4. Symlink escape MUST NOT read package.json or return SPA HTML
        st_sym, hdrs_sym, body_sym = raw_req("GET", "/translations/evil.json.gz")
        assert st_sym in (404, 502)
        assert b'"devDependencies"' not in body_sym
        assert "text/html" not in (hdrs_sym.get("content-type") or "").lower()
        assert "max-age=86400" not in (hdrs_sym.get("cache-control") or "")
    finally:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait(timeout=5)
        if proc.stdout:
            proc.stdout.close()
        if proc.stderr:
            proc.stderr.close()


# ---------------------------------------------------------------------------
# Part 4: F18 / Contract 3 — Ref-Collision-Safe Release Packager Tests
# ---------------------------------------------------------------------------

_SCRIPTS_DIR = str(REPO_ROOT / "scripts")
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

import package_translations_release as pkg_mod  # noqa: E402


def _make_minimal_translations_dir(
    tmp_path: pathlib.Path,
    *,
    version: str = "1.1.0",
) -> pathlib.Path:
    """Create a valid direct-root translations directory with manifest + 1 shard."""
    tr_dir = tmp_path / "translations_src"
    shard_dir = tr_dir / "zh-modern" / "T"
    shard_dir.mkdir(parents=True, exist_ok=True)

    manifest_obj = {
        "version": version,
        "generatedAt": "2026-12-04T00:00:00Z",
        "models": {"zh-modern": "unsloth/Qwen3-14B-GGUF:UD-Q5_K_XL"},
        "languages": ["zh-modern"],
        "scriptures": {"T20n1153": ["zh-modern"]},
        "counts": {"zh-modern": 1},
    }
    scripture_obj = {
        "id": "T20n1153",
        "lang": "zh-modern",
        "title": "大随求陀罗尼经",
        "model": "unsloth/Qwen3-14B-GGUF:UD-Q5_K_XL",
        "standard": "academic-v1",
        "generatedAt": "2026-12-04T00:00:00Z",
        "qaScore": 99,
        "paragraphs": [["h", "卷上"], ["t", "我曾这样听闻。"], ["d", "曩謨薩嚩怛他蘗多南"]],
    }
    (tr_dir / "manifest.json.gz").write_bytes(
        gzip.compress(json.dumps(manifest_obj, ensure_ascii=False).encode("utf-8"))
    )
    (shard_dir / "T20n1153.json.gz").write_bytes(
        gzip.compress(json.dumps(scripture_obj, ensure_ascii=False).encode("utf-8"))
    )
    return tr_dir


def _make_local_bare_git_remote(
    tmp_path: pathlib.Path,
    branches: tuple[str, ...] = ("main", "cdn-translations-v1"),
) -> pathlib.Path:
    """Create a real offline bare git repository populated with the specified branches."""
    bare_dir = tmp_path / "remote.git"
    work_dir = tmp_path / "work"
    subprocess.run(["git", "init", "--bare", str(bare_dir)], check=True, capture_output=True, text=True)
    subprocess.run(["git", "init", str(work_dir)], check=True, capture_output=True, text=True)
    git_base = [
        "git",
        "-C",
        str(work_dir),
        "-c",
        "user.name=Test Bot",
        "-c",
        "user.email=test@example.com",
    ]
    (work_dir / "README.txt").write_text("seed\n", encoding="utf-8")
    subprocess.run([*git_base, "add", "README.txt"], check=True, capture_output=True, text=True)
    subprocess.run([*git_base, "commit", "-m", "init"], check=True, capture_output=True, text=True)
    for branch in branches:
        subprocess.run(
            [*git_base, "push", str(bare_dir), f"HEAD:refs/heads/{branch}"],
            check=True,
            capture_output=True,
            text=True,
        )
    return bare_dir


def test_packager_default_release_tag_and_derived_base_url(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tr_dir = _make_minimal_translations_dir(tmp_path, version="1.1.0")
    out_dir = tmp_path / "out"
    desc_path = tmp_path / "release.json"

    assert pkg_mod.DEFAULT_RELEASE_TAG == "translations-cdn-v1"
    parsed = pkg_mod.parse_args(["--translations-dir", str(tr_dir)])
    assert parsed.release_tag == "translations-cdn-v1"

    def _forbid_subprocess(*_args: Any, **_kwargs: Any) -> Any:
        pytest.fail("offline packaging without --upload-gh-release must not invoke subprocess/network")

    monkeypatch.setattr(pkg_mod.subprocess, "run", _forbid_subprocess)

    rc = pkg_mod.main(
        [
            "--translations-dir",
            str(tr_dir),
            "--out-dir",
            str(out_dir),
            "--descriptor-out",
            str(desc_path),
        ]
    )
    assert rc == 0
    desc = json.loads(desc_path.read_text(encoding="utf-8"))
    assert desc["version"] == "1.1.0"
    assert len(desc["bundles"]) == 1
    assert desc["bundles"][0]["name"] == "translations-v1.1.0-core.tar.gz"
    assert (
        desc["bundles"][0]["url"]
        == "https://github.com/fabushiios/sarva-dharani-kosa/releases/download/"
        "translations-cdn-v1/translations-v1.1.0-core.tar.gz"
    )

    # Custom --gh-repo and --release-tag derive matching download URL offline
    desc_custom = tmp_path / "release_custom.json"
    rc_custom = pkg_mod.main(
        [
            "--translations-dir",
            str(tr_dir),
            "--out-dir",
            str(tmp_path / "out_custom"),
            "--gh-repo",
            "custom-org/custom-repo",
            "--release-tag",
            "custom-cdn-v2",
            "--descriptor-out",
            str(desc_custom),
        ]
    )
    assert rc_custom == 0
    custom = json.loads(desc_custom.read_text(encoding="utf-8"))
    assert (
        custom["bundles"][0]["url"]
        == "https://github.com/custom-org/custom-repo/releases/download/"
        "custom-cdn-v2/translations-v1.1.0-core.tar.gz"
    )


def test_packager_enforces_non_v_tag_and_repo_guards() -> None:
    assert pkg_mod.validate_release_tag("translations-cdn-v1") == "translations-cdn-v1"
    # Pure syntax check keeps cdn-translations-v1 valid for offline raw-branch mode & M1 tests
    assert pkg_mod.validate_release_tag("cdn-translations-v1") == "cdn-translations-v1"

    for bad_tag in (
        "v1.0.0",
        "V1.1.0",
        "v0",
        "V",
        "refs/tags/v1.0",
        "REFS/TAGS/V2",
        "",
        " translations-cdn-v1 ",
        "bad/tag",
        "-leading-dash",
        "bad..tag",
        "tag.lock",
        "tag.",
        "bad*glob",
    ):
        with pytest.raises(ValueError):
            pkg_mod.validate_release_tag(bad_tag)

    assert pkg_mod.validate_gh_repo("fabushiios/sarva-dharani-kosa") == "fabushiios/sarva-dharani-kosa"
    for bad_repo in (
        "",
        "noslash",
        "a/b/c",
        "https://github.com/a/b",
        "../evil",
        "-org/repo",
        "org/-repo",
        "org/..",
        "org/.",
        "org/repo\n",
        " org/repo",
    ):
        with pytest.raises(ValueError):
            pkg_mod.validate_gh_repo(bad_repo)

    assert (
        pkg_mod.resolve_git_remote_url("fabushiios/sarva-dharani-kosa")
        == "https://github.com/fabushiios/sarva-dharani-kosa.git"
    )
    assert pkg_mod.resolve_git_remote_url("fabushiios/sarva-dharani-kosa", "origin") == "origin"
    for bad_remote in ("", "  ", "-u", "--upload-pack=evil", "origin\n"):
        with pytest.raises(ValueError):
            pkg_mod.resolve_git_remote_url("fabushiios/sarva-dharani-kosa", bad_remote)


def test_packager_refuses_gh_release_upload_on_branch_collision_mocked_and_real_git(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tr_dir = _make_minimal_translations_dir(tmp_path, version="1.1.0")
    out_dir = tmp_path / "out"
    desc_path = tmp_path / "release.json"

    # Sub-case A: Mocked subprocess.run simulating remote refs/heads/cdn-translations-v1
    commands: list[list[str]] = []
    seen_envs: list[dict[str, str]] = []

    def _mock_collision(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        commands.append(list(cmd))
        if isinstance(kwargs.get("env"), dict):
            seen_envs.append(dict(kwargs["env"]))
        if cmd[:3] == ["git", "ls-remote", "--heads"]:
            return subprocess.CompletedProcess(
                args=cmd,
                returncode=0,
                stdout="3cc39b5c5752f1d70e9e954735eede0753904f02\trefs/heads/cdn-translations-v1\n",
                stderr="",
            )
        pytest.fail(f"Unexpected command executed after branch collision: {cmd}")

    monkeypatch.setattr(pkg_mod.subprocess, "run", _mock_collision)

    with pytest.raises(ValueError) as exc_info:
        pkg_mod.main(
            [
                "--translations-dir",
                str(tr_dir),
                "--out-dir",
                str(out_dir),
                "--release-tag",
                "cdn-translations-v1",
                "--upload-gh-release",
                "--descriptor-out",
                str(desc_path),
            ]
        )

    msg = str(exc_info.value)
    assert "refs/heads/cdn-translations-v1" in msg
    assert "translations-cdn-v1" in msg
    assert "raw.githubusercontent.com" in msg
    assert len(commands) == 1
    assert commands[0] == [
        "git",
        "ls-remote",
        "--heads",
        "--",
        "https://github.com/fabushiios/sarva-dharani-kosa.git",
        "refs/heads/cdn-translations-v1",
    ]
    assert seen_envs and seen_envs[0].get("GIT_TERMINAL_PROMPT") == "0"
    assert not desc_path.exists()

    # Sub-case B: Real offline git ls-remote against a local bare git repository
    monkeypatch.undo()
    bare_repo = _make_local_bare_git_remote(tmp_path, branches=("main", "cdn-translations-v1"))

    with pytest.raises(ValueError) as real_exc:
        pkg_mod.ensure_release_tag_does_not_collide_with_branch(
            "cdn-translations-v1",
            git_remote=str(bare_repo),
        )
    assert "refs/heads/cdn-translations-v1" in str(real_exc.value)

    assert (
        pkg_mod.ensure_release_tag_does_not_collide_with_branch(
            "translations-cdn-v1",
            git_remote=str(bare_repo),
        )
        == "translations-cdn-v1"
    )


@pytest.mark.parametrize("release_exists", [False, True])
def test_packager_uploads_to_gh_release_when_no_colliding_branch(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
    release_exists: bool,
) -> None:
    tr_dir = _make_minimal_translations_dir(tmp_path, version="1.1.0")
    out_dir = tmp_path / "out"
    desc_path = tmp_path / "release.json"
    commands: list[list[str]] = []

    def _mock_run(cmd: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        commands.append(list(cmd))
        if cmd[:3] == ["git", "ls-remote", "--heads"]:
            return subprocess.CompletedProcess(args=cmd, returncode=0, stdout="", stderr="")
        if cmd[:3] == ["gh", "release", "view"]:
            return subprocess.CompletedProcess(
                args=cmd,
                returncode=0 if release_exists else 1,
                stdout="",
                stderr="" if release_exists else "release not found",
            )
        if cmd[:3] in (["gh", "release", "upload"], ["gh", "release", "create"]):
            return subprocess.CompletedProcess(args=cmd, returncode=0, stdout="", stderr="")
        pytest.fail(f"Unexpected subprocess command: {cmd}")

    monkeypatch.setattr(pkg_mod.subprocess, "run", _mock_run)

    rc = pkg_mod.main(
        [
            "--translations-dir",
            str(tr_dir),
            "--out-dir",
            str(out_dir),
            "--upload-gh-release",
            "--descriptor-out",
            str(desc_path),
        ]
    )
    assert rc == 0
    assert len(commands) == 3
    assert commands[0] == [
        "git",
        "ls-remote",
        "--heads",
        "--",
        "https://github.com/fabushiios/sarva-dharani-kosa.git",
        "refs/heads/translations-cdn-v1",
    ]
    assert commands[1] == [
        "gh",
        "release",
        "view",
        "translations-cdn-v1",
        "--repo",
        "fabushiios/sarva-dharani-kosa",
    ]
    if release_exists:
        assert commands[2][:4] == ["gh", "release", "upload", "translations-cdn-v1"]
        assert "--clobber" in commands[2]
    else:
        assert commands[2][:4] == ["gh", "release", "create", "translations-cdn-v1"]
        assert "--target" in commands[2] and "main" in commands[2]
        assert "--latest=false" in commands[2]

    desc = json.loads(desc_path.read_text(encoding="utf-8"))
    assert (
        desc["bundles"][0]["url"]
        == "https://github.com/fabushiios/sarva-dharani-kosa/releases/download/"
        "translations-cdn-v1/translations-v1.1.0-core.tar.gz"
    )


@pytest.mark.parametrize(
    "failure_kind",
    ["nonzero_rc", "timeout", "missing_git", "malformed_stdout", "malformed_oid"],
)
def test_packager_fails_closed_when_git_ls_remote_errors_during_upload(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
    failure_kind: str,
) -> None:
    tr_dir = _make_minimal_translations_dir(tmp_path, version="1.1.0")
    out_dir = tmp_path / "out"
    desc_path = tmp_path / "release.json"
    commands: list[list[str]] = []

    def _mock_fail(cmd: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        commands.append(list(cmd))
        assert cmd[:3] == ["git", "ls-remote", "--heads"], f"Must never invoke gh: {cmd}"
        if failure_kind == "nonzero_rc":
            return subprocess.CompletedProcess(
                args=cmd,
                returncode=128,
                stdout="",
                stderr="fatal: unable to access repository",
            )
        if failure_kind == "timeout":
            raise subprocess.TimeoutExpired(cmd=cmd, timeout=20.0)
        if failure_kind == "missing_git":
            raise FileNotFoundError("git binary not found")
        if failure_kind == "malformed_stdout":
            return subprocess.CompletedProcess(
                args=cmd,
                returncode=0,
                stdout="corrupt_line_without_ref\n",
                stderr="",
            )
        return subprocess.CompletedProcess(
            args=cmd,
            returncode=0,
            stdout="not_a_valid_hex_oid\trefs/heads/translations-cdn-v1\n",
            stderr="",
        )

    monkeypatch.setattr(pkg_mod.subprocess, "run", _mock_fail)

    with pytest.raises(RuntimeError):
        pkg_mod.main(
            [
                "--translations-dir",
                str(tr_dir),
                "--out-dir",
                str(out_dir),
                "--upload-gh-release",
                "--descriptor-out",
                str(desc_path),
            ]
        )

    assert len(commands) == 1
    assert not desc_path.exists()


def test_packager_raw_branch_base_url_mode_works_offline_without_upload(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tr_dir = _make_minimal_translations_dir(tmp_path, version="1.1.0")
    out_dir = tmp_path / "out"
    desc_path = tmp_path / "release.json"

    def _forbid_subprocess(*_args: Any, **_kwargs: Any) -> Any:
        pytest.fail("No subprocess/network call allowed without --upload-gh-release or --check-ref-collision")

    monkeypatch.setattr(pkg_mod.subprocess, "run", _forbid_subprocess)

    raw_base = "https://raw.githubusercontent.com/fabushiios/sarva-dharani-kosa/cdn-translations-v1"
    rc = pkg_mod.main(
        [
            "--translations-dir",
            str(tr_dir),
            "--out-dir",
            str(out_dir),
            "--release-tag",
            "cdn-translations-v1",
            "--base-url",
            raw_base,
            "--descriptor-out",
            str(desc_path),
        ]
    )
    assert rc == 0
    desc = json.loads(desc_path.read_text(encoding="utf-8"))
    assert desc["bundles"][0]["url"] == f"{raw_base}/translations-v1.1.0-core.tar.gz"

    # Passing a forbidden v* tag MUST still raise ValueError even in offline raw-branch mode
    with pytest.raises(ValueError):
        pkg_mod.main(
            [
                "--translations-dir",
                str(tr_dir),
                "--out-dir",
                str(tmp_path / "out_bad"),
                "--release-tag",
                "v1.1.0",
                "--base-url",
                raw_base,
            ]
        )


def test_packager_check_ref_collision_flag_works_without_upload(tmp_path: pathlib.Path) -> None:
    tr_dir = _make_minimal_translations_dir(tmp_path, version="1.1.0")
    bare_repo = _make_local_bare_git_remote(tmp_path, branches=("main", "cdn-translations-v1"))

    with pytest.raises(ValueError) as exc_info:
        pkg_mod.main(
            [
                "--translations-dir",
                str(tr_dir),
                "--out-dir",
                str(tmp_path / "out_blocked"),
                "--release-tag",
                "cdn-translations-v1",
                "--check-ref-collision",
                "--git-remote",
                str(bare_repo),
            ]
        )
    assert "refs/heads/cdn-translations-v1" in str(exc_info.value)

    rc = pkg_mod.main(
        [
            "--translations-dir",
            str(tr_dir),
            "--out-dir",
            str(tmp_path / "out_ok"),
            "--release-tag",
            "translations-cdn-v1",
            "--check-ref-collision",
            "--git-remote",
            str(bare_repo),
        ]
    )
    assert rc == 0


def test_packager_bundle_and_descriptor_accepted_by_deploy_hf_sync(tmp_path: pathlib.Path) -> None:
    tr_dir = _make_minimal_translations_dir(tmp_path, version="1.1.0")
    serve_dir = tmp_path / "serve"
    release_file = tmp_path / "release.json"

    with _LocalBundleServer(serve_dir) as srv:
        rc = pkg_mod.main(
            [
                "--translations-dir",
                str(tr_dir),
                "--out-dir",
                str(serve_dir),
                "--descriptor-out",
                str(release_file),
                "--base-url",
                srv.base_url,
                "--allow-local-url",
            ]
        )
        assert rc == 0

        proc, calls, isolated_tmp = _run_translations_sync(
            tmp_path,
            release_file,
            remote_manifest={"version": "1.0.0", "languages": ["zh-modern"], "scriptures": {}},
        )
        assert proc.returncode == 0, proc.stderr
        uploads = [c for c in calls if c["op"] == "upload_folder"]
        assert len(uploads) == 1
        up = uploads[0]
        assert up["repo_id"] == "bhrum108/sarva-dharani-kosa-tts"
        assert up["repo_type"] == "model"
        assert up["path_in_repo"] == "translations"
        assert up["files"] == ["manifest.json.gz", "zh-modern/T/T20n1153.json.gz"]
        assert list(isolated_tmp.iterdir()) == []


@pytest.mark.parametrize(
    ("tag", "ls_remote_stdout"),
    [
        ("translations-cdn-v1", "0123456789abcdef0123456789abcdef01234567\trefs/heads/other-branch\n"),
        ("translations-cdn-v1", "0123456789abcdef0123456789abcdef01234567\trefs/tags/translations-cdn-v1\n"),
        ("translations-cdn-v1", "0123456789abcdef0123456789abcdef01234567\tnot-a-git-ref\n"),
        ("cdn-translations-v1", "0123456789abcdef0123456789abcdef01234567\trefs/heads/cdn-translations-v1 trailing\n"),
        ("cdn-translations-v1", "0123456789abcdef0123456789abcdef01234567\trefs/heads/cdn-translations-v1\textra\n"),
        ("translations-cdn-v1", "\t\n"),
        ("translations-cdn-v1", "\n"),
        ("translations-cdn-v1", f"{'a' * 45}\trefs/heads/translations-cdn-v1\n"),
        ("translations-cdn-v1", "0123456789abcdef0123456789abcdef01234567 refs/heads/translations-cdn-v1\n"),
    ],
)
def test_packager_fails_closed_on_malformed_or_unexpected_ls_remote_lines(
    tmp_path: pathlib.Path,
    monkeypatch: pytest.MonkeyPatch,
    tag: str,
    ls_remote_stdout: str,
) -> None:
    """C2-1 regression: unexpected refnames, trailing garbage, tab-only lines, 45-char OIDs, or space delimiters MUST fail closed."""
    tr_dir = _make_minimal_translations_dir(tmp_path, version="1.1.0")
    out_dir = tmp_path / "out"
    desc_path = tmp_path / "release.json"
    commands: list[list[str]] = []

    def _mock_ls_remote(cmd: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        commands.append(list(cmd))
        assert cmd[:3] == ["git", "ls-remote", "--heads"], f"Must never invoke gh on malformed ls-remote: {cmd}"
        return subprocess.CompletedProcess(args=cmd, returncode=0, stdout=ls_remote_stdout, stderr="")

    monkeypatch.setattr(pkg_mod.subprocess, "run", _mock_ls_remote)

    with pytest.raises(RuntimeError):
        pkg_mod.main(
            [
                "--translations-dir",
                str(tr_dir),
                "--out-dir",
                str(out_dir),
                "--release-tag",
                tag,
                "--upload-gh-release",
                "--descriptor-out",
                str(desc_path),
            ]
        )

    assert len(commands) == 1
    assert not desc_path.exists()


def test_packager_detects_sha256_64char_oid_collision(monkeypatch: pytest.MonkeyPatch) -> None:
    """C2-1 control: valid 64-char SHA-256 Git OID colliding on refs/heads/<tag> raises ValueError (REF COLLISION)."""
    sha256_oid = "f" * 64

    def _mock_sha256_collision(cmd: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(
            args=cmd,
            returncode=0,
            stdout=f"{sha256_oid}\trefs/heads/cdn-translations-v1\n",
            stderr="",
        )

    monkeypatch.setattr(pkg_mod.subprocess, "run", _mock_sha256_collision)
    with pytest.raises(ValueError, match="REF COLLISION"):
        pkg_mod.ensure_release_tag_does_not_collide_with_branch("cdn-translations-v1")


def test_packager_rejects_version_path_traversal_outside_out_dir(tmp_path: pathlib.Path) -> None:
    """C2-2 regression: unsanitized manifest['version'] or --version MUST NEVER write outside out_dir."""
    assert pkg_mod.validate_release_version("1.1.0") == "1.1.0"
    assert pkg_mod.validate_release_version("1.1.0-rc.1+20261204") == "1.1.0-rc.1+20261204"
    for bad_ver in (
        "",
        " 1.1.0",
        "1.1.0 ",
        "1.0.0/../../escaped_outside",
        "../evil",
        "1.0..0",
        "1.0.0\\evil",
        "1.0.0\n",
    ):
        with pytest.raises(ValueError):
            pkg_mod.validate_release_version(bad_ver)

    # Corrupt manifest.json.gz version with path traversal
    parent_box = tmp_path / "ver_box"
    out_box = parent_box / "nested" / "out"
    tr_dir = _make_minimal_translations_dir(tmp_path, version="1.1.0")
    malicious_manifest = {
        "version": "1.0.0/../../escaped_outside",
        "generatedAt": "2026-12-04T00:00:00Z",
        "models": {"zh-modern": "qwen3-14b"},
        "languages": ["zh-modern"],
        "scriptures": {"T20n1153": ["zh-modern"]},
        "counts": {"zh-modern": 1},
    }
    with gzip.open(tr_dir / "manifest.json.gz", "wt", encoding="utf-8") as gz:
        json.dump(malicious_manifest, gz)

    with pytest.raises(ValueError):
        pkg_mod.build_release_bundles(tr_dir, out_box)
    assert not (parent_box / "escaped_outside-core.tar.gz").exists()

    # CLI --version traversal rejected upfront even with --rebuild-manifest
    tr_clean = _make_minimal_translations_dir(tmp_path / "clean", version="1.1.0")
    with pytest.raises(ValueError):
        pkg_mod.main(
            [
                "--translations-dir",
                str(tr_clean),
                "--out-dir",
                str(out_box),
                "--version",
                "../evil",
                "--rebuild-manifest",
            ]
        )


def test_packager_strictly_validates_git_remote_url() -> None:
    """C2-3 regression: resolve_git_remote_url() accepts only https://, safe remote names, or safe absolute paths."""
    assert (
        pkg_mod.resolve_git_remote_url("fabushiios/sarva-dharani-kosa", "https://github.com/org/repo.git")
        == "https://github.com/org/repo.git"
    )
    assert pkg_mod.resolve_git_remote_url("fabushiios/sarva-dharani-kosa", "origin") == "origin"
    assert (
        pkg_mod.resolve_git_remote_url("fabushiios/sarva-dharani-kosa", "/tmp/local-bare.git")
        == "/tmp/local-bare.git"
    )

    for bad_remote in (
        "http://",
        "http://evil.example.com/repo.git",
        "file:///",
        "file:///etc/passwd",
        "file:///tmp/bare.git",
        "git://github.com/org/repo.git",
        "ssh://git@github.com/org/repo.git",
        "ext::sh -c id",
        "fd::0",
        "owner/repo;id",
        "owner/..",
        "../evil",
        "origin evil",
        "ori\x85gin",
        "https://",
        "https://github.com/org/../evil.git",
        "https://user:pass@github.com/org/repo.git",
        "/tmp/../etc/passwd",
    ):
        with pytest.raises(ValueError, match="."):
            pkg_mod.resolve_git_remote_url("fabushiios/sarva-dharani-kosa", bad_remote)


def test_packager_blocks_dot_translations_tar_wrapper_trailing_newline_id_and_uppercase_lock_tag(
    tmp_path: pathlib.Path,
) -> None:
    """C2-4 regression: block ./translations/ tar wrapper, control chars, \\n in CBETA canon ID, and .LOCK tag."""
    # 1. ./translations/ wrapper bypass in verify_tar_gz_bundle()
    wrapped_tar = tmp_path / "dot_wrapped.tar.gz"
    with tarfile.open(wrapped_tar, "w:gz") as tf:
        payload = b"{}"
        info = tarfile.TarInfo(name="./translations/manifest.json.gz")
        info.size = len(payload)
        tf.addfile(info, io.BytesIO(payload))
    with pytest.raises(ValueError, match="translations/"):
        pkg_mod.verify_tar_gz_bundle(wrapped_tar)

    # 2. Control character in tar member name
    ctrl_tar = tmp_path / "ctrl_member.tar.gz"
    with tarfile.open(ctrl_tar, "w:gz") as tf:
        payload = b"{}"
        info = tarfile.TarInfo(name="manifest.json.gz\n")
        info.size = len(payload)
        tf.addfile(info, io.BytesIO(payload))
    with pytest.raises(ValueError, match="Unsafe tar member"):
        pkg_mod.verify_tar_gz_bundle(ctrl_tar)

    # 3. Trailing newline in CBETA canon ID rejected by \A...\Z anchor
    assert pkg_mod.STRICT_CBETA_CANON_ID_RE.match("T20n1154\n") is None
    tr_nl = _make_minimal_translations_dir(tmp_path / "nl_test", version="1.1.0")
    bad_shard = tr_nl / "zh-modern" / "T" / "T20n1154\n.json.gz"
    with gzip.open(bad_shard, "wt", encoding="utf-8") as gz:
        json.dump({"id": "T20n1154", "lang": "zh-modern", "model": "qwen3-14b"}, gz)
    with pytest.raises(ValueError, match="Invalid CBETA path"):
        pkg_mod.collect_validated_translation_files(tr_nl)

    # 4. Case-insensitive .LOCK suffix rejected in validate_release_tag()
    for lock_tag in ("foo.LOCK", "foo.Lock", "translations-cdn-v1.LOCK"):
        with pytest.raises(ValueError):
            pkg_mod.validate_release_tag(lock_tag)


