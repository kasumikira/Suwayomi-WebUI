/*
 * Copyright (C) Contributors to the Suwayomi project
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { ReaderStateChapters, ReaderStatePages, ReadingMode } from '@/features/reader/Reader.types.ts';
import { ReaderResumeMode } from '@/features/reader/Reader.types.ts';
import type { UpdateChapterPatchInput } from '@/lib/graphql/generated/graphql-base.types.ts';
import type { ChapterIdInfo, TChapterReader } from '@/features/chapter/Chapter.types.ts';
import { Chapters } from '@/features/chapter/services/Chapters.ts';
import { CHAPTER_READER_FIELDS } from '@/lib/graphql/chapter/ChapterFragments.ts';
import { isPageOfOutdatedPageLoadStates, isSpreadPage } from '@/features/reader/viewer/pager/ReaderPager.utils.tsx';
import { coerceIn } from '@/lib/HelperFunctions.ts';
import { DirectionOffset } from '@/base/Base.types.ts';
import * as ColorThief from 'colorthief';
import groupBy from 'lodash/fp/groupBy';
import mapValues from 'lodash/fp/mapValues';
import maxBy from 'lodash/fp/maxBy';
import sumBy from 'lodash/fp/sumBy';
import {
    isContinuousReadingMode,
    isContinuousVerticalReadingMode,
} from '@/features/reader/settings/ReaderSettings.utils.tsx';
import { Colors } from '@/lib/Colors.ts';
import { ControlledPromise } from '@/lib/ControlledPromise.ts';
import { AuthManager } from '@/features/authentication/AuthManager.ts';
import { requestManager } from '@/lib/requests/RequestManager.ts';

export const getInitialReaderPageIndex = (
    resumeMode: ReaderResumeMode,
    lastReadPageIndex: number,
    lastPageIndex: number,
): number => {
    if (resumeMode === ReaderResumeMode.START) {
        return 0;
    }

    if (resumeMode === ReaderResumeMode.END) {
        return lastPageIndex;
    }

    return coerceIn(lastReadPageIndex, 0, lastPageIndex);
};

export const getReaderChapterFromCache = (id: ChapterIdInfo['id']): TChapterReader | null =>
    Chapters.getFromCache<TChapterReader>(id, CHAPTER_READER_FIELDS, 'CHAPTER_READER_FIELDS')!;

export const getChapterIdsToDeleteForChapterUpdate = (
    chapter: TChapterReader,
    chapters: TChapterReader[],
    previousChapters: TChapterReader[],
    patch: UpdateChapterPatchInput,
    deleteChaptersWhileReading: number,
    deleteChaptersWithBookmark: boolean,
    shouldSkipDupChapters: boolean,
): TChapterReader['id'][] => {
    const isAutoDeletionEnabled = !!patch.isRead && !!deleteChaptersWhileReading;
    if (!isAutoDeletionEnabled) {
        return [];
    }

    const maybeChapterToDelete = [chapter, ...previousChapters][deleteChaptersWhileReading - 1];
    if (!maybeChapterToDelete) {
        return [];
    }

    const maybeChaptersToDelete = shouldSkipDupChapters
        ? Chapters.addDuplicates([maybeChapterToDelete], chapters)
        : [maybeChapterToDelete];
    const chaptersToDelete = maybeChaptersToDelete
        .map(({ id }) => getReaderChapterFromCache(id))
        .filter((chapterToDeleteUpToDateData) => chapterToDeleteUpToDateData !== null)
        .filter((chapterToDeleteUpToDateData) =>
            Chapters.isDeletable(chapterToDeleteUpToDateData, deleteChaptersWithBookmark),
        );

    if (!chaptersToDelete.length) {
        return [];
    }

    return Chapters.getIds(chaptersToDelete);
};

export const isInDownloadAheadRange = (
    currentPageIndex: number,
    pageCount: number,
    direction: DirectionOffset = DirectionOffset.NEXT,
): boolean => {
    const progress = (currentPageIndex + 1) / pageCount;

    if (direction === DirectionOffset.PREVIOUS) {
        return progress < 0.75;
    }

    return progress > 0.25;
};

export const getChapterIdsForDownloadAhead = (
    chapter: TChapterReader,
    nextChapter: TChapterReader | undefined,
    nextChapters: TChapterReader[],
    currentPageIndex: number,
    downloadAheadLimit: number,
): TChapterReader['id'][] => {
    const chapterUpToDateData = getReaderChapterFromCache(chapter.id);
    if (!chapterUpToDateData || !nextChapter) {
        return [];
    }

    const isDownloadAheadEnabled = !!downloadAheadLimit;
    const shouldCheckDownloadAhead =
        isDownloadAheadEnabled &&
        chapterUpToDateData.isDownloaded &&
        isInDownloadAheadRange(currentPageIndex, chapterUpToDateData.pageCount);
    if (!shouldCheckDownloadAhead) {
        return [];
    }

    const nextChapterUpToDateData = getReaderChapterFromCache(nextChapter.id);

    if (!nextChapterUpToDateData?.isDownloaded) {
        return [];
    }

    const unreadNextChaptersUpToDateData = Chapters.getNonRead(nextChapters)
        .map((unreadNextChapter) => getReaderChapterFromCache(unreadNextChapter.id))
        .filter((unreadNextChapterUpToDateData) => !!unreadNextChapterUpToDateData);

    return unreadNextChaptersUpToDateData
        .slice(-downloadAheadLimit)
        .filter((unreadNextChapter) => !unreadNextChapter.isDownloaded)
        .map((unreadUnDownloadedNextChapter) => unreadUnDownloadedNextChapter.id)
        .filter((id) => !Chapters.isDownloading(id));
};

const getPageBackgroundColor = (
    [top, right, bottom, left]: [
        Top: ColorThief.Color[] | null,
        Right: ColorThief.Color[] | null,
        Bottom: ColorThief.Color[] | null,
        Left: ColorThief.Color[] | null,
    ],
    readingMode: ReadingMode,
): string | undefined => {
    const isContinuousReadingModeFlag = isContinuousReadingMode(readingMode);
    const isContinuousVerticalReadingModeFlag = isContinuousVerticalReadingMode(readingMode);

    const borderColorPalettes = (() => {
        if (isContinuousVerticalReadingModeFlag) {
            return [right, left];
        }

        if (isContinuousReadingModeFlag) {
            return [top, bottom];
        }

        return [top, right, bottom, left];
    })();

    // oxlint-disable-next-line unicorn/consistent-function-scoping
    const considerBlack = (hex: string | undefined | null, threshold: number): boolean => {
        if (!hex) {
            return true;
        }

        const { r, g, b } = Colors.hexToRgb(hex);
        return r <= threshold && g <= threshold && b <= threshold;
    };

    // oxlint-disable-next-line unicorn/consistent-function-scoping
    const considerWhite = (hex: string | undefined | null, threshold: number): boolean => {
        if (!hex) {
            return true;
        }

        const { r, g, b } = Colors.hexToRgb(hex);
        return r >= threshold && g >= threshold && b >= threshold;
    };

    const getNormalizedColor = (hex: string | undefined | null, threshold: { white: number; black: number }) => {
        if (!hex || considerWhite(hex, threshold.white)) {
            return '#ffffff';
        }

        if (considerBlack(hex, threshold.black)) {
            return '#000000';
        }

        return hex;
    };

    const determinationThresholds = { white: 235, black: 10 };

    const normalizedBorderColorPalettes = borderColorPalettes.map((borderPalette) => {
        const borderPaletteColorsByHexValue = groupBy(
            (color) => getNormalizedColor(color?.hex(), determinationThresholds),
            borderPalette?.filter(Boolean),
        );

        return Object.values(
            mapValues((colors) => {
                const proportionSum = sumBy((color) => color!.proportion, colors);
                const populationSum = sumBy((color) => color!.population, colors);

                const fillsWholeBorder = proportionSum >= 0.97;
                const multiplier = fillsWholeBorder ? borderColorPalettes.length : 1;

                const [color] = colors;
                const { r, g, b } = color.rgb();

                return ColorThief.createColor(r, g, b, populationSum, proportionSum * multiplier, color.gamut);
            }, borderPaletteColorsByHexValue),
        );
    });
    const colorsByHexValue = groupBy(
        (color) => getNormalizedColor(color?.hex(), determinationThresholds),
        normalizedBorderColorPalettes.flat().filter(Boolean),
    );
    const proportionByHexValue = mapValues((colors) => sumBy((color) => color!.proportion, colors), colorsByHexValue);
    const maxEntry = maxBy(([_hex, proportion]) => proportion, Object.entries(proportionByHexValue));
    if (!maxEntry) {
        return undefined;
    }

    return getNormalizedColor(maxEntry[0], { white: 235, black: 30 });
};

/**
 * Samples only 1px strips along the four borders into minimal OffscreenCanvases
 * so color extraction never allocates or copies the full-resolution image.
 */
