#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 一键部署脚本：
#   1. Hugging Face ZeroGPU Space (托管 48kHz 古典梵文神经 VITS 实时推理 API，供首次访问零等待发音)
#   2. Hugging Face Model Hub CDN (托管 48kHz 梵文神经 VITS ONNX 模型与全量云端语料检索分片，供浏览器后台缓存)
#   3. Hugging Face Static Space (免费托管完整前端与后台 WebAssembly 神经缓存引擎)
#   4. Cloudflare Pages (全球边缘 CDN 部署，可选)
#
# 用法：
#   export HF_TOKEN="hf_xxxxxxxx"
#   export CLOUDFLARE_API_TOKEN="xxxxxxxx"   # 可选
#   bash scripts/deploy-hf-and-cf.sh
# ==============================================================================

SPACE_NAME="${HF_SPACE_NAME:-sarva-dharani-kosa}"
TTS_API_SPACE_NAME="${HF_TTS_API_SPACE_NAME:-sarva-dharani-kosa-tts-api}"
MODEL_REPO_NAME="${HF_MODEL_REPO_NAME:-sarva-dharani-kosa-tts}"
CF_PROJECT_NAME="${CF_PAGES_PROJECT:-sarva-dharani-kosa}"
TRANSLATIONS_RELEASE_FILE="${TRANSLATIONS_RELEASE_FILE:-data/translations-release.json}"
FORCE_SYNC_TRANSLATIONS="${FORCE_SYNC_TRANSLATIONS:-0}"

HF_ONLY=0
SYNC_TRANSLATIONS_ONLY=0
for arg in "$@"; do
  case "${arg}" in
    --hf-only)
      HF_ONLY=1
      ;;
    --sync-translations-only)
      SYNC_TRANSLATIONS_ONLY=1
      ;;
    *)
      echo "❌ 未知参数: ${arg}（支持: --hf-only, --sync-translations-only）" >&2
      exit 2
      ;;
  esac
done

CLEANUP_DIRS=()
ACTIVE_CHILD_PID=""
cleanup_temp_dirs() {
  local d
  for d in "${CLEANUP_DIRS[@]+"${CLEANUP_DIRS[@]}"}"; do
    if [ -n "${d}" ] && [ -d "${d}" ]; then
      rm -rf "${d}"
    fi
  done
}
handle_signal() {
  trap '' INT TERM
  local sig="$1"
  local code="$2"
  if [ -n "${ACTIVE_CHILD_PID}" ] && kill -0 "${ACTIVE_CHILD_PID}" 2>/dev/null; then
    # Non-interactive bash sets SIGINT=SIG_IGN on background (&) children before exec;
    # forward SIGTERM for INT too so the child terminates immediately even during startup.
    local forward_sig="${sig}"
    if [ "${forward_sig}" = "INT" ]; then
      forward_sig="TERM"
    fi
    kill -"${forward_sig}" "${ACTIVE_CHILD_PID}" 2>/dev/null || true
    wait "${ACTIVE_CHILD_PID}" 2>/dev/null || true
  fi
  ACTIVE_CHILD_PID=""
  exit "${code}"
}
trap cleanup_temp_dirs EXIT
trap 'handle_signal INT 130' INT
trap 'handle_signal TERM 143' TERM

