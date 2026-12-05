#!/usr/bin/env python3
"""
scripts/package_translations_release.py

Deterministic Packaging, Contract-2 Manifest Builder, Non-v* GitHub Release Publisher,
and Google Drive Backup Utility for Milestone M3 Static Scripture Translation Database.

Guarantees:
  - Pure Python 3.12 stdlib ONLY (runs offline in `/opt/pipx/bin/pytest`).
  - Pure Direct Root `.tar.gz` layout (`manifest.json.gz` + `<lang>/<col>/<canonId>.json.gz`),
    100% compatible with `scripts/deploy-hf-and-cf.sh` (`sync_translations_to_hf()`) and
    `vite.config.ts` local `.cache/translations/` serving.
  - Reproducible deterministic tar/gzip headers (`uid=0, gid=0, mtime=0, mode=0644`).
  - Fail-closed non-`v*` GitHub Release tag guard (default `translations-cdn-v1`) AND
    remote `git ls-remote --heads` branch-collision guard (refusing tags that match an
    existing remote git branch such as `refs/heads/cdn-translations-v1`) so
    `.github/workflows/deploy-cloudflare-prod.yml` (`tags: ['v*']`) is NEVER triggered
    and git/GitHub ref resolution is NEVER ambiguous.
  - Strict Contract 2 `data/translations-release.json` validation & atomic emission.
"""
from __future__ import annotations

import argparse
import datetime
import gzip
import hashlib
import json
import os
import pathlib
import posixpath
import re
import shutil
import subprocess
import sys
import tarfile
import urllib.parse
from typing import Any

# ==============================================================================
# 1. Canonical Constants (Contract 2 & Contract 4 Parity)
# ==============================================================================

STATIC_DB_LANG_CODES: tuple[str, ...] = (
    "zh-modern",
    "en",
    "ja",
    "ko",
    "vi",
    "th",
    "bo",
    "my",
    "si",
    "km",
    "lo",
    "hi",
    "mn",
    "fr",
    "de",
    "es",
    "pt",
    "it",
    "ru",
    "ar",
    "id",
    "ms",
    "nl",
    "pl",
    "tr",
    "uk",
    "ne",
    "ta",
)
STATIC_DB_LANG_SET: frozenset[str] = frozenset(STATIC_DB_LANG_CODES)
STATIC_DB_LANG_ORDER: dict[str, int] = {code: idx for idx, code in enumerate(STATIC_DB_LANG_CODES)}

STRICT_CBETA_CANON_ID_RE = re.compile(r"\A([A-Z]{1,3})(\d{2,3})n([A-Za-z]?\d{3,4}[A-Za-z]?)\Z")
SAFE_RELEASE_TAG_RE = re.compile(r"\A[A-Za-z0-9][A-Za-z0-9._-]{0,127}\Z")
SAFE_RELEASE_VERSION_RE = re.compile(r"\A[A-Za-z0-9][A-Za-z0-9._+-]{0,63}\Z")
SAFE_GH_REPO_RE = re.compile(r"\A[A-Za-z0-9][A-Za-z0-9_.-]{0,99}/[A-Za-z0-9_.-]{1,100}\Z")
SAFE_GIT_REMOTE_NAME_RE = re.compile(r"\A[A-Za-z0-9][A-Za-z0-9._-]{0,127}\Z")
GIT_OID_RE = re.compile(r"\A(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})\Z")
SHA256_HEX_RE = re.compile(r"\A[0-9a-f]{64}\Z")
LOCAL_HTTP_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost", "::1"})
DANGEROUS_KEYS: frozenset[str] = frozenset({"__proto__", "constructor", "prototype"})

DEFAULT_RELEASE_TAG = "translations-cdn-v1"
DEFAULT_GH_REPO = "fabushiios/sarva-dharani-kosa"
DEFAULT_MAX_BUNDLE_BYTES = 1_610_612_736  # 1.5 GiB (safely under GitHub's 2 GiB asset limit)
DEFAULT_GDRIVE_FOLDER_NAME = "sarva-dharani-translations"
DEFAULT_LS_REMOTE_TIMEOUT_SEC = 20.0


# ==============================================================================
# 2. Safety & Validation Guards (Fail-Closed)
# ==============================================================================

def _has_control_chars(value: str) -> bool:
    """Return True if value contains any ASCII C0/DEL or Unicode C1 control character."""
    return any(ord(ch) < 0x20 or 0x7F <= ord(ch) <= 0x9F for ch in value)


def validate_release_tag(tag: str) -> str:
    """
    Fail-closed non-`v*` GitHub Release tag guard.
    Protects `.github/workflows/deploy-cloudflare-prod.yml` (`tags: ['v*']`).
    """
    if not isinstance(tag, str) or not tag or tag != tag.strip():
        raise ValueError(f"Invalid release tag: {tag!r}")
    lower = tag.lower()
    if lower.startswith("v") or "refs/tags/v" in lower:
        raise ValueError(
            f"FORBIDDEN release tag {tag!r}: tags starting with 'v'/'V' trigger "
            f"production Cloudflare deploy (.github/workflows/deploy-cloudflare-prod.yml)!"
        )
    if not SAFE_RELEASE_TAG_RE.fullmatch(tag):
        raise ValueError(f"Unsafe release tag characters: {tag!r}")
    if ".." in tag or tag.endswith(".") or lower.endswith(".lock"):
        raise ValueError(f"Invalid git ref syntax in release tag: {tag!r}")
    return tag