const extractPageBackgroundColor = async (
    img: HTMLImageElement,
    readingMode: ReadingMode,
): Promise<string | undefined> => {
    if (img.width <= 0 || img.height <= 0 || typeof OffscreenCanvas === 'undefined') {
        return undefined;
    }

    const yOffset = 5;
    const xOffset = Math.trunc(img.width * 0.0275);
    const borderSampleSize = 1;

    const getRegionImageData = (
        canvas: OffscreenCanvas,
        ctx: OffscreenCanvasRenderingContext2D,
        sx: number,
        sy: number,
        sw: number,
        sh: number,
    ) => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
        return ctx.getImageData(0, 0, sw, sh);
    };

    const options = { ignoreWhite: false };

    const borderColorPalettes = await (async () => {
        try {
            const horizontalCanvas = new OffscreenCanvas(img.width, borderSampleSize);
            const horizontalCtx = horizontalCanvas.getContext('2d', { willReadFrequently: true })!;
            const verticalCanvas = new OffscreenCanvas(borderSampleSize, img.height);
            const verticalCtx = verticalCanvas.getContext('2d', { willReadFrequently: true })!;

            horizontalCtx.imageSmoothingEnabled = false;
            verticalCtx.imageSmoothingEnabled = false;

            return await Promise.all([
                ColorThief.getPalette(
                    getRegionImageData(horizontalCanvas, horizontalCtx, 0, yOffset, img.width, borderSampleSize),
                    options,
                ),
                ColorThief.getPalette(
                    getRegionImageData(
                        verticalCanvas,
                        verticalCtx,
                        img.width - xOffset,
                        0,
                        borderSampleSize,
                        img.height,
                    ),
                    options,
                ),
                ColorThief.getPalette(
                    getRegionImageData(
                        horizontalCanvas,
                        horizontalCtx,
                        0,
                        img.height - yOffset,
                        img.width,
                        borderSampleSize,
                    ),
                    options,
                ),
                ColorThief.getPalette(
                    getRegionImageData(verticalCanvas, verticalCtx, xOffset, 0, borderSampleSize, img.height),
                    options,
                ),
            ]);
        } catch {
            return null;
        }
    })();

    if (!borderColorPalettes) {
        return undefined;
    }

    return getPageBackgroundColor(borderColorPalettes, readingMode);
};

