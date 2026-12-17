/**
 * src/core/share/mobileAlbumSave.ts
 *
 * Cross-platform mobile photo-album save helper for Dhāraṇī share posters.
 *
 * Platform behavior:
 * - iOS (Safari / Chrome / Edge / PWA): Web `<a download>` saves to the Files app
 *   rather than Photos. Passing ONLY `{ files }` (without `title`, `text`, or `url`)
 *   to `navigator.share()` ensures iOS presents the native "Save Image" / "存储图像"
 *   (or "Save N Images" / "存储 N 张图像") action that writes directly into the iOS
 *   Photos library. When Web Share with files is unavailable or blocked, we fall back
 *   to the fullscreen long-press save guide ("长按图片 -> 存储到“照片”").
 * - Android (Chrome / Edge / Samsung Internet / HarmonyOS): Direct `image/png` Blob
 *   download saves into `/Download/` and triggers MediaStore indexing so images appear
 *   immediately in the system Gallery / 相册.
 * - In-app browsers (WeChat, QQ, Weibo, Douyin, Alipay, etc.): Both `navigator.share`
 *   and `<a download>` are frequently blocked or ignored, so we immediately guide the
 *   user to fullscreen long-press saving ("长按高清原图 -> 保存图片").
 */

export interface MobileEnvironmentInfo {
  isMobile: boolean;
  isIOS: boolean;
  isAndroid: boolean;
  isInAppBrowser: boolean;
  isTouchCapable: boolean;
  canNativeFileShare: boolean;
}

export interface NavigatorShareLike {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  share?: (data?: ShareData) => Promise<void>;
  canShare?: (data?: ShareData) => boolean;
}

export interface DetectMobileEnvInput {
  navigatorLike?: NavigatorShareLike | null;
  innerWidth?: number;
  coarsePointer?: boolean;
}

export interface PosterImageItem {
  blob: Blob;
  fileName: string;
}

export type AlbumSaveOutcome =
  | 'ios-share-sheet'
  | 'android-gallery-save'
  | 'long-press-fallback'
  | 'cancelled';

export interface AlbumSaveResult {
  outcome: AlbumSaveOutcome;
  savedCount: number;
  messageZh: string;
}

export interface SaveImagesToAlbumDeps {
  navigatorLike?: NavigatorShareLike | null;
  triggerDownload?: (blob: Blob, fileName: string) => void;
  delay?: (ms: number) => Promise<void>;
  isCancelled?: () => boolean;
  onProgress?: (done: number, total: number) => void;
}

export const MOBILE_VIEWPORT_BREAKPOINT_PX = 900;
export const MAX_IOS_ALBUM_SHARE_BATCH = 9;

const IOS_UA_RE = /iPhone|iPad|iPod/i;
const ANDROID_UA_RE = /Android|HarmonyOS|OpenHarmony/i;
const GENERIC_MOBILE_UA_RE = /Mobile|Tablet|PlayBook|Silk|Opera Mini|IEMobile|Windows Phone/i;
const IN_APP_BROWSER_UA_RE =
  /MicroMessenger|QQ\/|MQQBrowser|Weibo|AlipayClient|DingTalk|aweme|BytedanceWebview|XiaoHongShu|FBAN|FBAV|Instagram|Line\//i;

export function isShareAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  return name === 'AbortError';
}

export function canShareFilesWithNavigator(
  files: File[],
  navigatorLike?: NavigatorShareLike | null
): boolean {
  const nav =
    navigatorLike !== undefined
      ? navigatorLike
      : typeof navigator !== 'undefined'
        ? (navigator as NavigatorShareLike)
        : null;
  if (!nav || typeof nav.share !== 'function' || typeof nav.canShare !== 'function') {
    return false;
  }
  if (files.length === 0) return false;
  try {
    return Boolean(nav.canShare({ files }));
  } catch {
    return false;
  }
}