sync_translations_to_hf() {
  local model_id="${1}"
  local release_file="${2:-${TRANSLATIONS_RELEASE_FILE}}"

  if [ ! -f "${release_file}" ]; then
    echo "ℹ️ 未检测到 ${release_file}，跳过预译经文包 (translations/) CDN 同步。"
    return 0
  fi

  local trans_tmp_dir
  trans_tmp_dir="$(mktemp -d)"
  CLEANUP_DIRS+=("${trans_tmp_dir}")

  python3 - "${model_id}" "${release_file}" "${trans_tmp_dir}" <<'EOF' &
import atexit
import gzip
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import urllib.parse
import zlib
from pathlib import Path, PurePosixPath

_active_curl_proc: subprocess.Popen | None = None
_cancelled_signal: int | None = None


def _terminate_active_curl() -> None:
    global _active_curl_proc
    proc = _active_curl_proc
    if proc is None:
        return
    if proc.poll() is None:
        try:
            proc.terminate()
        except OSError:
            pass
        try:
            proc.wait(timeout=0.5)
        except subprocess.TimeoutExpired:
            try:
                proc.kill()
            except OSError:
                pass
            try:
                proc.wait(timeout=2.0)
            except Exception:
                pass
    _active_curl_proc = None


atexit.register(_terminate_active_curl)


def _on_signal(signum: int, _frame: object) -> None:
    global _cancelled_signal
    if _cancelled_signal is None:
        _cancelled_signal = signum
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    # Do not call proc.wait() inside the signal handler: Popen.wait() holds a
    # non-reentrant _waitpid_lock on the main thread. Raising SystemExit unwinds
    # Popen.wait() immediately, releasing the lock so finally/atexit reaps curl.
    raise SystemExit(128 + signum)


signal.signal(signal.SIGTERM, _on_signal)
signal.signal(signal.SIGINT, _on_signal)

from huggingface_hub import HfApi

model_id = sys.argv[1]
release_file = Path(sys.argv[2])
tmp_dir = Path(sys.argv[3])
force_sync = os.environ.get("FORCE_SYNC_TRANSLATIONS", "0").strip() == "1"

SHA256_RE = re.compile(r"\A[0-9a-fA-F]{64}\Z")
WIN_DRIVE_RE = re.compile(r"\A[A-Za-z]:")
LOCAL_HTTP_HOSTS = {"127.0.0.1", "localhost", "::1"}


def fail(msg: str) -> None:
    print(f"❌ [translations-sync] {msg}", file=sys.stderr)
    sys.exit(1)


try:
    descriptor = json.loads(release_file.read_text(encoding="utf-8"))
except Exception as exc:
    fail(f"Failed to parse descriptor JSON {release_file}: {exc}")

if not isinstance(descriptor, dict):
    fail(f"Descriptor {release_file} must be a JSON object")

target_version = descriptor.get("version")
if not isinstance(target_version, str) or not target_version.strip():
    fail("Descriptor 'version' must be a non-empty string")
target_version = target_version.strip()

bundles = descriptor.get("bundles")
if not isinstance(bundles, list):
    fail("Descriptor 'bundles' must be a JSON array")

if len(bundles) == 0:
    print(
        f"ℹ️ [translations-sync] {release_file} (v{target_version}) bundles 为空，跳过 translations/ CDN 同步。"
    )
    sys.exit(0)

validated_bundles: list[dict[str, object]] = []
for idx, raw_bundle in enumerate(bundles):
    if not isinstance(raw_bundle, dict):
        fail(f"bundles[{idx}] must be a JSON object")

    url = raw_bundle.get("url")
    if not isinstance(url, str) or not url.strip():
        fail(f"bundles[{idx}].url must be a non-empty string")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in url):
        fail(f"Bundle #{idx} url contains disallowed control characters")
    url = url.strip()
    try:
        parsed = urllib.parse.urlparse(url)
        parsed_hostname = parsed.hostname
        _ = parsed.port
    except ValueError as exc:
        fail(f"bundles[{idx}].url is invalid ({url!r}): {exc}")
    if parsed.scheme == "https":
        if not parsed.netloc or not parsed_hostname:
            fail(f"bundles[{idx}].url missing host: {url!r}")
    elif parsed.scheme == "http" and (parsed_hostname or "").lower() in LOCAL_HTTP_HOSTS:
        pass
    else:
        fail(f"bundles[{idx}].url must use https:// (or local loopback http:// for testing): {url!r}")

    sha256_raw = raw_bundle.get("sha256")
    if not isinstance(sha256_raw, str) or not SHA256_RE.match(sha256_raw.strip()):
        fail(f"bundles[{idx}].sha256 must be a 64-char hex SHA-256 digest")
    expected_sha256 = sha256_raw.strip().lower()

    size_bytes = raw_bundle.get("sizeBytes")
    if size_bytes is not None:
        if isinstance(size_bytes, bool) or not isinstance(size_bytes, int) or size_bytes < 0:
            fail(f"bundles[{idx}].sizeBytes must be a non-negative integer")

    name = raw_bundle.get("name")
    if name is not None:
        if not isinstance(name, str) or not name.strip():
            fail(f"bundles[{idx}].name must be a non-empty string if provided")
        label = name.strip()
    else:
        label = f"bundle-{idx:03d}.tar.gz"

    validated_bundles.append(
        {
            "idx": idx,
            "label": label,
            "url": url,
            "sha256": expected_sha256,
            "sizeBytes": size_bytes,
        }
    )

api = HfApi(token=os.environ.get("HF_TOKEN") or None)

# 1. Remote version idempotency check on HF Model Hub (repo_type="model")
if not force_sync:
    try:
        exists = api.file_exists(
            repo_id=model_id,
            filename="translations/manifest.json.gz",
            repo_type="model",
        )
    except Exception as exc:
        print(f"⚠️ [translations-sync] Remote file_exists check failed ({exc}); proceeding with sync.")
        exists = False

    if exists:
        try:
            remote_path = api.hf_hub_download(
                repo_id=model_id,
                filename="translations/manifest.json.gz",
                repo_type="model",
                cache_dir=str(tmp_dir / "hf-cache"),
                force_download=True,
            )
            with gzip.open(remote_path, "rt", encoding="utf-8") as fh:
                remote_manifest = json.load(fh)
            if isinstance(remote_manifest, dict) and remote_manifest.get("version") == target_version:
                print(
                    f"ℹ️ [translations-sync] 远端 {model_id}/translations/manifest.json.gz "
                    f"版本已为 v{target_version}，幂等跳过同步（如需强制覆盖请设 FORCE_SYNC_TRANSLATIONS=1）。"
                )
                sys.exit(0)
            else:
                remote_ver = remote_manifest.get("version") if isinstance(remote_manifest, dict) else None
                print(
                    f"ℹ️ [translations-sync] 检测到版本更新：远端 {remote_ver!r} -> 目标 v{target_version}，开始同步。"
                )
        except Exception as exc:
            print(f"⚠️ [translations-sync] 无法解析远端 translations/manifest.json.gz ({exc})，将重新同步。")