const createAbortError = (): DOMException => new DOMException('Aborted', 'AbortError');

const loadAndAnalyzeImage = (
    url: string,
    readingMode: ReadingMode,
    needsColor: boolean,
    signal: AbortSignal,
    onSpreadResolved?: (isSpread: boolean) => void,
): Promise<string | undefined> =>
    new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(createAbortError());
            return;
        }

        const img = new Image();

        const clearImageListeners = () => {
            img.onload = null;
            img.onerror = null;
        };

        const onAbort = () => {
            clearImageListeners();
            img.src = '';
            reject(createAbortError());
        };

        const cleanupListeners = () => {
            clearImageListeners();
            signal.removeEventListener('abort', onAbort);
        };

        signal.addEventListener('abort', onAbort, { once: true });

        img.onload = async () => {
            clearImageListeners();
            try {
                onSpreadResolved?.(isSpreadPage(img));
                resolve(needsColor ? await extractPageBackgroundColor(img, readingMode) : undefined);
            } catch (error) {
                reject(error instanceof Error ? error : new Error('Failed to analyze image'));
            } finally {
                signal.removeEventListener('abort', onAbort);
            }
        };

        img.onerror = () => {
            cleanupListeners();
            reject(new Error('Failed to load image for analysis'));
        };

        if (!url.startsWith('blob:') && !url.startsWith('data:')) {
            img.crossOrigin = 'anonymous';
        }
        img.src = url;
    });