def validate_release_version(version: str) -> str:
    """
    Validate dataset release version string so it can never traverse out of `out_dir`
    when interpolated into bundle archive filenames (`translations-v<version>-core.tar.gz`).
    """
    if not isinstance(version, str) or not version or version != version.strip():
        raise ValueError(f"Release version must be a trimmed non-empty string, got {version!r}")
    if (
        "/" in version
        or "\\" in version
        or ".." in version
        or not SAFE_RELEASE_VERSION_RE.fullmatch(version)
    ):
        raise ValueError(
            f"Unsafe or malformed release version {version!r}: "
            "expected [A-Za-z0-9][A-Za-z0-9._+-]{0,63} with no '..' or path separators"
        )
    return version


def validate_gh_repo(repo: str) -> str:
    """Validate GitHub repository identifier in strict `owner/repo` format."""
    if not isinstance(repo, str) or not repo or repo != repo.strip():
        raise ValueError(f"Invalid GitHub repo (expected owner/repo): {repo!r}")
    if _has_control_chars(repo):
        raise ValueError(f"GitHub repo contains forbidden control characters: {repo!r}")
    if ".." in repo or repo.startswith("-") or "/-" in repo or not SAFE_GH_REPO_RE.fullmatch(repo):
        raise ValueError(f"Invalid GitHub repo format (expected owner/repo): {repo!r}")
    owner, name = repo.split("/", 1)
    if owner in {".", ".."} or name in {".", ".."}:
        raise ValueError(f"Invalid GitHub repo format (expected owner/repo): {repo!r}")
    return repo


def resolve_git_remote_url(repo: str, git_remote: str | None = None) -> str:
    """
    Resolve and strictly validate the git remote target for `git ls-remote --heads`.
    Defaults to `https://github.com/<owner>/<repo>.git` derived from `--gh-repo` so
    collision checks work reliably outside a git working tree and honor `--gh-repo` overrides.

    Explicit `git_remote` overrides allow ONLY:
      1. Valid `https://` URLs with non-empty host, valid port, and no traversal/query/fragment/userinfo;
      2. Safe ASCII git remote names (e.g. `origin`, `upstream`); or
      3. Safe absolute local filesystem paths without `..` segments (for offline bare-repo testing).
    """
    if git_remote is None:
        safe_repo = validate_gh_repo(repo)
        return f"https://github.com/{safe_repo}.git"
    if not isinstance(git_remote, str) or not git_remote or git_remote != git_remote.strip():
        raise ValueError(f"Invalid git_remote value: {git_remote!r}")
    if _has_control_chars(git_remote) or any(ch.isspace() for ch in git_remote):
        raise ValueError(f"git_remote contains forbidden whitespace or control characters: {git_remote!r}")
    if git_remote.startswith("-") or ";" in git_remote or "::" in git_remote or "\\" in git_remote:
        raise ValueError(f"Unsafe git_remote syntax: {git_remote!r}")

    # 1. Strict https:// URL
    if git_remote.lower().startswith("https://"):
        parsed = urllib.parse.urlsplit(git_remote)
        if parsed.scheme != "https":
            raise ValueError(f"Unsupported git_remote scheme: {git_remote!r}")
        try:
            _ = parsed.port
        except ValueError as exc:
            raise ValueError(f"Invalid port in git_remote URL: {git_remote!r}") from exc
        if (
            not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
            or not parsed.path
            or parsed.path == "/"
        ):
            raise ValueError(f"Malformed https:// git_remote URL: {git_remote!r}")
        unquoted_path = urllib.parse.unquote(parsed.path)
        if "\\" in unquoted_path or ".." in pathlib.PurePosixPath(unquoted_path).parts:
            raise ValueError(f"Path traversal forbidden in git_remote URL: {git_remote!r}")
        return git_remote

    # 2. Safe ASCII git remote name (e.g. 'origin', 'upstream')
    if (
        SAFE_GIT_REMOTE_NAME_RE.fullmatch(git_remote)
        and ".." not in git_remote
        and not git_remote.endswith(".")
    ):
        return git_remote

    # 3. Safe absolute local filesystem path (for offline bare git repo testing)
    if git_remote.startswith("/") and git_remote != "/":
        if ":" in git_remote or ".." in pathlib.PurePosixPath(git_remote).parts:
            raise ValueError(f"Unsafe absolute local git_remote path: {git_remote!r}")
        return git_remote

    raise ValueError(
        f"Unsupported or unsafe git_remote {git_remote!r}: "
        "expected an https:// URL, a safe git remote name (e.g. 'origin'), "
        "or a safe absolute local repository path"
    )


