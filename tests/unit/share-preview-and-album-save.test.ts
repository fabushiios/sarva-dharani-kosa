import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  detectMobileEnvironment,
  getAlbumSaveOptionSubtitleZh,
  saveImagesToMobileAlbum,
  shouldOfferMobileAlbumOptions,
  type NavigatorShareLike,
} from '../../src/core/share/mobileAlbumSave';
import { DharaniShareModal } from '../../src/components/share/DharaniShareModal';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import type { ScriptVisibilityConfig } from '../../src/types/kosaTypes';

const ROOT_DIR = path.resolve(__dirname, '../..');

function makePngBlob(label = 'poster'): Blob {
  return new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...Buffer.from(label)])], {
    type: 'image/png',
  });
}

describe('Share Poster Fullscreen Preview & Mobile Direct Save-to-Album', () => {
  describe('1. Mobile Environment Detection & Viewport Gating', () => {
    it('detects iPhone Safari, iPadOS desktop-class UA, Android Chrome, WeChat in-app browser, and desktop accurately', () => {
      const iphoneEnv = detectMobileEnvironment({
        navigatorLike: {
          userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
          platform: 'iPhone',
          maxTouchPoints: 5,
          canShare: () => true,
          share: async () => {},
        },
        innerWidth: 390,
        coarsePointer: true,
      });
      expect(iphoneEnv.isMobile).toBe(true);
      expect(iphoneEnv.isIOS).toBe(true);
      expect(iphoneEnv.isAndroid).toBe(false);
      expect(iphoneEnv.isInAppBrowser).toBe(false);
      expect(iphoneEnv.canNativeFileShare).toBe(true);

      // iPadOS reports MacIntel platform + maxTouchPoints > 1
      const ipadEnv = detectMobileEnvironment({
        navigatorLike: {
          userAgent:
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
          platform: 'MacIntel',
          maxTouchPoints: 5,
        },
        innerWidth: 1024,
        coarsePointer: true,
      });
      expect(ipadEnv.isIOS).toBe(true);
      expect(ipadEnv.isMobile).toBe(true);
      expect(shouldOfferMobileAlbumOptions(ipadEnv, 1024)).toBe(true);

      const androidEnv = detectMobileEnvironment({
        navigatorLike: {
          userAgent:
            'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
          platform: 'Linux armv8l',
          maxTouchPoints: 5,
        },
        innerWidth: 412,
        coarsePointer: true,
      });
      expect(androidEnv.isMobile).toBe(true);
      expect(androidEnv.isAndroid).toBe(true);
      expect(androidEnv.isIOS).toBe(false);
      expect(androidEnv.isInAppBrowser).toBe(false);

      const wechatEnv = detectMobileEnvironment({
        navigatorLike: {
          userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.52(0x18003425)',
          platform: 'iPhone',
          maxTouchPoints: 5,
        },
        innerWidth: 390,
        coarsePointer: true,
      });
      expect(wechatEnv.isMobile).toBe(true);
      expect(wechatEnv.isIOS).toBe(true);
      expect(wechatEnv.isInAppBrowser).toBe(true);

      const desktopEnv = detectMobileEnvironment({
        navigatorLike: {
          userAgent:
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          platform: 'MacIntel',
          maxTouchPoints: 0,
        },
        innerWidth: 1440,
        coarsePointer: false,
      });
      expect(desktopEnv.isMobile).toBe(false);
      expect(desktopEnv.isIOS).toBe(false);
      expect(desktopEnv.isAndroid).toBe(false);
      expect(shouldOfferMobileAlbumOptions(desktopEnv, 1440)).toBe(false);
      // Narrow mobile-emulation viewport still exposes mobile album options
      expect(shouldOfferMobileAlbumOptions(desktopEnv, 390)).toBe(true);
    });

    it('is strictly SSR-safe when navigatorLike is null', () => {
      const ssrEnv = detectMobileEnvironment({
        navigatorLike: null,
        innerWidth: 0,
        coarsePointer: false,
      });
      expect(ssrEnv.isMobile).toBe(false);
      expect(ssrEnv.canNativeFileShare).toBe(false);
      expect(shouldOfferMobileAlbumOptions(ssrEnv, 0)).toBe(false);
    });
  });

  describe('2. Direct Save-to-Album Platform Strategies', () => {
    it('on iOS passes ONLY `{ files }` to navigator.share (no title/text/url) so iOS shows "Save Image / 存储图像"', async () => {
      const shareMock = vi.fn().mockResolvedValue(undefined);
      const canShareMock = vi.fn().mockReturnValue(true);
      const downloadMock = vi.fn();

      const nav: NavigatorShareLike = {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
        canShare: canShareMock,
        share: shareMock,
      };
      const env = detectMobileEnvironment({ navigatorLike: nav, innerWidth: 390 });

      const result = await saveImagesToMobileAlbum(
        [{ blob: makePngBlob('p1'), fileName: '心经咒_9x16.png' }],
        env,
        { navigatorLike: nav, triggerDownload: downloadMock }
      );

      expect(result.outcome).toBe('ios-share-sheet');
      expect(result.savedCount).toBe(1);
      expect(result.messageZh).toContain('存储图像');
      expect(downloadMock).not.toHaveBeenCalled();
      expect(shareMock).toHaveBeenCalledTimes(1);

      const payload = shareMock.mock.calls[0][0] as ShareData;
      expect(Object.keys(payload)).toEqual(['files']);
      expect(payload.title).toBeUndefined();
      expect(payload.text).toBeUndefined();
      expect(payload.url).toBeUndefined();
      expect(payload.files).toHaveLength(1);
      expect(payload.files![0].name).toBe('心经咒_9x16.png');
      expect(payload.files![0].type).toBe('image/png');
    });

    it('on iOS multi-image save shares all PNG files in one pure `{ files }` call', async () => {
      const shareMock = vi.fn().mockResolvedValue(undefined);
      const nav: NavigatorShareLike = {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
        canShare: () => true,
        share: shareMock,
      };
      const env = detectMobileEnvironment({ navigatorLike: nav, innerWidth: 390 });

      const result = await saveImagesToMobileAlbum(
        [
          { blob: makePngBlob('p1'), fileName: '大悲咒_01.png' },
          { blob: makePngBlob('p2'), fileName: '大悲咒_02.png' },
          { blob: makePngBlob('p3'), fileName: '大悲咒_03.png' },
        ],
        env,
        { navigatorLike: nav }
      );

      expect(result.outcome).toBe('ios-share-sheet');
      expect(result.savedCount).toBe(3);
      expect(result.messageZh).toContain('存储 3 张图像');
      const payload = shareMock.mock.calls[0][0] as ShareData;
      expect(Object.keys(payload)).toEqual(['files']);
      expect(payload.files).toHaveLength(3);
    });

    it('on iOS treats AbortError as clean user cancellation without opening fallback', async () => {
      const abortErr = Object.assign(new Error('Share canceled'), { name: 'AbortError' });
      const nav: NavigatorShareLike = {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
        canShare: () => true,
        share: vi.fn().mockRejectedValue(abortErr),
      };
      const env = detectMobileEnvironment({ navigatorLike: nav, innerWidth: 390 });

      const result = await saveImagesToMobileAlbum(
        [{ blob: makePngBlob('p1'), fileName: '心经咒.png' }],
        env,
        { navigatorLike: nav }
      );

      expect(result.outcome).toBe('cancelled');
      expect(result.savedCount).toBe(0);
    });

    it('on iOS without file-share or in WeChat in-app browser falls back to fullscreen long-press guide', async () => {
      const wechatNav: NavigatorShareLike = {
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 MicroMessenger/8.0.50',
        platform: 'iPhone',
        maxTouchPoints: 5,
      };
      const wechatEnv = detectMobileEnvironment({ navigatorLike: wechatNav, innerWidth: 390 });
      const downloadMock = vi.fn();

      const resWechat = await saveImagesToMobileAlbum(
        [{ blob: makePngBlob('p1'), fileName: '心经咒.png' }],
        wechatEnv,
        { navigatorLike: wechatNav, triggerDownload: downloadMock }
      );
      expect(resWechat.outcome).toBe('long-press-fallback');
      expect(resWechat.messageZh).toContain('长按');
      expect(downloadMock).not.toHaveBeenCalled();

      const oldIosNav: NavigatorShareLike = {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 14_0 like Mac OS X) Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
      };
      const oldIosEnv = detectMobileEnvironment({ navigatorLike: oldIosNav, innerWidth: 375 });
      const resOldIos = await saveImagesToMobileAlbum(
        [{ blob: makePngBlob('p1'), fileName: '心经咒.png' }],
        oldIosEnv,
        { navigatorLike: oldIosNav, triggerDownload: downloadMock }
      );
      expect(resOldIos.outcome).toBe('long-press-fallback');
      expect(resOldIos.messageZh).toContain('存储到“照片”');
      expect(downloadMock).not.toHaveBeenCalled();
    });

    it('on Android standard browsers saves image/png files directly so MediaStore indexes them into Gallery/相册', async () => {
      const androidNav: NavigatorShareLike = {
        userAgent:
          'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
      };
      const env = detectMobileEnvironment({ navigatorLike: androidNav, innerWidth: 412 });
      const downloaded: string[] = [];

      const res = await saveImagesToMobileAlbum(
        [
          { blob: makePngBlob('a1'), fileName: '大悲咒_01.png' },
          { blob: makePngBlob('a2'), fileName: '大悲咒_02.png' },
        ],
        env,
        {
          navigatorLike: androidNav,
          triggerDownload: (_blob, name) => downloaded.push(name),
          delay: async () => {},
        }
      );

      expect(res.outcome).toBe('android-gallery-save');
      expect(res.savedCount).toBe(2);
      expect(res.messageZh).toContain('手机相册');
      expect(downloaded).toEqual(['大悲咒_01.png', '大悲咒_02.png']);
    });

    it('formats platform-tailored Chinese descriptions for the mobile download sheet', () => {
      const iosShareEnv = detectMobileEnvironment({
        navigatorLike: {
          userAgent: 'iPhone',
          platform: 'iPhone',
          maxTouchPoints: 5,
          canShare: () => true,
          share: async () => {},
        },
        innerWidth: 390,
      });
      expect(getAlbumSaveOptionSubtitleZh(iosShareEnv, 1)).toContain('存储图像');
      expect(getAlbumSaveOptionSubtitleZh(iosShareEnv, 4)).toContain('存储 4 张图像');

      const androidEnv = detectMobileEnvironment({
        navigatorLike: { userAgent: 'Linux; Android 14; Pixel 8', maxTouchPoints: 5 },
        innerWidth: 412,
      });
      expect(getAlbumSaveOptionSubtitleZh(androidEnv, 1)).toContain('手机相册');

      const wechatEnv = detectMobileEnvironment({
        navigatorLike: { userAgent: 'Android MicroMessenger/8.0', maxTouchPoints: 5 },
        innerWidth: 390,
      });
      expect(getAlbumSaveOptionSubtitleZh(wechatEnv, 1)).toContain('长按');
    });
  });

  describe('3. DharaniShareModal, CSS & Standalone Phonetic Engine Invariants', () => {
    it('renders DharaniShareModal SSR cleanly and preserves fullscreen + mobile album hooks', () => {
      const scriptConfig: ScriptVisibilityConfig = {
        showSiddham: true,
        showDevanagari: false,
        showIast: true,
        showClassicalZh: true,
        showModernPhoneticZh: true,
        showPhoneticIastBracket: false,
        showMeaningZh: true,
        showMeaningEn: false,
        showIpa: false,
        showRainbowLineGuide: true,
      };
      const html = renderToStaticMarkup(
        React.createElement(DharaniShareModal, {
          entry: FIRST_SCREEN_CORPUS[0],
          scriptConfig,
          playbackState: {
            isPlaying: false,
            currentVerseIndex: null,
            currentSyllableIndex: null,
            currentSyllableInfo: null,
            currentSyllableClassicalZh: '',
            currentSyllableModernZh: '',
            syllableProgress: 0,
            verseProgress: 0,
            rate: 1,
            loopVerse: false,
            autoScroll: true,
            mode: 'neural-vits-48k',
            voice: 'male',
            omDroneActive: false,
            backendOnline: true,
          },
          theme: 'light',
          onClose: () => {},
        })
      );
      expect(html).toContain('点击图片可全屏放大预览');
      expect(html).toContain('id="share-poster-download-btn"');

      const modalSrc = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/share/DharaniShareModal.tsx'),
        'utf8'
      );
      expect(modalSrc).toContain('id="share-poster-preview-img"');
      expect(modalSrc).toContain('id="share-poster-fullscreen-btn"');
      expect(modalSrc).toContain('id="share-poster-fullscreen-lightbox"');
      expect(modalSrc).toContain('id="share-fullscreen-zoom-btn"');
      expect(modalSrc).toContain('id="share-fullscreen-close-btn"');
      expect(modalSrc).toContain('id="share-poster-save-album-btn"');
      expect(modalSrc).toContain('id="share-mobile-download-sheet"');
      expect(modalSrc).toContain('id="share-download-opt-album"');
      expect(modalSrc).toContain('id="share-download-opt-png"');
      expect(modalSrc).toContain('didSwipeRef');
      // Escape closes topmost overlay before closing parent modal
      expect(modalSrc).toContain('if (showMobileDownloadSheet)');
      expect(modalSrc).toContain('if (isFullscreenOpen)');
    });

    it('keeps shareModal.css free of undefined custom properties and provides fullscreen + sheet layering', () => {
      const css = fs.readFileSync(path.join(ROOT_DIR, 'src/styles/shareModal.css'), 'utf8');
      expect(css).not.toContain('var(--bg-card');
      expect(css).not.toContain('var(--border-color');
      expect(css).not.toContain('var(--bg-hover');
      expect(css).not.toContain('var(--font-sans');
      expect(css).toContain('.share-poster-img-clickable');
      expect(css).toContain('.share-poster-expand-badge');
      expect(css).toContain('.share-fullscreen-backdrop');
      expect(css).toContain('.share-fullscreen-img.is-zoomed');
      expect(css).toContain('.share-download-sheet-backdrop');
      expect(css).toContain('.share-download-option-btn.recommended');
    });

    it('keeps root & public sanskrit_phonetic_engine.html byte-identical with fullscreen preview & album save', () => {
      const rootHtml = fs.readFileSync(
        path.join(ROOT_DIR, 'sanskrit_phonetic_engine.html'),
        'utf8'
      );
      const pubHtml = fs.readFileSync(
        path.join(ROOT_DIR, 'public/sanskrit_phonetic_engine.html'),
        'utf8'
      );
      expect(rootHtml).toBe(pubHtml);
      expect(pubHtml).toContain('id="sharePosterFullscreenModal"');
      expect(pubHtml).toContain('id="shareMobileDownloadSheet"');
      expect(pubHtml).toContain('id="shareSaveToAlbumBtn"');
      expect(pubHtml).toContain('openSharePosterFullscreen');
      expect(pubHtml).toContain('saveSharePosterToAlbum');
      expect(pubHtml).toContain('navigator.share({ files: [file] })');
    });
  });
});