# 2. Download, verify SHA-256, and safely unpack every bundle
downloads_dir = tmp_dir / "downloads"
extract_dir = tmp_dir / "extracted"
downloads_dir.mkdir(parents=True, exist_ok=True)
extract_dir.mkdir(parents=True, exist_ok=True)
extract_root = extract_dir.resolve()


def compute_sha256(file_path: Path) -> str:
    h = hashlib.sha256()
    with file_path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().lower()


def safe_extract_tar_gz(archive_path: Path, dest_root: Path) -> None:
    try:
        tf = tarfile.open(archive_path, mode="r:gz")
    except Exception as exc:
        fail(f"Failed to open tar.gz archive {archive_path.name}: {exc}")

    with tf:
        try:
            members = tf.getmembers()
        except (tarfile.TarError, EOFError, OSError, zlib.error) as exc:
            fail(f"Failed to read tar.gz archive {archive_path.name}: {exc}")

        for member in members:
            raw_name = member.name
            if not raw_name or "\x00" in raw_name or "\\" in raw_name:
                fail(f"Unsafe tar member name rejected: {raw_name!r}")
            if raw_name.startswith("/") or WIN_DRIVE_RE.match(raw_name) or PurePosixPath(raw_name).is_absolute():
                fail(f"Absolute path in tar archive rejected: {raw_name!r}")

            raw_parts = raw_name.split("/")
            if any(part == ".." for part in raw_parts):
                fail(f"Path traversal ('..') in tar archive rejected: {raw_name!r}")

            if not (member.isdir() or member.isreg()):
                fail(
                    f"Unsafe non-regular/non-directory tar member rejected "
                    f"(symlink/hardlink/device/fifo): {raw_name!r}"
                )

            clean_parts = [part for part in raw_parts if part and part != "."]
            if not clean_parts:
                if member.isdir():
                    continue
                fail(f"Empty tar file path rejected: {raw_name!r}")

            dest_path = (dest_root / PurePosixPath(*clean_parts)).resolve()
            if os.path.commonpath([str(dest_root), str(dest_path)]) != str(dest_root):
                fail(f"Tar member escapes extraction root: {raw_name!r}")

            try:
                if member.isdir():
                    if dest_path.exists() and not dest_path.is_dir():
                        fail(f"Tar directory collides with existing file: {raw_name!r}")
                    dest_path.mkdir(parents=True, exist_ok=True)
                else:
                    dest_path.parent.mkdir(parents=True, exist_ok=True)
                    if dest_path.is_symlink() or dest_path.is_dir():
                        fail(f"Tar file collides with directory or symlink: {raw_name!r}")
                    src_fh = tf.extractfile(member)
                    if src_fh is None:
                        fail(f"Unable to read regular tar member: {raw_name!r}")
                    with src_fh, dest_path.open("wb") as out_fh:
                        shutil.copyfileobj(src_fh, out_fh)
            except (OSError, tarfile.TarError, EOFError, zlib.error) as exc:
                fail(f"Tar extraction collision/error for {raw_name!r}: {exc}")


def run_curl_download(url: str, archive_path: Path, label: str) -> None:
    global _active_curl_proc
    if _cancelled_signal is not None:
        sys.exit(128 + _cancelled_signal)
    cmd = [
        "curl", "-fsSLg", "--connect-timeout", "30",
        "--retry", "3", "--retry-delay", "2",
        "-o", str(archive_path), "--", url,
    ]
    try:
        proc = subprocess.Popen(cmd)
    except (OSError, ValueError) as exc:
        fail(f"Failed to launch curl for {label} ({url!r}): {exc}")
    _active_curl_proc = proc
    try:
        if _cancelled_signal is not None:
            _terminate_active_curl()
            sys.exit(128 + _cancelled_signal)
        rc = proc.wait()
    finally:
        if _active_curl_proc is proc:
            if proc.poll() is None:
                _terminate_active_curl()
            else:
                _active_curl_proc = None
    if _cancelled_signal is not None:
        sys.exit(128 + _cancelled_signal)
    if rc != 0:
        fail(f"curl download failed for {label} ({url}): exit {rc}")


for item in validated_bundles:
    idx = int(item["idx"])
    label = str(item["label"])
    url = str(item["url"])
    expected_sha256 = str(item["sha256"])
    size_bytes = item["sizeBytes"]

    archive_path = downloads_dir / f"bundle-{idx:03d}.tar.gz"
    print(f"⬇️ [translations-sync] 下载 {label} ...")
    run_curl_download(url, archive_path, label)

    if _cancelled_signal is not None:
        sys.exit(128 + _cancelled_signal)

    actual_size = archive_path.stat().st_size
    if isinstance(size_bytes, int) and size_bytes > 0 and actual_size != size_bytes:
        fail(f"Size mismatch for {label}: expected {size_bytes} bytes, got {actual_size} bytes")

    actual_sha256 = compute_sha256(archive_path)
    if actual_sha256 != expected_sha256:
        fail(
            f"SHA-256 mismatch for {label}: expected {expected_sha256}, got {actual_sha256}"
        )

    safe_extract_tar_gz(archive_path, extract_root)
    archive_path.unlink(missing_ok=True)

# 3. Resolve upload root (direct or single-folder `translations/` wrapped) & validate manifest.json.gz
direct_manifest = extract_root / "manifest.json.gz"
wrapped_dir = extract_root / "translations"
wrapped_manifest = wrapped_dir / "manifest.json.gz"

