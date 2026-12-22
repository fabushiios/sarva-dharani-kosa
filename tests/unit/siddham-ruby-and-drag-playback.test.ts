import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { classifySiddhamUpperTier } from '../../src/core/sanskrit/translitPlaybackAlign';
import {
  isTheaterPlaybackActive,
  shouldAutoplayAfterEntryTransition,
  shouldAutoplayAfterLineSeek,
} from '../../src/core/theater/theaterPlaybackPolicy';

const ROOT = path.resolve(__dirname, '../..');

describe('Siddhaṃ + IAST Ruby Snug 3-Tier Anti-Overlap Calibration', () => {
  it('classifies normal, tall upper vowel/nasal, and stacked vowel+nasal Siddhaṃ lines accurately', () => {
    expect(classifySiddhamUpperTier('𑖝𑖿𑖨𑖯𑖜𑖎𑖨𑖯𑖧')).toBe('normal'); // trāṇakarāya
    expect(classifySiddhamUpperTier('𑖡𑖦𑖭𑖿𑖎𑖴𑖝𑖿𑖪𑖯')).toBe('normal'); // namaskṛtvā
    expect(classifySiddhamUpperTier('𑖂𑖦𑖦𑖿 𑖁𑖨𑖿𑖧')).toBe('normal'); // imam ārya
    expect(classifySiddhamUpperTier('𑖝𑖭𑖿𑖦𑖹')).toBe('tall'); // tasmai (ai 𑖹)
    expect(classifySiddhamUpperTier('𑖭𑖨𑖿𑖪𑖥𑖪𑖸𑖬𑖲')).toBe('tall'); // sarvabhaveṣu (e 𑖸)
    expect(classifySiddhamUpperTier('𑖮𑖳𑖽')).toBe('tall'); // hūṃ (anusvāra 𑖽)
    expect(classifySiddhamUpperTier('𑖭𑖿𑖦𑖹𑖽')).toBe('stacked'); // smaiṃ (ai + anusvāra)
    expect(classifySiddhamUpperTier('𑖪𑖱𑖽')).toBe('stacked'); // vīṃ (ī + anusvāra)
    expect(classifySiddhamUpperTier('𑖌𑖽')).toBe('stacked'); // oṃ (o + anusvāra)
  });

  it('keeps IAST ruby snugly above Siddhaṃ headlines on normal lines while clearing tall plumes and stacked marks with zero overlap in Theater & Reader CSS', () => {
    const theaterCss = fs.readFileSync(path.join(ROOT, 'src/styles/theater.css'), 'utf8');
    const readerCss = fs.readFileSync(path.join(ROOT, 'src/styles/reader.css'), 'utf8');
    const summarySrc = fs.readFileSync(
      path.join(ROOT, 'src/components/reader/FullDharaniSummaryCard.tsx'),
      'utf8'
    );

    const baseMatch = theaterCss.match(/\.siddham-ruby-base\s*\{([^}]+)\}/);
    expect(baseMatch).not.toBeNull();
    const baseBlock = baseMatch![1];
    const baseLh = Number(baseBlock.match(/line-height:\s*([\d.]+)/)?.[1] ?? 0);
    const basePadTop = Number(baseBlock.match(/padding-top:\s*([\d.]+)em/)?.[1] ?? 0);
    const tallPadTop = Number(
      theaterCss.match(/\[data-siddham-upper-tier='tall'\]\s+\.siddham-ruby-base\s*\{[^}]*padding-top:\s*([\d.]+)em/)?.[1] ?? 0
    );
    const stackedPadTop = Number(
      theaterCss.match(/\[data-siddham-upper-tier='stacked'\]\s+\.siddham-ruby-base\s*\{[^}]*padding-top:\s*([\d.]+)em/)?.[1] ?? 0
    );

    // NotoSansSiddham ascent=1.00em, descent=-1.03em -> line-box top = (L - 0.03) / 2
    // Normal tier sits snugly just above regular headlines (+0.65em) without drifting too far away
    const normalTopEm = (baseLh - 0.03) / 2 + basePadTop;
    const tallTopEm = (baseLh - 0.03) / 2 + tallPadTop;
    const stackedTopEm = (baseLh - 0.03) / 2 + stackedPadTop;
    expect(normalTopEm).toBeGreaterThanOrEqual(0.70);
    expect(normalTopEm).toBeLessThanOrEqual(0.80);
    expect(tallTopEm).toBeGreaterThanOrEqual(0.84);
    expect(tallTopEm).toBeLessThanOrEqual(0.95);
    expect(stackedTopEm).toBeGreaterThanOrEqual(0.95);

    const rtMatch = theaterCss.match(/\.siddham-iast-rt\s*\{([^}]+)\}/);
    expect(rtMatch).not.toBeNull();
    const rtLh = Number(rtMatch![1].match(/line-height:\s*([\d.]+)/)?.[1] ?? 0);
    expect(rtLh).toBeGreaterThanOrEqual(1.18);

    // Mobile stacked cell overrides fixed 1.48em height when IAST ruby is active
    expect(theaterCss).toContain('.theater-il-cell.is-siddham.has-iast-ruby');
    expect(theaterCss).toMatch(/\.theater-il-cell\.is-siddham\.has-iast-ruby\s*\{[^}]*height:\s*auto/);
    expect(theaterCss).toMatch(
      /\.theater-il-cell\.is-siddham\.has-iast-ruby\s*\{[^}]*min-height:\s*2\.\d+em/
    );

    // Ghost parallel cells allow vertical overflow so tall Siddhaṃ matras/conjuncts never clip
    expect(theaterCss).toMatch(
      /\.theater-parallel-ghost-cell\.is-layer-siddham\.has-iast-ruby\s*\{[^}]*overflow-y:\s*visible/
    );

    // Scriptorium / Reader CSS & FullDharaniSummaryCard share matching snug 3-tier metrics
    expect(readerCss).toMatch(/\.script-content-siddham\.has-iast-ruby\s*\{[^}]*line-height:\s*2\.58/);
    expect(readerCss).toContain("[data-siddham-upper-tier='tall']");
    expect(readerCss).toContain("[data-siddham-upper-tier='stacked']");
    expect(summarySrc).toContain('config.showIast ? 2.58');
  });
});