export function detectMobileEnvironment(input: DetectMobileEnvInput = {}): MobileEnvironmentInfo {
  const nav =
    input.navigatorLike !== undefined
      ? input.navigatorLike
      : typeof navigator !== 'undefined'
        ? (navigator as NavigatorShareLike)
        : null;

  const ua = nav?.userAgent ?? '';
  const platform = nav?.platform ?? '';
  const maxTouchPoints = typeof nav?.maxTouchPoints === 'number' ? nav.maxTouchPoints : 0;

  const innerWidth =
    typeof input.innerWidth === 'number'
      ? input.innerWidth
      : typeof window !== 'undefined' && typeof window.innerWidth === 'number'
        ? window.innerWidth
        : 0;

  const coarsePointer =
    typeof input.coarsePointer === 'boolean'
      ? input.coarsePointer
      : typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? Boolean(window.matchMedia('(pointer: coarse)').matches)
        : false;

  const isIOS = IOS_UA_RE.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1);
  const isAndroid = ANDROID_UA_RE.test(ua);
  const isInAppBrowser = IN_APP_BROWSER_UA_RE.test(ua);
  const isTouchCapable = maxTouchPoints > 0 || coarsePointer;
  const isMobile =
    isIOS ||
    isAndroid ||
    GENERIC_MOBILE_UA_RE.test(ua) ||
    (innerWidth > 0 && innerWidth <= MOBILE_VIEWPORT_BREAKPOINT_PX && isTouchCapable);

  let canNativeFileShare = false;
  if (nav && typeof nav.share === 'function' && typeof nav.canShare === 'function') {
    try {
      if (typeof File !== 'undefined') {
        const probe = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'probe.png', {
          type: 'image/png',
        });
        canNativeFileShare = Boolean(nav.canShare({ files: [probe] }));
      }
    } catch {
      canNativeFileShare = false;
    }
  }

  return {
    isMobile,
    isIOS,
    isAndroid,
    isInAppBrowser,
    isTouchCapable,
    canNativeFileShare,
  };
}

/**
 * Show mobile album-save options on actual mobile/tablet devices AND on mobile-sized viewports
 * (<= 900px, e.g. narrow screens or mobile device emulation).
 */
export function shouldOfferMobileAlbumOptions(
  env: MobileEnvironmentInfo,
  viewportWidth?: number
): boolean {
  if (env.isMobile) return true;
  if (
    typeof viewportWidth === 'number' &&
    viewportWidth > 0 &&
    viewportWidth <= MOBILE_VIEWPORT_BREAKPOINT_PX
  ) {
    return true;
  }
  return false;
}

export function getAlbumSaveOptionSubtitleZh(
  env: MobileEnvironmentInfo,
  imageCount = 1
): string {
  if (env.isInAppBrowser) {
    return '当前为应用内置浏览器：将全屏展开高清原图，长按图片即可直接保存至相册';
  }
  if (env.isIOS) {
    if (env.canNativeFileShare) {
      return imageCount > 1
        ? `调起 iOS 原生相册保存，在弹窗轻点「存储 ${imageCount} 张图像」直达照片库`
        : '调起 iOS 原生相册保存，在弹窗轻点「存储图像」即可直接存入照片库';
    }
    return '全屏展开高清原图，长按海报并选择「存储到“照片”」即可存入相册';
  }
  if (env.isAndroid) {
    return imageCount > 1
      ? `逐张保存 ${imageCount} 张高清 PNG 原图并自动同步至系统相册`
      : '直接下载高清 PNG 原图并自动同步至手机相册（无需手动解压）';
  }
  if (env.canNativeFileShare) {
    return '优先调用系统相册保存，或保存高清 PNG 原图至设备图片库';
  }
  return '直接保存高清 PNG 原图至设备相册 / 图片库';
}