if direct_manifest.is_file():
    if wrapped_dir.exists():
        fail(
            "Mixed direct and 'translations/'-wrapped bundle layouts detected; "
            "all bundles must use a consistent root layout"
        )
    upload_root = extract_root
    manifest_path = direct_manifest
elif wrapped_manifest.is_file():
    if [p.name for p in extract_root.iterdir()] != ["translations"]:
        fail(
            "Mixed direct and 'translations/'-wrapped bundle layouts detected; "
            "all bundles must use a consistent root layout"
        )
    if (wrapped_dir / "translations").exists():
        fail(
            "Nested 'translations/translations/' directory detected in unpacked bundle; "
            "all bundles must use a consistent root layout"
        )
    upload_root = wrapped_dir
    manifest_path = wrapped_manifest
else:
    fail("Unpacked translation bundle is missing required manifest.json.gz")

try:
    with gzip.open(manifest_path, "rt", encoding="utf-8") as fh:
        manifest = json.load(fh)
except Exception as exc:
    fail(f"Invalid gzip/JSON in unpacked manifest.json.gz: {exc}")

if not isinstance(manifest, dict):
    fail("Unpacked manifest.json.gz root must be a JSON object")

if manifest.get("version") != target_version:
    fail(
        f"Manifest version mismatch: descriptor says {target_version!r}, "
        f"unpacked manifest.json.gz says {manifest.get('version')!r}"
    )

if not isinstance(manifest.get("languages"), list) or not isinstance(manifest.get("scriptures"), dict):
    fail("Unpacked manifest.json.gz must contain 'languages' (list) and 'scriptures' (object)")

if _cancelled_signal is not None:
    sys.exit(128 + _cancelled_signal)

# 4. Upload ONLY to HF Model Hub (repo_type="model", path_in_repo="translations")
try:
    api.repo_info(repo_id=model_id, repo_type="model")
except Exception:
    if _cancelled_signal is not None:
        sys.exit(128 + _cancelled_signal)
    api.create_repo(repo_id=model_id, repo_type="model", exist_ok=True, private=False)

if _cancelled_signal is not None:
    sys.exit(128 + _cancelled_signal)

api.upload_folder(
    folder_path=str(upload_root),
    path_in_repo="translations",
    repo_id=model_id,
    repo_type="model",
    delete_patterns=["*"],
    commit_message=f"Sync pre-baked academic scripture translations (v{target_version})",
)
print(
    f"✅ [translations-sync] 预译学术佛经包 (v{target_version}, {len(manifest['languages'])} languages) "
    f"已同步至 https://huggingface.co/{model_id}/tree/main/translations"
)
EOF
  ACTIVE_CHILD_PID=$!
  local py_rc=0
  wait "${ACTIVE_CHILD_PID}" || py_rc=$?
  ACTIVE_CHILD_PID=""
  rm -rf "${trans_tmp_dir}"
  if [ "${py_rc}" -ne 0 ]; then
    return "${py_rc}"
  fi
}

if [ "${SYNC_TRANSLATIONS_ONLY}" = "1" ]; then
  SYNC_MODEL_ID="${HF_MODEL_ID:-${HF_USER:-bhrum108}/${MODEL_REPO_NAME}}"
  sync_translations_to_hf "${SYNC_MODEL_ID}" "${TRANSLATIONS_RELEASE_FILE}"
  exit 0
fi

echo "=== [1/5] 检查 Hugging Face CLI 与认证状态 ==="
if ! python3 -c "import huggingface_hub" >/dev/null 2>&1; then
  echo "正在安装 huggingface_hub CLI..."
  pip install --user --break-system-packages -q "huggingface_hub"
fi

export PATH="$HOME/.local/bin:$PATH"

HF_USER=$(python3 - <<'EOF'
import os, sys
from huggingface_hub import HfApi
token = os.environ.get("HF_TOKEN") or None
try:
    api = HfApi(token=token)
    info = api.whoami()
    print(info["name"])
except Exception:
    sys.exit(1)
EOF
) || {
  echo "❌ 未检测到有效的 Hugging Face 登录凭证。请先设置环境变量 HF_TOKEN='hf_xxx'（需具有 Write 权限）。"
  exit 1
}

SPACE_ID="${HF_USER}/${SPACE_NAME}"
TTS_API_SPACE_ID="${HF_USER}/${TTS_API_SPACE_NAME}"
MODEL_ID="${HF_USER}/${MODEL_REPO_NAME}"
HF_STATIC_URL="https://$(echo "${HF_USER}-${SPACE_NAME}" | tr '[:upper:]' '[:lower:]' | tr '_' '-').static.hf.space"
HF_TTS_API_URL="https://$(echo "${HF_USER}-${TTS_API_SPACE_NAME}" | tr '[:upper:]' '[:lower:]' | tr '_' '-').hf.space"
HF_MODEL_CDN="https://huggingface.co/${MODEL_ID}/resolve/main"