describe('Theater Drag / Swipe / Scrub Pause-State Playback Policy', () => {
  it('never auto-plays after dragging lines when playback is paused or idle', () => {
    // Explicitly paused by user
    expect(
      shouldAutoplayAfterLineSeek({
        recitationMode: false,
        chantingMode: false,
        isManuallyPaused: true,
        isActivelyPlaying: false,
        isLoadingPlayback: false,
        hasPendingAutoplayForEntry: false,
      })
    ).toBe(false);

    // Paused wins even if drag snapshot flag was true
    expect(
      shouldAutoplayAfterLineSeek({
        recitationMode: false,
        chantingMode: false,
        isManuallyPaused: true,
        isActivelyPlaying: false,
        isLoadingPlayback: false,
        hasPendingAutoplayForEntry: false,
        wasPlayingWhenDragStarted: true,
      })
    ).toBe(false);

    // Idle / never started (e.g. direct deep link)
    expect(
      shouldAutoplayAfterLineSeek({
        recitationMode: false,
        chantingMode: false,
        isManuallyPaused: false,
        isActivelyPlaying: false,
        isLoadingPlayback: false,
        hasPendingAutoplayForEntry: false,
      })
    ).toBe(false);
  });

  it('continues auto-playing after dragging lines when actively playing (not paused)', () => {
    expect(
      shouldAutoplayAfterLineSeek({
        recitationMode: false,
        chantingMode: false,
        isManuallyPaused: false,
        isActivelyPlaying: true,
        isLoadingPlayback: false,
        hasPendingAutoplayForEntry: false,
      })
    ).toBe(true);

    // Still loading audio during active playback without user pause
    expect(
      shouldAutoplayAfterLineSeek({
        recitationMode: false,
        chantingMode: false,
        isManuallyPaused: false,
        isActivelyPlaying: false,
        isLoadingPlayback: true,
        hasPendingAutoplayForEntry: false,
      })
    ).toBe(true);

    // Track naturally ended its final syllable while user was mid-drag (user did NOT pause)
    expect(
      shouldAutoplayAfterLineSeek({
        recitationMode: false,
        chantingMode: false,
        isManuallyPaused: false,
        isActivelyPlaying: false,
        isLoadingPlayback: false,
        hasPendingAutoplayForEntry: false,
        wasPlayingWhenDragStarted: true,
      })
    ).toBe(true);

    // Never auto-plays in recitation or chanting mode
    expect(
      shouldAutoplayAfterLineSeek({
        recitationMode: true,
        chantingMode: false,
        isManuallyPaused: false,
        isActivelyPlaying: true,
        isLoadingPlayback: false,
        hasPendingAutoplayForEntry: false,
      })
    ).toBe(false);
  });

  it('preserves pause state when manually switching entries, continues when playing, and honors force mode for natural auto-advance', () => {
    // User paused, audio was unlocked earlier, then swipes/wheels to another mantra -> MUST stay paused!
    expect(
      shouldAutoplayAfterEntryTransition({
        autoplayMode: 'preserve',
        audioUnlocked: true,
        isManuallyPaused: true,
        isActivelyPlaying: false,
        isLoadingPlayback: false,
        hasPendingAutoplayForEntry: false,
      })
    ).toBe(false);

    // Idle (not playing), swipes to another mantra -> stays paused
    expect(
      shouldAutoplayAfterEntryTransition({
        autoplayMode: 'preserve',
        audioUnlocked: true,
        isManuallyPaused: false,
        isActivelyPlaying: false,
        isLoadingPlayback: false,
        hasPendingAutoplayForEntry: false,
      })
    ).toBe(false);

    // Actively playing (not paused), swipes/wheels to another mantra -> continues auto-play!
    expect(
      shouldAutoplayAfterEntryTransition({
        autoplayMode: 'preserve',
        audioUnlocked: true,
        isManuallyPaused: false,
        isActivelyPlaying: true,
        isLoadingPlayback: false,
        hasPendingAutoplayForEntry: false,
      })
    ).toBe(true);

    // Natural end-of-mantra "连播" auto-advance (`autoplayMode: 'force'`) -> continues auto-play
    expect(
      shouldAutoplayAfterEntryTransition({
        autoplayMode: 'force',
        audioUnlocked: true,
        isManuallyPaused: false,
        isActivelyPlaying: false,
        isLoadingPlayback: false,
        hasPendingAutoplayForEntry: false,
      })
    ).toBe(true);

    // Manual pause still blocks even force mode
    expect(
      shouldAutoplayAfterEntryTransition({
        autoplayMode: 'force',
        audioUnlocked: true,
        isManuallyPaused: true,
        isActivelyPlaying: false,
        isLoadingPlayback: false,
        hasPendingAutoplayForEntry: false,
      })
    ).toBe(false);

    expect(
      isTheaterPlaybackActive({
        isManuallyPaused: false,
        isActivelyPlaying: true,
        isLoadingPlayback: false,
        hasPendingAutoplayForEntry: false,
      })
    ).toBe(true);
    expect(
      isTheaterPlaybackActive({
        isManuallyPaused: true,
        isActivelyPlaying: true,
        isLoadingPlayback: false,
        hasPendingAutoplayForEntry: false,
      })
    ).toBe(false);
  });

  it('wires theaterPlaybackPolicy cleanly into DouyinMantraTheater without legacy audioUnlocked-on-pause seek bug', () => {
    const src = fs.readFileSync(
      path.join(ROOT, 'src/components/theater/DouyinMantraTheater.tsx'),
      'utf8'
    );
    expect(src).toContain('shouldAutoplayAfterLineSeek');
    expect(src).toContain('shouldAutoplayAfterEntryTransition');
    expect(src).not.toContain('effectiveIsPlaying || (!isHanAudioCard && audioUnlockedRef.current)');
    expect(src).toMatch(
      /const stopPlaybackManually = useCallback\(\(\) => \{\s*manualStopRef\.current = true;\s*pendingAutoplayEntryIdRef\.current = null;/
    );
  });
});