const resolveAuthenticatedImageUrl = async (
    url: string,
    signal: AbortSignal,
): Promise<{ targetUrl: string; cleanup: () => void }> => {
    if (signal.aborted) {
        throw createAbortError();
    }

    const { response, cleanup, abortRequest } = await requestManager.requestImage(url);
    const aborted = new ControlledPromise<never>();
    const onAbort = () => {
        const abortError = createAbortError();
        aborted.reject(abortError);
        abortRequest(abortError);
    };

    try {
        if (signal.aborted) {
            onAbort();
        } else {
            signal.addEventListener('abort', onAbort, { once: true });
        }
        const targetUrl = await Promise.race([aborted.promise, response]);
        return { targetUrl, cleanup };
    } catch (error) {
        // Requests that already started can still create an object URL after cancellation.
        void response.then(cleanup, cleanup);
        throw error;
    } finally {
        signal.removeEventListener('abort', onAbort);
    }
};

export const analyzeReaderPage = async ({
    url,
    readingMode,
    needsColor,
    signal,
    onSpreadResolved,
}: {
    url: string;
    readingMode: ReadingMode;
    needsColor: boolean;
    signal: AbortSignal;
    onSpreadResolved?: (isSpread: boolean) => void;
}): Promise<string | undefined> => {
    let targetUrl = url;
    let cleanupImageRequest: (() => void) | undefined;

    if (AuthManager.isAuthRequired()) {
        ({ targetUrl, cleanup: cleanupImageRequest } = await resolveAuthenticatedImageUrl(url, signal));
    }

    try {
        return await loadAndAnalyzeImage(targetUrl, readingMode, needsColor, signal, onSpreadResolved);
    } finally {
        cleanupImageRequest?.();
    }
};

export const createUpdateReaderPageLoadState =
    (actualPages: ReaderStatePages['pages'], setPageLoadStates: ReaderStatePages['setPageLoadStates']) =>
    (pagesIndex: number, url: string, isPrimary: boolean = true) => {
        const page = actualPages[pagesIndex];
        const loadedPage = isPrimary ? page?.primary : page?.secondary;
        if (!loadedPage) {
            return undefined;
        }
        const { index } = loadedPage;

        setPageLoadStates((statePageLoadStates) => {
            const pageLoadState = statePageLoadStates[index];

            if (isPageOfOutdatedPageLoadStates(url, pageLoadState)) {
                return statePageLoadStates;
            }

            if (pageLoadState.loaded) {
                return statePageLoadStates;
            }

            return statePageLoadStates.toSpliced(index, 1, { url: pageLoadState.url, loaded: true });
        });
        return index;
    };

export const getReaderOpenChapterResumeMode = (
    isSpecificChapterMode: boolean,
    isPreviousChapter: boolean,
): ReaderResumeMode | undefined => {
    if (!isSpecificChapterMode) {
        return undefined;
    }

    if (isPreviousChapter) {
        return ReaderResumeMode.END;
    }

    return ReaderResumeMode.START;
};

export const createHandleReaderPageLoadError =
    (setPageLoadStates: ReaderStatePages['setPageLoadStates']) => (pageIndex: number, url: string) => {
        setPageLoadStates((statePageLoadStates) => {
            const pageLoadState = statePageLoadStates[pageIndex];

            if (isPageOfOutdatedPageLoadStates(url, pageLoadState)) {
                return statePageLoadStates;
            }

            return statePageLoadStates.toSpliced(pageIndex, 1, {
                ...pageLoadState,
                loaded: false,
                error: true,
            });
        });
    };