echo "✅ 已认证 Hugging Face 用户: ${HF_USER}"
echo "🎙️ 48kHz 神经模型 API Space: https://huggingface.co/spaces/${TTS_API_SPACE_ID} (${HF_TTS_API_URL})"
echo "🧠 48kHz ONNX 模型仓库: https://huggingface.co/${MODEL_ID}"
echo "🚀 目标前端 Static Space: https://huggingface.co/spaces/${SPACE_ID}"
echo "🌐 独立直连访问地址: ${HF_STATIC_URL}"

echo "=== [2/5] 部署 48kHz 古典梵文神经 VITS API 至 Hugging Face ZeroGPU Space (${TTS_API_SPACE_ID}) ==="
TTS_STAGE_DIR="$(mktemp -d)"
CLEANUP_DIRS+=("${TTS_STAGE_DIR}")

mkdir -p "${TTS_STAGE_DIR}/backend" "${TTS_STAGE_DIR}/models"
cp backend/hf_space_app.py "${TTS_STAGE_DIR}/app.py"
cp backend/*.py "${TTS_STAGE_DIR}/backend/" 2>/dev/null || true
cp -r models/ninada "${TTS_STAGE_DIR}/models/ninada"

cat > "${TTS_STAGE_DIR}/packages.txt" <<'PKG_EOF'
ffmpeg
PKG_EOF

cat > "${TTS_STAGE_DIR}/requirements.txt" <<'REQ_EOF'
fastapi>=0.110.0
uvicorn[standard]>=0.27.0
pydantic>=2.6.0
onnxruntime>=1.17.0
numpy>=1.24.0
scipy>=1.11.0
REQ_EOF

cat > "${TTS_STAGE_DIR}/README.md" <<'README_EOF'
---
title: Sarva-Dhāraṇī-Kośa 48kHz Sanskrit Neural VITS TTS API
emoji: 🕉️
colorFrom: yellow
colorTo: red
sdk: gradio
sdk_version: 5.50.0
app_file: app.py
pinned: false
---

# 48,000 Hz Classical Sanskrit Neural VITS TTS API (`sa.onnx` / `sa_female.onnx`)

Provides real-time 48,000 Hz Classical Sanskrit Neural VITS synthesis (`/api/health`, `/api/tts`, `/api/syllable/{slp1}`) for **Sarva-Dhāraṇī-Kośa (梵音宝典)** so first-time visitors receive instant neural recitation while the browser caches ONNX models in the background.
README_EOF

python3 - "${TTS_API_SPACE_ID}" "${TTS_STAGE_DIR}" <<'EOF'
import os, sys
from huggingface_hub import HfApi

tts_space_id = sys.argv[1]
stage_dir = sys.argv[2]
api = HfApi(token=os.environ.get("HF_TOKEN") or None)

space_exists = False
try:
    info = api.repo_info(repo_id=tts_space_id, repo_type="space")
    space_exists = True
    print(f"ℹ️ TTS API Space already exists: {tts_space_id} (sdk={getattr(info, 'sdk', None)})")
except Exception:
    space_exists = False

if not space_exists:
    api.create_repo(
        repo_id=tts_space_id,
        repo_type="space",
        space_sdk="gradio",
        space_hardware="zero-a10g",
        exist_ok=True,
        private=False,
    )

api.upload_folder(
    folder_path=stage_dir,
    repo_id=tts_space_id,
    repo_type="space",
    ignore_patterns=["**/__pycache__/**", "**/*.pyc"],
    commit_message="Deploy 48kHz Classical Sanskrit Neural VITS FastAPI + Gradio ZeroGPU Space",
)
print(f"✅ 48kHz 梵文神经 VITS API Space 已同步至 https://huggingface.co/spaces/{tts_space_id}")
EOF

echo "=== [3/5] 编译全量世界梵文真言陀罗尼云端分片与检索索引，并同步至 Hugging Face Hub CDN ==="
if [ ! -d "node_modules" ]; then
  npm ci
fi
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=6144}"
npx tsx scripts/build_cloud_corpus_shards.ts
if [ -f "scripts/build_merits_shards.ts" ]; then
  npx tsx scripts/build_merits_shards.ts
fi
if [ -f "scripts/build_seo_geo_assets.ts" ]; then
  npx tsx scripts/build_seo_geo_assets.ts
fi

python3 - "${MODEL_ID}" <<'EOF'
import os, sys
from pathlib import Path
from huggingface_hub import HfApi

model_id = sys.argv[1]
api = HfApi(token=os.environ.get("HF_TOKEN") or None)
try:
    api.repo_info(repo_id=model_id, repo_type="model")
except Exception:
    api.create_repo(repo_id=model_id, repo_type="model", exist_ok=True, private=False)

ninada_dir = Path("models/ninada")
if ninada_dir.is_dir() and any(ninada_dir.rglob("*.onnx")):
    api.upload_folder(
        folder_path="models/ninada",
        repo_id=model_id,
        repo_type="model",
        commit_message="Upload 48kHz Classical Sanskrit Neural VITS ONNX models (sa.onnx, sa_female.onnx, vocabs.json)",
    )
api.upload_folder(
    folder_path="public/corpus",
    path_in_repo="corpus",
    repo_id=model_id,
    repo_type="model",
    delete_patterns=[
        "shard-curated.json",
        "shard-curated.json.gz",
        "shard-*.json",
        "shard-*.json.gz",
    ],
    commit_message="Upload Untruncated World Sanskrit Mantra & Dharani Cloud Corpus Shards (Curated + GRETIL + 30 Global DBs + Category V Deep Expansions)",
)
print(f"✅ 模型与云端语料检索分片已同步至 https://huggingface.co/{model_id}")
EOF