def check_remote_branch_collision(
    tag: str,
    *,
    repo: str = DEFAULT_GH_REPO,
    git_remote: str | None = None,
    timeout_sec: float = DEFAULT_LS_REMOTE_TIMEOUT_SEC,
) -> str | None:
    """
    Query remote git heads via `git ls-remote --heads -- <remote> refs/heads/<tag>`.

    Returns:
      - Colliding branch commit OID (`str`) if remote branch `refs/heads/<tag>` exists.
      - `None` if no colliding remote branch exists (strictly empty stdout).

    Raises:
      - `ValueError` if `tag`, `repo`, or `git_remote` is syntactically invalid.
      - `RuntimeError` (fail-closed) if `git ls-remote` fails, times out, `git` is missing,
        or stdout contains any malformed line, invalid 40/64-hex OID, non-tab delimiter,
        trailing garbage, blank line, or unexpected refname.
    """
    safe_tag = validate_release_tag(tag)
    target_remote = resolve_git_remote_url(repo, git_remote)
    expected_ref = f"refs/heads/{safe_tag}"
    cmd = ["git", "ls-remote", "--heads", "--", target_remote, expected_ref]
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"

    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout_sec,
            env=env,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError(
            f"Fail-closed branch-collision check failed for release tag {safe_tag!r} "
            f"against {target_remote!r}: {exc}. "
            "Refusing to create/upload GitHub Release without verifying remote branches."
        ) from exc

    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip() or f"exit code {proc.returncode}"
        raise RuntimeError(
            f"Fail-closed branch-collision check failed for release tag {safe_tag!r} "
            f"against {target_remote!r} (git ls-remote exit {proc.returncode}): {detail}. "
            "Refusing to create/upload GitHub Release without verifying remote branches."
        )

    stdout = proc.stdout if proc.stdout is not None else ""
    if stdout == "":
        return None

    lines = stdout.splitlines()
    if not lines:
        raise RuntimeError(
            f"Fail-closed branch-collision check received blank git ls-remote output "
            f"for {safe_tag!r} against {target_remote!r}: {stdout!r}"
        )

    matched_oid: str | None = None
    for raw_line in lines:
        if not raw_line or raw_line != raw_line.strip():
            raise RuntimeError(
                f"Fail-closed branch-collision check received blank or whitespace-padded "
                f"git ls-remote output for {safe_tag!r} against {target_remote!r}: {raw_line!r}"
            )
        parts = raw_line.split("\t")
        if len(parts) != 2:
            raise RuntimeError(
                f"Fail-closed branch-collision check received non-tab-delimited or multi-column "
                f"git ls-remote output for {safe_tag!r} against {target_remote!r}: {raw_line!r}"
            )
        oid, refname = parts[0], parts[1]
        if not GIT_OID_RE.fullmatch(oid):
            raise RuntimeError(
                f"Fail-closed branch-collision check received malformed commit OID in "
                f"git ls-remote output for {safe_tag!r} against {target_remote!r}: {raw_line!r}"
            )
        if not refname or any(ch.isspace() for ch in refname) or _has_control_chars(refname):
            raise RuntimeError(
                f"Fail-closed branch-collision check received malformed refname in "
                f"git ls-remote output for {safe_tag!r} against {target_remote!r}: {raw_line!r}"
            )
        if refname != expected_ref:
            raise RuntimeError(
                f"Fail-closed branch-collision check received unexpected refname {refname!r} "
                f"(expected {expected_ref!r}) from git ls-remote against {target_remote!r}: {raw_line!r}"
            )
        matched_oid = oid
    return matched_oid


def ensure_release_tag_does_not_collide_with_branch(
    tag: str,
    *,
    repo: str = DEFAULT_GH_REPO,
    git_remote: str | None = None,
    timeout_sec: float = DEFAULT_LS_REMOTE_TIMEOUT_SEC,
) -> str:
    """
    Fail-closed guard refusing any GitHub Release tag that matches an existing remote git
    branch (`refs/heads/<tag>`), preventing ambiguous ref resolution.
    """
    safe_tag = validate_release_tag(tag)
    safe_repo = validate_gh_repo(repo)
    colliding_oid = check_remote_branch_collision(
        safe_tag,
        repo=safe_repo,
        git_remote=git_remote,
        timeout_sec=timeout_sec,
    )
    if colliding_oid is not None:
        short_oid = colliding_oid[:12]
        remote_desc = safe_repo if git_remote is None else f"{safe_repo} (remote={git_remote})"
        raise ValueError(
            f"REF COLLISION: Cannot publish GitHub Release tag {safe_tag!r} on {remote_desc} "
            f"because remote git branch 'refs/heads/{safe_tag}' already exists ({short_oid}). "
            f"Creating a tag matching an existing branch name causes ambiguous git/GitHub ref resolution. "
            f"Use a distinct non-v* Release tag such as {DEFAULT_RELEASE_TAG!r}, or package offline for "
            f"raw-branch hosting via '--base-url https://raw.githubusercontent.com/{safe_repo}/{safe_tag}' "
            f"(without --upload-gh-release)."
        )
    return safe_tag


def validate_bundle_url(url: str, *, allow_local_url: bool = False) -> str:
    """Validate bundle download URL matching `scripts/deploy-hf-and-cf.sh`."""
    if not isinstance(url, str) or not url.strip():
        raise ValueError(f"Bundle URL must be a non-empty string, got {url!r}")
    if _has_control_chars(url):
        raise ValueError(f"Bundle URL contains forbidden control characters: {url!r}")
    cleaned = url.strip()
    parsed = urllib.parse.urlparse(cleaned)
    try:
        _ = parsed.port
    except ValueError as exc:
        raise ValueError(f"Bundle URL has invalid port: {cleaned!r}") from exc
    if not parsed.netloc or not parsed.hostname:
        raise ValueError(f"Bundle URL missing host: {cleaned!r}")
    scheme = parsed.scheme.lower()
    host = parsed.hostname.lower()
    if scheme == "https":
        return cleaned
    if scheme == "http" and allow_local_url and host in LOCAL_HTTP_HOSTS:
        return cleaned
    raise ValueError(
        f"Bundle URL must use https:// (or localhost http:// with --allow-local-url), got {cleaned!r}"
    )