export const updateReaderStateVisibleChapters = (
    isPreviousChapter: boolean,
    state: Omit<ReaderStateChapters, 'setReaderStateChapters'>,
    chapterToOpenSourceOrder: TChapterReader['sourceOrder'],
    scrollIntoView: boolean,
    isLeadingChapterPreloadMode?: boolean,
    isTrailingChapterPreloadMode?: boolean,
): Omit<ReaderStateChapters, 'setReaderStateChapters'> => {
    const { leading, trailing, lastLeadingChapterSourceOrder, lastTrailingChapterSourceOrder } = state.visibleChapters;

    const isNewLeadingChapter = isPreviousChapter && chapterToOpenSourceOrder < lastLeadingChapterSourceOrder;
    const isNewTrailingChapter = !isPreviousChapter && chapterToOpenSourceOrder > lastTrailingChapterSourceOrder;

    return {
        ...state,
        visibleChapters: {
            ...state.visibleChapters,
            leading: leading + Number(isNewLeadingChapter),
            trailing: trailing + Number(isNewTrailingChapter),
            lastLeadingChapterSourceOrder: isNewLeadingChapter
                ? chapterToOpenSourceOrder
                : lastLeadingChapterSourceOrder,
            lastTrailingChapterSourceOrder: isNewTrailingChapter
                ? chapterToOpenSourceOrder
                : lastTrailingChapterSourceOrder,
            isLeadingChapterPreloadMode:
                isLeadingChapterPreloadMode !== undefined
                    ? isLeadingChapterPreloadMode
                    : state.visibleChapters.isLeadingChapterPreloadMode,
            isTrailingChapterPreloadMode:
                isTrailingChapterPreloadMode !== undefined
                    ? isTrailingChapterPreloadMode
                    : state.visibleChapters.isTrailingChapterPreloadMode,
            scrollIntoView,
            resumeMode: isPreviousChapter ? ReaderResumeMode.END : ReaderResumeMode.START,
        },
    };
};

export const getReaderChapterViewerCurrentPageIndex = (
    currentPageIndex: number,
    chapter: TChapterReader,
    currentChapter: TChapterReader,
    isCurrentChapter: boolean,
    isCurrentChapterReady: boolean,
    isLeadingChapter: boolean,
    isTrailingChapter: boolean,
    visibleChapters: ReaderStateChapters['visibleChapters'],
): number => {
    if (isCurrentChapter) {
        if (isCurrentChapterReady) {
            return coerceIn(currentPageIndex, 0, chapter.pageCount - 1);
        }

        if (visibleChapters.scrollIntoView && visibleChapters.resumeMode !== undefined) {
            return getInitialReaderPageIndex(visibleChapters.resumeMode, 0, chapter.pageCount - 1);
        }

        if (isLeadingChapter) {
            return Math.max(0, chapter.pageCount - 1);
        }

        if (isTrailingChapter) {
            return 0;
        }
    }

    const isPreviousChapter = chapter.sourceOrder < currentChapter.sourceOrder;
    if (isPreviousChapter) {
        return Math.max(chapter.pageCount - 1, 0);
    }

    return 0;
};

export const getReaderChapterViewResumeMode = (
    isCurrentChapter: boolean,
    isInitialChapter: boolean,
    isLeadingChapter: boolean,
    isTrailingChapter: boolean,
    forcedResumeMode: ReaderResumeMode | undefined,
    resumeMode: ReaderResumeMode,
): ReaderResumeMode => {
    if (isCurrentChapter && forcedResumeMode !== undefined) {
        return forcedResumeMode;
    }

    if (isInitialChapter) {
        return resumeMode;
    }

    if (isLeadingChapter) {
        return ReaderResumeMode.END;
    }

    if (isTrailingChapter) {
        return ReaderResumeMode.START;
    }

    return ReaderResumeMode.START;
};

export const getPreviousNextChapterVisibility = (
    chapterIndex: number,
    chaptersToRender: TChapterReader[],
    visibleChapters: ReaderStateChapters['visibleChapters'],
): { previous: boolean; next: boolean } => {
    const isPreviousChapterLoaded = !!chaptersToRender[chapterIndex + 1];
    const isPreviousChapterLastLeadingChapter = chapterIndex + 1 >= chaptersToRender.length - 1;
    const isPreviousChapterPreloading =
        isPreviousChapterLastLeadingChapter && visibleChapters.isLeadingChapterPreloadMode;
    const isPreviousChapterVisible = isPreviousChapterLoaded && !isPreviousChapterPreloading;

    const isNextChapterLoaded = !!chaptersToRender[chapterIndex - 1];
    const isNextChapterLastTrailingChapter = chapterIndex - 1 <= 0;
    const isNextChapterPreloading = isNextChapterLastTrailingChapter && visibleChapters.isTrailingChapterPreloadMode;
    const isNextChapterVisible = isNextChapterLoaded && !isNextChapterPreloading;

    return {
        previous: isPreviousChapterVisible,
        next: isNextChapterVisible,
    };
};