echo "=== [3b/5] 藏经全文库：检查或同步 CBETA 全部藏经原文 (canon/) ==="
CANON_EXISTS=$(python3 - "${MODEL_ID}" <<'EOF'
import os, sys
from huggingface_hub import HfApi
api = HfApi(token=os.environ.get("HF_TOKEN") or None)
try:
    ok = api.file_exists(repo_id=sys.argv[1], filename="canon/catalog.json.gz", repo_type="model")
    print("1" if ok else "0")
except Exception:
    print("0")
EOF
)
if [ "${FORCE_REBUILD_CANON:-0}" != "1" ] && [ "${CANON_EXISTS}" = "1" ]; then
  echo "ℹ️ 藏经全文库 (canon/catalog.json.gz) 已存在于 ${MODEL_ID}，跳过全量 XML 重编译（如需强制重建请设 FORCE_REBUILD_CANON=1）"
else
  if [ -z "${CBETA_XML_DIR:-}" ]; then
    CANON_TMP_DIR="$(mktemp -d)"
    CLEANUP_DIRS+=("${CANON_TMP_DIR}")
    CBETA_XML_DIR="${CANON_TMP_DIR}/xml-p5"
  fi
  if [ ! -d "${CBETA_XML_DIR}" ]; then
    git clone -q --depth 1 https://github.com/cbeta-org/xml-p5.git "${CBETA_XML_DIR}"
  fi
  CBETA_XML_DIR="${CBETA_XML_DIR}" CANON_OUT_DIR="build/canon" npx tsx scripts/build-canon-library.ts

  python3 - "${MODEL_ID}" <<'EOF'
import os, sys
from huggingface_hub import HfApi

api = HfApi(token=os.environ.get("HF_TOKEN") or None)
api.upload_folder(
    folder_path="build/canon",
    path_in_repo="canon",
    repo_id=sys.argv[1],
    repo_type="model",
    commit_message="Upload 藏经全文库: complete CBETA canon (every collection), one gzip JSON per text + catalog",
)
print("✅ 藏经全文库已同步")
EOF
fi

echo "=== [3c/5] 预译学术佛经包：检查或同步 translations/ 至 HF Model Hub CDN ==="
sync_translations_to_hf "${MODEL_ID}" "${TRANSLATIONS_RELEASE_FILE}"

echo "=== [4/5] 构建生产环境前端包 (dist/) 并部署至 Hugging Face Static Space ==="
VITE_HF_MODEL_BASE_URL="${HF_MODEL_CDN}" VITE_HF_TTS_API_URL="${HF_TTS_API_URL}" npm run build

python3 - "${SPACE_ID}" <<'EOF'
import fnmatch, hashlib, os, sys, time
from pathlib import Path
from huggingface_hub import HfApi

space_id = sys.argv[1]
api = HfApi(token=os.environ.get("HF_TOKEN") or None)
try:
    api.repo_info(repo_id=space_id, repo_type="space")
except Exception:
    api.create_repo(
        repo_id=space_id,
        repo_type="space",
        space_sdk="static",
        exist_ok=True,
        private=False,
    )

readme_path = Path("dist/README.md")
readme_path.write_text("""---
title: 梵音宝典 · Sarva-Dhāraṇī-Kośa
emoji: 🪷
colorFrom: yellow
colorTo: red
sdk: static
app_file: index.html
pinned: true
---

# 梵音宝典 · Sarva-Dhāraṇī-Kośa (一切陀罗尼全书)
""", encoding="utf-8")

RUNTIME_DATA_ALLOWLIST = {
    "data/tier1/db1_fangshan.json",
    "data/tier1/db3_dsbc_gretil.json",
    "data/tier23/db7_cudl_hidas.json",
    "data/tier23/db8_polyglotta.json",
    "data/tier23/db10_all_nibs.json",
    "data/tier23/db11_idp_dunhuang.json",
    "data/tier23/db12_muktabodha_ochs.json",
    "data/tier4/db13_jp_mikkyo_siddham.json",
    "data/tier4/db14_utokyo_skt.json",
    "data/tier4/db15_shingon_visiblemantra.json",
    "data/tier4/db16_sanskrit_tantra_ext.json",
    "data/tier5/cat5_db14_utokyo_ext.json",
    "data/tier5/db18_ngmcp.json",
    "data/tier5/db23_hobogirin.json",
    "data/tier5/db23_sat_zuzo_p1.json",
    "data/tier5/db23_sat_zuzo_p2.json",
    "data/tier5/db23_sat_zuzo_p3.json",
    "data/tier5/db23_sat_zuzo_p4.json",
    "data/tier5/db25_koryo_tripitaka.json",
    "data/tier5/db27_otdo_dunhuang.json",
}

ignore_patterns = [
    "audio/cache/**",
    "data/baseline/**",
    "ort-static/**",
    "models-static/**",
    "corpus/shard-*.json",
    "corpus/search-index-v1.json",
    "corpus/sanskrit-lexicon-v1.json",
    "corpus/sanskrit-core-lexicon-v1.json",
    "corpus/catalog-index-v1.json",
    "corpus/merits-*.json",
]