function defaultTriggerBlobDownload(blob: Blob, fileName: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  if (typeof window !== 'undefined') {
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}

function defaultDelay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function buildPngFiles(items: PosterImageItem[]): File[] {
  return items.map(
    (item) => new File([item.blob], item.fileName, { type: item.blob.type || 'image/png' })
  );
}

/**
 * Saves one or more rendered PNG poster images directly to the mobile device's Photo Album
 * using the optimal strategy for the detected OS and browser.
 */
export async function saveImagesToMobileAlbum(
  items: PosterImageItem[],
  env: MobileEnvironmentInfo,
  deps: SaveImagesToAlbumDeps = {}
): Promise<AlbumSaveResult> {
  if (items.length === 0) {
    return { outcome: 'cancelled', savedCount: 0, messageZh: '' };
  }

  const nav =
    deps.navigatorLike !== undefined
      ? deps.navigatorLike
      : typeof navigator !== 'undefined'
        ? (navigator as NavigatorShareLike)
        : null;
  const triggerDownload = deps.triggerDownload ?? defaultTriggerBlobDownload;
  const delay = deps.delay ?? defaultDelay;
  const isCancelled = deps.isCancelled ?? (() => false);
  const onProgress = deps.onProgress;

  // 1. In-app browsers (WeChat / QQ / Weibo / Douyin / etc.) usually intercept or ignore
  //    programmatic file downloads; fullscreen long-press save is the most reliable path.
  if (env.isInAppBrowser) {
    return {
      outcome: 'long-press-fallback',
      savedCount: 0,
      messageZh: '已全屏展开高清海报：请长按图片，选择「保存图片」或「存储到“照片”」直接存入相册',
    };
  }

  // 2. iOS (Safari / Chrome / Edge / PWA):
  //    Pass ONLY `{ files }` to `navigator.share()` — omitting `title`, `text`, and `url`
  //    is essential on iOS so UIActivityViewController displays "Save Image" / "存储图像"
  //    (and "Save N Images" / "存储 N 张图像") directly to the Photos library.
  if (env.isIOS) {
    if (typeof File !== 'undefined') {
      const files = buildPngFiles(items);
      if (canShareFilesWithNavigator(files, nav) && nav?.share) {
        try {
          await nav.share({ files });
          return {
            outcome: 'ios-share-sheet',
            savedCount: files.length,
            messageZh:
              files.length > 1
                ? `已调起系统保存（共 ${files.length} 张），轻点「存储 ${files.length} 张图像」即可直接存入相册`
                : '已调起系统保存，轻点「存储图像」即可直接存入手机相册',
          };
        } catch (err: unknown) {
          if (isShareAbortError(err)) {
            return { outcome: 'cancelled', savedCount: 0, messageZh: '' };
          }
          // Non-abort error (e.g. NotAllowedError or unsupported share context) -> long-press fallback
        }
      }
    }
    return {
      outcome: 'long-press-fallback',
      savedCount: 0,
      messageZh: '已全屏展开高清海报：请长按图片并选择「存储到“照片”」直接存入手机相册',
    };
  }

  // 3. Android (standard mobile browsers):
  //    Direct PNG download writes to `/Download/` and triggers MediaStore indexing into Gallery/相册.
  if (env.isAndroid) {
    let saved = 0;
    for (let i = 0; i < items.length; i++) {
      if (isCancelled()) {
        return { outcome: 'cancelled', savedCount: saved, messageZh: '' };
      }
      triggerDownload(items[i].blob, items[i].fileName);
      saved++;
      onProgress?.(saved, items.length);
      if (i + 1 < items.length) {
        await delay(320);
      }
    }
    return {
      outcome: 'android-gallery-save',
      savedCount: saved,
      messageZh:
        saved > 1
          ? `已保存 ${saved} 张高清海报至手机相册（系统下载目录将自动同步至相册）`
          : '已将高清海报直接保存至手机相册（如未立即刷新请在「相册 · 下载」查看）',
    };
  }

  // 4. Generic mobile / narrow-viewport fallback:
  //    Prefer pure-files native share when supported; otherwise direct PNG save.
  if (typeof File !== 'undefined') {
    const files = buildPngFiles(items);
    if (canShareFilesWithNavigator(files, nav) && nav?.share) {
      try {
        await nav.share({ files });
        return {
          outcome: 'ios-share-sheet',
          savedCount: files.length,
          messageZh:
            files.length > 1
              ? `已调起系统相册保存（共 ${files.length} 张）`
              : '已调起系统相册保存，请选择「存储图像 / 保存到相册」',
        };
      } catch (err: unknown) {
        if (isShareAbortError(err)) {
          return { outcome: 'cancelled', savedCount: 0, messageZh: '' };
        }
      }
    }
  }

  let saved = 0;
  for (let i = 0; i < items.length; i++) {
    if (isCancelled()) {
      return { outcome: 'cancelled', savedCount: saved, messageZh: '' };
    }
    triggerDownload(items[i].blob, items[i].fileName);
    saved++;
    onProgress?.(saved, items.length);
    if (i + 1 < items.length) {
      await delay(320);
    }
  }
  return {
    outcome: 'android-gallery-save',
    savedCount: saved,
    messageZh:
      saved > 1
        ? `已保存 ${saved} 张高清海报原图至设备相册 / 图片目录`
        : '已保存高清海报原图至设备相册 / 图片目录',
  };
}