def _has_dangerous_keys(obj: Any, depth: int = 0) -> bool:
    if depth > 12:
        return True
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in DANGEROUS_KEYS:
                return True
            if _has_dangerous_keys(v, depth + 1):
                return True
    elif isinstance(obj, list):
        for item in obj:
            if _has_dangerous_keys(item, depth + 1):
                return True
    return False


def _atomic_write_bytes(path: pathlib.Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp.{os.getpid()}")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def _write_gzip_json_atomic(path: pathlib.Path, obj: Any) -> None:
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp.{os.getpid()}")
    try:
        with tmp.open("wb") as fh:
            with gzip.GzipFile(filename="", mode="wb", fileobj=fh, compresslevel=6, mtime=0) as gz:
                gz.write(raw)
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def compute_sha256(path: pathlib.Path) -> tuple[str, int]:
    h = hashlib.sha256()
    size = 0
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
            size += len(chunk)
    return h.hexdigest().lower(), size


# ==============================================================================
# 3. Manifest Builder & Directory Validation (Pure Direct Root Layout)
# ==============================================================================

def build_manifest_from_dir(
    translations_dir: pathlib.Path,
    *,
    version: str,
    generated_at: str | None = None,
    write_manifest: bool = True,
) -> dict[str, Any]:
    """
    Scan `<translations_dir>/<lang>/<col>/<canonId>.json.gz` and construct an exact
    Contract 2 `manifest.json.gz` object.
    """
    version = validate_release_version(version)
    if not translations_dir.is_dir():
        raise FileNotFoundError(f"Translations directory does not exist: {translations_dir}")
    if (translations_dir / "translations").exists():
        raise ValueError(
            f"Forbidden nested 'translations/' directory inside {translations_dir}; "
            "pure direct root layout required!"
        )

    model_counts_by_lang: dict[str, dict[str, int]] = {}
    scriptures: dict[str, list[str]] = {}
    counts: dict[str, int] = {}

    for lang_dir in sorted(translations_dir.iterdir()):
        if lang_dir.name == "manifest.json.gz":
            continue
        if lang_dir.is_symlink():
            raise ValueError(f"Forbidden symlink in translations dir: {lang_dir}")
        if not lang_dir.is_dir():
            raise ValueError(f"Unexpected top-level file in translations dir: {lang_dir.name}")
        lang = lang_dir.name
        if lang not in STATIC_DB_LANG_SET:
            raise ValueError(f"Invalid language directory {lang!r} (not in 28 static-DB codes)")

        for col_dir in sorted(lang_dir.iterdir()):
            if col_dir.is_symlink() or not col_dir.is_dir():
                raise ValueError(f"Unexpected entry inside {lang_dir}: {col_dir.name}")
            col = col_dir.name
            for fpath in sorted(col_dir.iterdir()):
                if fpath.is_symlink() or not fpath.is_file():
                    raise ValueError(f"Unexpected non-regular file inside {col_dir}: {fpath.name}")
                if not fpath.name.endswith(".json.gz"):
                    raise ValueError(f"Non-.json.gz file inside {col_dir}: {fpath.name}")
                canon_id = fpath.name[:-8]
                m = STRICT_CBETA_CANON_ID_RE.match(canon_id)
                if not m or m.group(1) != col:
                    raise ValueError(
                        f"Filename/collection mismatch: {fpath.relative_to(translations_dir)}"
                    )
                with gzip.open(fpath, "rt", encoding="utf-8") as gz:
                    doc = json.load(gz)
                if not isinstance(doc, dict) or _has_dangerous_keys(doc):
                    raise ValueError(f"Corrupt or unsafe JSON object in {fpath}")
                if doc.get("id") != canon_id or doc.get("lang") != lang:
                    raise ValueError(
                        f"Metadata mismatch in {fpath}: id={doc.get('id')!r}, lang={doc.get('lang')!r}"
                    )
                model_name = doc.get("model")
                if not isinstance(model_name, str) or not model_name.strip():
                    raise ValueError(f"Missing non-empty 'model' in {fpath}")
                clean_model = model_name.strip()
                mcounts = model_counts_by_lang.setdefault(lang, {})
                mcounts[clean_model] = mcounts.get(clean_model, 0) + 1
                scriptures.setdefault(canon_id, []).append(lang)
                counts[lang] = counts.get(lang, 0) + 1

    # Canonical deterministic ordering (majority model per language with lexicographic tie-break)
    ordered_languages = sorted(counts.keys(), key=lambda c: STATIC_DB_LANG_ORDER.get(c, 999))
    ordered_models = {
        lang: sorted(model_counts_by_lang[lang].items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
        for lang in ordered_languages
    }
    ordered_counts = {lang: counts[lang] for lang in ordered_languages}
    ordered_scriptures = {
        cid: sorted(langs, key=lambda c: STATIC_DB_LANG_ORDER.get(c, 999))
        for cid, langs in sorted(scriptures.items())
    }

    manifest: dict[str, Any] = {
        "version": version,
        "generatedAt": generated_at
        or datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "models": ordered_models,
        "languages": ordered_languages,
        "scriptures": ordered_scriptures,
        "counts": ordered_counts,
    }

    if write_manifest:
        _write_gzip_json_atomic(translations_dir / "manifest.json.gz", manifest)
    return manifest


def collect_validated_translation_files(
    translations_dir: pathlib.Path,
) -> tuple[dict[str, Any], list[tuple[str, pathlib.Path]]]:
    """
    Validate pure direct root directory layout and return `(manifest, [(rel_posix, abs_path), ...])`
    with `manifest.json.gz` strictly first, followed by lexicographically sorted shard files.
    """
    if not translations_dir.is_dir():
        raise FileNotFoundError(f"Translations directory does not exist: {translations_dir}")
    if (translations_dir / "translations").exists():
        raise ValueError(
            f"Forbidden nested 'translations/' directory inside {translations_dir}; "
            "pure direct root layout required!"
        )

    manifest_path = translations_dir / "manifest.json.gz"
    if not manifest_path.is_file() or manifest_path.is_symlink():
        raise FileNotFoundError(f"Missing regular manifest.json.gz in {translations_dir}")

    with gzip.open(manifest_path, "rt", encoding="utf-8") as gz:
        manifest = json.load(gz)
    if not isinstance(manifest, dict) or _has_dangerous_keys(manifest):
        raise ValueError("manifest.json.gz is not a safe JSON object")
    validate_release_version(manifest.get("version"))
    if not isinstance(manifest.get("languages"), list) or not isinstance(
        manifest.get("scriptures"), dict
    ):
        raise ValueError("manifest.json.gz missing 'languages' list or 'scriptures' dict")

    shard_files: list[tuple[str, pathlib.Path]] = []
    for root, dirs, files in os.walk(translations_dir, followlinks=False):
        dirs.sort()
        files.sort()
        root_p = pathlib.Path(root)
        for dname in dirs:
            dp = root_p / dname
            if dp.is_symlink():
                raise ValueError(f"Forbidden symlink directory: {dp}")
        for fname in files:
            fp = root_p / fname
            if fp.is_symlink() or not fp.is_file():
                raise ValueError(f"Forbidden non-regular file: {fp}")
            rel = fp.relative_to(translations_dir).as_posix()
            if rel == "manifest.json.gz":
                continue
            parts = rel.split("/")
            if len(parts) != 3 or not parts[2].endswith(".json.gz"):
                raise ValueError(f"Unexpected file path in translations dir: {rel}")
            lang, col, bname = parts
            if lang not in STATIC_DB_LANG_SET:
                raise ValueError(f"Invalid language code {lang!r} in {rel}")
            canon_id = bname[:-8]
            m = STRICT_CBETA_CANON_ID_RE.match(canon_id)
            if not m or m.group(1) != col:
                raise ValueError(f"Invalid CBETA path {rel}")
            shard_files.append((rel, fp))

    shard_files.sort(key=lambda item: item[0])
    all_files = [("manifest.json.gz", manifest_path)] + shard_files
    return manifest, all_files


# ==============================================================================
# 4. Deterministic Reproducible Pure-Direct-Root `.tar.gz` Builder
# ==============================================================================

def verify_tar_gz_bundle(archive_path: pathlib.Path) -> tuple[int, str, int]:
    """Verify `.tar.gz` bundle safety (no absolute paths, .., symlinks, mixed prefix) & SHA-256."""
    member_count = 0
    with tarfile.open(archive_path, mode="r:gz") as tf:
        for member in tf.getmembers():
            raw = member.name
            if not raw or "\\" in raw or _has_control_chars(raw):
                raise ValueError(f"Unsafe tar member name in {archive_path.name}: {raw!r}")
            if raw.startswith("/") or re.match(r"\A[A-Za-z]:", raw) or posixpath.isabs(raw):
                raise ValueError(f"Absolute tar member in {archive_path.name}: {raw!r}")
            parts = raw.split("/")
            if ".." in parts:
                raise ValueError(f"Traversal tar member in {archive_path.name}: {raw!r}")
            clean_parts = [p for p in parts if p and p != "."]
            if member.isreg() and not clean_parts:
                raise ValueError(f"Empty or dot-only regular tar member in {archive_path.name}: {raw!r}")
            if clean_parts and clean_parts[0] == "translations":
                raise ValueError(
                    f"Unexpected 'translations/' wrapper in direct-root bundle {archive_path.name}: {raw!r}"
                )
            if not (member.isreg() or member.isdir()):
                raise ValueError(
                    f"Forbidden non-regular tar member in {archive_path.name}: {raw!r} (type={member.type!r})"
                )
            if member.isreg():
                member_count += 1
    if member_count == 0:
        raise ValueError(f"Empty bundle written: {archive_path}")
    sha256, size_bytes = compute_sha256(archive_path)
    return member_count, sha256, size_bytes


def _write_deterministic_tar_gz(
    archive_path: pathlib.Path, files: list[tuple[str, pathlib.Path]]
) -> None:
    archive_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = archive_path.with_name(f".{archive_path.name}.tmp.{os.getpid()}")
    try:
        with tmp.open("wb") as raw_fh:
            with gzip.GzipFile(
                filename="", mode="wb", fileobj=raw_fh, compresslevel=6, mtime=0
            ) as gz_fh:
                with tarfile.open(fileobj=gz_fh, mode="w", format=tarfile.PAX_FORMAT) as tf:
                    for rel_posix, abs_path in files:
                        data = abs_path.read_bytes()
                        info = tarfile.TarInfo(name=rel_posix)
                        info.size = len(data)
                        info.mode = 0o644
                        info.mtime = 0
                        info.uid = 0
                        info.gid = 0
                        info.uname = ""
                        info.gname = ""
                        info.type = tarfile.REGTYPE
                        with abs_path.open("rb") as src_fh:
                            tf.addfile(info, src_fh)
        os.replace(tmp, archive_path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def build_release_bundles(
    translations_dir: pathlib.Path,
    out_dir: pathlib.Path,
    *,
    version: str | None = None,
    max_bundle_bytes: int = DEFAULT_MAX_BUNDLE_BYTES,
) -> dict[str, Any]:
    """
    Package `translations_dir` into 1+ deterministic pure-direct-root `.tar.gz` bundle(s),
    self-verify every archive, and return bundle metadata.
    """
    if max_bundle_bytes <= 0:
        raise ValueError(f"max_bundle_bytes must be positive, got {max_bundle_bytes}")
    manifest, all_files = collect_validated_translation_files(translations_dir)
    manifest_version = validate_release_version(manifest["version"])
    if version is not None:
        safe_requested = validate_release_version(version)
        if safe_requested != manifest_version:
            raise ValueError(
                f"Version mismatch: --version={version!r} != manifest.json.gz version={manifest_version!r}"
            )
    resolved_version = manifest_version

    # Partition files into chunks respecting max_bundle_bytes (manifest.json.gz always in part 1)
    partitions: list[list[tuple[str, pathlib.Path]]] = []
    cur_part: list[tuple[str, pathlib.Path]] = []
    cur_bytes = 0
    for rel_posix, abs_path in all_files:
        fsize = abs_path.stat().st_size + 1024  # tar header overhead allowance
        if cur_part and cur_bytes + fsize > max_bundle_bytes:
            partitions.append(cur_part)
            cur_part = []
            cur_bytes = 0
        cur_part.append((rel_posix, abs_path))
        cur_bytes += fsize
    if cur_part:
        partitions.append(cur_part)

    out_dir.mkdir(parents=True, exist_ok=True)
    resolved_out_dir = out_dir.resolve()
    bundles_info: list[dict[str, Any]] = []
    single = len(partitions) == 1
    for idx, part_files in enumerate(partitions, start=1):
        bundle_name = (
            f"translations-v{resolved_version}-core.tar.gz"
            if single
            else f"translations-v{resolved_version}-part{idx:02d}.tar.gz"
        )
        bundle_path = out_dir / bundle_name
        if bundle_path.resolve().parent != resolved_out_dir:
            raise ValueError(
                f"Bundle path escaped output directory: {bundle_path!r} (out_dir={out_dir!r})"
            )
        _write_deterministic_tar_gz(bundle_path, part_files)
        member_count, sha256, size_bytes = verify_tar_gz_bundle(bundle_path)
        bundles_info.append(
            {
                "name": bundle_name,
                "path": str(bundle_path),
                "sha256": sha256,
                "sizeBytes": size_bytes,
                "memberCount": member_count,
            }
        )

    return {
        "version": resolved_version,
        "manifest": manifest,
        "totalFiles": len(all_files),
        "bundles": bundles_info,
    }


def write_release_descriptor(
    descriptor_path: pathlib.Path,
    *,
    version: str,
    bundles_info: list[dict[str, Any]],
    base_url: str,
    allow_local_url: bool = False,
) -> dict[str, Any]:
    """Emit Contract 2 `data/translations-release.json` atomically."""
    safe_version = validate_release_version(version)
    cleaned_base = base_url.rstrip("/")
    descriptor_bundles: list[dict[str, Any]] = []
    for item in bundles_info:
        name = str(item["name"]).strip()
        if not name or "/" in name or "\\" in name or ".." in name:
            raise ValueError(f"Unsafe or empty bundle name: {name!r}")
        url = validate_bundle_url(f"{cleaned_base}/{name}", allow_local_url=allow_local_url)
        sha256 = str(item["sha256"]).strip().lower()
        if not SHA256_HEX_RE.match(sha256):
            raise ValueError(f"Invalid SHA-256 hex digest: {sha256!r}")
        size_bytes = int(item["sizeBytes"])
        if size_bytes <= 0:
            raise ValueError(f"Bundle sizeBytes must be > 0, got {size_bytes}")
        descriptor_bundles.append(
            {
                "name": name,
                "url": url,
                "sha256": sha256,
                "sizeBytes": size_bytes,
            }
        )

    descriptor: dict[str, Any] = {
        "version": safe_version,
        "bundles": descriptor_bundles,
    }
    raw = (json.dumps(descriptor, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    _atomic_write_bytes(descriptor_path, raw)
    return descriptor


# ==============================================================================
# 5. Non-`v*` GitHub Release Upload & Google Drive Backup Helpers
# ==============================================================================

def upload_bundles_to_gh_release(
    *,
    tag: str,
    repo: str,
    version: str,
    bundle_paths: list[pathlib.Path],
    git_remote: str | None = None,
    ls_remote_timeout_sec: float = DEFAULT_LS_REMOTE_TIMEOUT_SEC,
) -> None:
    """Upload bundle(s) to a non-`v*`, non-branch-colliding GitHub Release (idempotent create/clobber)."""
    safe_tag = validate_release_tag(tag)
    safe_repo = validate_gh_repo(repo)
    safe_version = validate_release_version(version)
    if not bundle_paths:
        raise ValueError("No bundle paths provided for GitHub Release upload")
    for bp in bundle_paths:
        if not bp.is_file():
            raise FileNotFoundError(f"Bundle not found: {bp}")

    ensure_release_tag_does_not_collide_with_branch(
        safe_tag,
        repo=safe_repo,
        git_remote=git_remote,
        timeout_sec=ls_remote_timeout_sec,
    )

    view_proc = subprocess.run(
        ["gh", "release", "view", safe_tag, "--repo", safe_repo],
        capture_output=True,
        text=True,
    )
    if view_proc.returncode == 0:
        cmd = [
            "gh",
            "release",
            "upload",
            safe_tag,
            *[str(p) for p in bundle_paths],
            "--repo",
            safe_repo,
            "--clobber",
        ]
    else:
        cmd = [
            "gh",
            "release",
            "create",
            safe_tag,
            *[str(p) for p in bundle_paths],
            "--repo",
            safe_repo,
            "--target",
            "main",
            "--latest=false",
            "--title",
            f"Static Academic Scripture Translations CDN Bundle (v{safe_version})",
            "--notes",
            (
                "Pre-built static academic Buddhist scripture translation database "
                "(Vernacular Chinese 白话文 + 27 World Languages) for HF Model Hub CDN sync. "
                "Non-v* data release tag."
            ),
        ]
    subprocess.run(cmd, check=True)


def backup_bundles_to_gdrive(
    *,
    bundle_paths: list[pathlib.Path],
    folder_id: str | None = None,
    folder_name: str = DEFAULT_GDRIVE_FOLDER_NAME,
) -> dict[str, Any]:
    """Back up bundle(s) to Google Drive folder via authenticated `gdrive` CLI."""
    resolved_folder_id = folder_id
    if not resolved_folder_id:
        search_proc = subprocess.run(
            ["gdrive", "readonly", "search", "--name-contains", folder_name, "--json"],
            capture_output=True,
            text=True,
            check=True,
        )
        found = json.loads(search_proc.stdout or "[]")
        items = found if isinstance(found, list) else found.get("files", [])
        for it in items:
            if (
                it.get("name") == folder_name
                and it.get("mimeType") == "application/vnd.google-apps.folder"
            ):
                resolved_folder_id = it.get("id")
                break
        if not resolved_folder_id:
            mk_proc = subprocess.run(
                ["gdrive", "mutate", "mkdir", folder_name, "--json"],
                capture_output=True,
                text=True,
                check=True,
            )
            mk_obj = json.loads(mk_proc.stdout)
            resolved_folder_id = mk_obj["id"]

    # List existing files to update in-place instead of creating duplicates
    ls_proc = subprocess.run(
        ["gdrive", "readonly", "ls", resolved_folder_id, "--max", "100", "--json"],
        capture_output=True,
        text=True,
        check=True,
    )
    ls_obj = json.loads(ls_proc.stdout or "[]")
    existing_items = ls_obj if isinstance(ls_obj, list) else ls_obj.get("files", [])
    existing_by_name = {it.get("name"): it.get("id") for it in existing_items if it.get("name")}

    uploaded: list[dict[str, str]] = []
    for bp in bundle_paths:
        existing_id = existing_by_name.get(bp.name)
        if existing_id:
            proc = subprocess.run(
                ["gdrive", "mutate", "update", existing_id, str(bp), "--json"],
                capture_output=True,
                text=True,
                check=True,
            )
        else:
            proc = subprocess.run(
                ["gdrive", "mutate", "upload", str(bp), "--parent", resolved_folder_id, "--json"],
                capture_output=True,
                text=True,
                check=True,
            )
        res = json.loads(proc.stdout or "{}")
        uploaded.append({"name": bp.name, "id": str(res.get("id", existing_id or ""))})

    return {"folderId": resolved_folder_id, "uploaded": uploaded}


# ==============================================================================
# 6. CLI Entrypoint
# ==============================================================================

def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        description="Package verified M3 static scripture translations into reproducible .tar.gz bundles & Contract 2 descriptor."
    )
    ap.add_argument(
        "--translations-dir",
        type=pathlib.Path,
        required=True,
        help="Verified direct-root translations dir containing manifest.json.gz & <lang>/<col>/<canonId>.json.gz",
    )
    ap.add_argument(
        "--out-dir",
        type=pathlib.Path,
        default=pathlib.Path.home() / ".cache" / "sarva-translations" / "release-bundles",
        help="Output directory for deterministic .tar.gz release bundle(s)",
    )
    ap.add_argument(
        "--version",
        type=str,
        default=None,
        help="Release semver version (defaults to manifest.json.gz version; required with --rebuild-manifest)",
    )
    ap.add_argument(
        "--rebuild-manifest",
        action="store_true",
        help="Rebuild manifest.json.gz deterministically from verified files on disk before packaging",
    )
    ap.add_argument(
        "--descriptor-out",
        type=pathlib.Path,
        default=None,
        help="Optional path to emit Contract 2 descriptor JSON (e.g. data/translations-release.json)",
    )
    ap.add_argument(
        "--release-tag",
        type=str,
        default=DEFAULT_RELEASE_TAG,
        help=f"Non-v* GitHub Release tag (default: {DEFAULT_RELEASE_TAG})",
    )
    ap.add_argument(
        "--gh-repo",
        type=str,
        default=DEFAULT_GH_REPO,
        help=f"GitHub repository in owner/repo format (default: {DEFAULT_GH_REPO})",
    )
    ap.add_argument(
        "--base-url",
        type=str,
        default=None,
        help=(
            "Override download base URL (default: https://github.com/<gh-repo>/releases/download/<release-tag>; "
            "e.g. https://raw.githubusercontent.com/<gh-repo>/cdn-translations-v1 for raw-branch hosting "
            "without --upload-gh-release)"
        ),
    )
    ap.add_argument(
        "--allow-local-url",
        action="store_true",
        help="Allow http://127.0.0.1|localhost|::1 base URLs (for local unit/E2E testing only)",
    )
    ap.add_argument(
        "--max-bundle-bytes",
        type=int,
        default=DEFAULT_MAX_BUNDLE_BYTES,
        help=f"Max bytes per tar.gz bundle (default: {DEFAULT_MAX_BUNDLE_BYTES})",
    )
    ap.add_argument(
        "--upload-gh-release",
        action="store_true",
        help="Upload packaged bundle(s) to the non-v* GitHub Release",
    )
    ap.add_argument(
        "--git-remote",
        type=str,
        default=None,
        help="Optional git remote name or URL for remote branch-collision checks (default: https://github.com/<gh-repo>.git)",
    )
    ap.add_argument(
        "--check-ref-collision",
        action="store_true",
        help="Run remote git ls-remote --heads branch-collision check even when --upload-gh-release is not set",
    )
    ap.add_argument(
        "--backup-gdrive",
        action="store_true",
        help="Upload packaged bundle(s) to Google Drive backup folder",
    )
    ap.add_argument(
        "--gdrive-folder-id",
        type=str,
        default=None,
        help="Optional existing Google Drive folder ID for --backup-gdrive",
    )
    return ap.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    safe_tag = validate_release_tag(args.release_tag)
    safe_repo = validate_gh_repo(args.gh_repo)
    if args.version is not None:
        validate_release_version(args.version)
    if args.upload_gh_release or args.check_ref_collision:
        resolve_git_remote_url(safe_repo, args.git_remote)

    if args.check_ref_collision and not args.upload_gh_release:
        ensure_release_tag_does_not_collide_with_branch(
            safe_tag,
            repo=safe_repo,
            git_remote=args.git_remote,
        )

    if args.rebuild_manifest:
        ver = args.version or "1.0.0"
        manifest = build_manifest_from_dir(args.translations_dir, version=ver, write_manifest=True)
        print(
            f"[package_translations] Rebuilt manifest.json.gz version={manifest['version']} "
            f"langs={len(manifest['languages'])} scriptures={len(manifest['scriptures'])}"
        )

    pkg = build_release_bundles(
        args.translations_dir,
        args.out_dir,
        version=args.version,
        max_bundle_bytes=args.max_bundle_bytes,
    )
    version = pkg["version"]
    bundles_info = pkg["bundles"]
    bundle_paths = [pathlib.Path(b["path"]) for b in bundles_info]

    for b in bundles_info:
        print(
            f"[package_translations] Bundle {b['name']} | files={b['memberCount']} "
            f"| size={b['sizeBytes']:,} B | sha256={b['sha256']}"
        )

    if args.upload_gh_release:
        upload_bundles_to_gh_release(
            tag=safe_tag,
            repo=safe_repo,
            version=version,
            bundle_paths=bundle_paths,
            git_remote=args.git_remote,
        )
        print(f"[package_translations] Uploaded {len(bundle_paths)} bundle(s) to GitHub Release {safe_tag}")

    if args.backup_gdrive:
        gd_res = backup_bundles_to_gdrive(
            bundle_paths=bundle_paths,
            folder_id=args.gdrive_folder_id,
        )
        print(
            f"[package_translations] Backed up {len(gd_res['uploaded'])} bundle(s) to "
            f"Google Drive folderId={gd_res['folderId']}"
        )

    if args.descriptor_out is not None:
        base_url = (
            args.base_url
            or f"https://github.com/{safe_repo}/releases/download/{safe_tag}"
        )
        desc = write_release_descriptor(
            args.descriptor_out,
            version=version,
            bundles_info=bundles_info,
            base_url=base_url,
            allow_local_url=args.allow_local_url,
        )
        print(
            f"[package_translations] Wrote descriptor {args.descriptor_out} "
            f"(version={desc['version']}, bundles={len(desc['bundles'])})"
        )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