# Ignore non-runtime dist/data/* files (preserve the exact 20 runtime-fetched /data/tier*/*.json files)
# and any uncompressed dist/corpus/*.json with a .json.gz twin (strictly preserve corpus/manifest.json)
dist_root = Path("dist")
dist_data_dir = dist_root / "data"
if dist_data_dir.is_dir():
    for data_file in sorted(dist_data_dir.rglob("*")):
        if not data_file.is_file():
            continue
        rel_data = data_file.relative_to(dist_root).as_posix()
        if rel_data not in RUNTIME_DATA_ALLOWLIST and not any(fnmatch.fnmatch(rel_data, pat) for pat in ignore_patterns):
            ignore_patterns.append(rel_data)
missing_runtime_data = sorted(rel for rel in RUNTIME_DATA_ALLOWLIST if not (dist_root / rel).is_file())
if missing_runtime_data:
    raise SystemExit(f"❌ Missing runtime-required dist/data files for HF Static Space upload: {missing_runtime_data}")

dist_corpus_dir = dist_root / "corpus"
if dist_corpus_dir.is_dir():
    for json_file in sorted(dist_corpus_dir.glob("*.json")):
        if json_file.name == "manifest.json":
            continue
        if (dist_corpus_dir / f"{json_file.name}.gz").is_file():
            rel_json = json_file.relative_to(dist_root).as_posix()
            if not any(fnmatch.fnmatch(rel_json, pat) for pat in ignore_patterns):
                ignore_patterns.append(rel_json)

# Compute SHA-256 of files retained in the new dist/ for post-upload orphaned LFS pruning
local_sha256s = set()
for p in dist_root.rglob("*"):
    if not p.is_file():
        continue
    rel = p.relative_to(dist_root).as_posix()
    if any(fnmatch.fnmatch(rel, pat) for pat in ignore_patterns):
        continue
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    local_sha256s.add(h.hexdigest())


def _prune_orphaned_lfs(stage_label: str) -> None:
    try:
        all_lfs = list(api.list_lfs_files(repo_id=space_id, repo_type="space"))
        stale_lfs = [
            item for item in all_lfs
            if item.oid not in local_sha256s and item.file_oid not in local_sha256s
        ]
        if stale_lfs:
            reclaim_mb = sum(getattr(i, "size", 0) or 0 for i in stale_lfs) / (1024 * 1024)
            print(f"🧹 [{stage_label}] 清理 Space 历史孤立 LFS 对象: {len(stale_lfs)}/{len(all_lfs)} 个（释放约 {reclaim_mb:.1f} MiB）...")
            api.permanently_delete_lfs_files(
                repo_id=space_id,
                lfs_files=stale_lfs,
                rewrite_history=True,
                repo_type="space",
            )
            time.sleep(2)
        else:
            print(f"ℹ️ [{stage_label}] Space LFS 对象已整洁（共 {len(all_lfs)} 个，无孤立旧文件）")
    except Exception as lfs_err:
        print(f"⚠️ [{stage_label}] 清理 Space LFS 对象时出现提示: {lfs_err}")


def _upload_dist() -> None:
    api.upload_folder(
        folder_path="dist",
        repo_id=space_id,
        repo_type="space",
        ignore_patterns=ignore_patterns,
        delete_patterns=[
            "assets/*",
            "data/**",
            "corpus/shard-12db.json",
            "corpus/shard-*.json",
            "corpus/shard-*.json.gz",
            "corpus/search-index-v1.json",
            "corpus/sanskrit-lexicon-v1.json",
            "corpus/sanskrit-core-lexicon-v1.json",
            "corpus/catalog-index-v1.json",
            "corpus/shard-curated.json.gz",
        ],
        commit_message="Deploy Sarva-Dharani-Kosa production static web bundle with Cloud HF Neural TTS API + Background ONNX Caching",
    )


# Upload the new dist/ FIRST so the live Static Space never experiences a 404 window where
# HEAD references LFS objects that were already deleted. If HF reports a 1 GiB quota error,
# prune historical orphaned LFS objects and retry once.
try:
    _upload_dist()
except Exception as upload_err:
    err_str = str(upload_err).lower()
    if "403" in err_str or "quota" in err_str or "storage" in err_str or "limit" in err_str:
        print(f"⚠️ 首次上传触发配额限制 ({upload_err})，回收孤立 LFS 对象后重试...")
        _prune_orphaned_lfs("quota-recovery")
        _upload_dist()
    else:
        raise

try:
    api.super_squash_history(
        repo_id=space_id,
        repo_type="space",
        commit_message="Deploy Sarva-Dharani-Kosa Staging static web bundle (squashed)",
    )
except Exception as squash_err:
    print(f"ℹ️ 部署后压缩 Space 历史跳过: {squash_err}")

# Now that HEAD points exclusively to the newly uploaded dist/, safely reclaim old LFS objects
_prune_orphaned_lfs("post-upload")
print(f"✅ 成功部署至 https://huggingface.co/spaces/{space_id}")
EOF

if [ "${SKIP_CLOUDFLARE:-0}" = "1" ] || [ "${HF_ONLY}" = "1" ]; then
  echo "🎉 Hugging Face 测试版 (Staging) 部署完成！（已按配置跳过 Cloudflare 正式版推送）"
  echo "  • Hugging Face 测试版站点: ${HF_STATIC_URL}"
  echo "  • Hugging Face 48kHz 梵文神经 API: ${HF_TTS_API_URL}"
  echo "  • Hugging Face Space 主页: https://huggingface.co/spaces/${SPACE_ID}"
  exit 0
fi

echo "=== [5/5] 使用 Cloudflare Wrangler CLI 部署至 Cloudflare Pages ==="
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  echo "⚠️ 未检测到 CLOUDFLARE_API_TOKEN，跳过 Cloudflare Pages 推送（Hugging Face 测试版已上线：${HF_STATIC_URL}，神经语音 API：${HF_TTS_API_URL}）。"
  exit 0
fi

# Prune ONLY unreferenced build/test-only files in dist/data/ (-53.81 MiB) while strictly preserving the 20 runtime-fetched /data/tier*/*.json files; never delete active JS chunks!
python3 - <<'EOF'
from pathlib import Path

keep = {
    "data/tier1/db1_fangshan.json",
    "data/tier1/db3_dsbc_gretil.json",
    "data/tier23/db7_cudl_hidas.json",
    "data/tier23/db8_polyglotta.json",
    "data/tier23/db10_all_nibs.json",
    "data/tier23/db11_idp_dunhuang.json",
    "data/tier23/db12_muktabodha_ochs.json",
    "data/tier4/db13_jp_mikkyo_siddham.json",
    "data/tier4/db14_utokyo_skt.json",
    "data/tier4/db15_shingon_visiblemantra.json",
    "data/tier4/db16_sanskrit_tantra_ext.json",
    "data/tier5/cat5_db14_utokyo_ext.json",
    "data/tier5/db18_ngmcp.json",
    "data/tier5/db23_hobogirin.json",
    "data/tier5/db23_sat_zuzo_p1.json",
    "data/tier5/db23_sat_zuzo_p2.json",
    "data/tier5/db23_sat_zuzo_p3.json",
    "data/tier5/db23_sat_zuzo_p4.json",
    "data/tier5/db25_koryo_tripitaka.json",
    "data/tier5/db27_otdo_dunhuang.json",
}
dist = Path("dist")
data_dir = dist / "data"
removed = 0
if data_dir.is_dir():
    for p in sorted(data_dir.rglob("*")):
        if p.is_file():
            rel = p.relative_to(dist).as_posix()
            if rel not in keep:
                p.unlink()
                removed += 1
    for d in sorted(data_dir.rglob("*"), reverse=True):
        if d.is_dir() and not any(d.iterdir()):
            d.rmdir()
missing = sorted(rel for rel in keep if not (dist / rel).is_file())
if missing:
    raise SystemExit(f"❌ Missing runtime-required dist/data files: {missing}")
print(f"✅ dist/data/ pruned {removed} non-runtime files; preserved all {len(keep)} runtime files.")
EOF
for f in dist/corpus/*.json; do
  if [ -f "${f}" ] && [ -f "${f}.gz" ] && [ "$(basename "${f}")" != "manifest.json" ]; then
    rm -f "${f}"
  fi
done
if [ -f "scripts/prerender_static_seo.mjs" ]; then
  node scripts/prerender_static_seo.mjs
fi
if [ -f "dist/corpus/merits-index-v2.json.gz" ] && [ -f "dist/corpus/merits-buckets/manifest.json.gz" ]; then
  rm -f "dist/corpus/merits-index-v2.json.gz"
  echo "✅ 已移除 Cloudflare Pages 冗余单体 dist/corpus/merits-index-v2.json.gz (-22.8 MiB; 64-way buckets active)."
fi
if [ -f "scripts/check-china-readiness.mjs" ]; then
  node scripts/check-china-readiness.mjs
fi
if find dist/assets -type f -size +24M | grep -q .; then
  echo "❌ dist/assets/ 中存在超过 24 MiB 的 JS/CSS 资源，超过 Cloudflare Pages 单文件上限！"
  find dist/assets -type f -size +24M -ls
  exit 1
fi
if find dist -type f -size +24M | grep -q .; then
  echo "❌ dist/ 中存在超过 24 MiB 的文件，超过 Cloudflare Pages 25 MiB 单文件上限！"
  find dist -type f -size +24M -ls
  exit 1
fi
CF_BRANCH="${CF_PAGES_BRANCH:-production}"
npx --yes wrangler pages project create "${CF_PROJECT_NAME}" --production-branch="${CF_BRANCH}" 2>/dev/null || true
npx --yes wrangler pages deploy dist --project-name="${CF_PROJECT_NAME}" --branch="${CF_BRANCH}" --commit-dirty=true

echo "🎉 部署全部完成！"
echo "  • Hugging Face 48kHz 梵文神经 API: ${HF_TTS_API_URL}"
echo "  • Hugging Face 测试版在线站点: ${HF_STATIC_URL}"
echo "  • Hugging Face Space 主页: https://huggingface.co/spaces/${SPACE_ID}"
echo "  • Cloudflare Pages 正式版全球边缘站点: https://${CF_PROJECT_NAME}.pages.dev"
