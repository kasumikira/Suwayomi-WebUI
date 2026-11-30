/*
 * Copyright (C) Contributors to the Suwayomi project
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { CSSProperties, ReactNode } from 'react';
import { memo, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import type { BoxProps } from '@mui/material/Box';
import Box from '@mui/material/Box';
import { useTheme } from '@mui/material/styles';
import { getPageIndexesToLoad, isATransitionPageVisible } from '@/features/reader/viewer/pager/ReaderPager.utils.tsx';
import type { IReaderSettings, ReaderPagerProps, ReaderStatePages } from '@/features/reader/Reader.types.ts';
import { ReaderResumeMode, ReaderTransitionPageMode, ReadingDirection } from '@/features/reader/Reader.types.ts';
import { applyStyles } from '@/base/utils/ApplyStyles.ts';
import { isContinuousReadingMode } from '@/features/reader/settings/ReaderSettings.utils.tsx';
import { ReaderPageTurnContext } from '@/features/reader/viewer/pager/ReaderPageTurnContext.ts';

const PAGE_TURN_WRAPPER_STYLE: CSSProperties = { display: 'contents' };

const getPreviousCurrentPageIndex = (resumeMode: ReaderResumeMode): number =>
    resumeMode === ReaderResumeMode.END ? Number.MAX_SAFE_INTEGER : -1;

export type ReaderPageDisplayMode = 'hidden' | 'regular' | 'preview';

const BaseBasePager = ({
    currentPageIndex,
    pages,
    transitionPageMode,
    imageRefs,
    createPage,
    slots,
    readingMode,
    imagePreLoadAmount,
    readingDirection,
    isCurrentChapter,
    isPreviousChapter,
    isNextChapter,
    customFilter,
    pageScaleMode,
    shouldStretchPage,
    readerWidth,
    safeAreaInset,
    readerNavBarWidth,
    resumeMode,
    handleAsInitialRender,
    ref,
    currentChapterRemainingPages,
}: Omit<ReaderPagerProps, 'pageLoadStates' | 'retryFailedPagesKeyPrefix' | 'isPreloadMode'> &
    Pick<IReaderSettings, 'readingMode' | 'imagePreLoadAmount'> & {
        createPage: (
            page: ReaderStatePages['pages'][number],
            pagesIndex: number,
            shouldLoad: boolean,
            displayMode: ReaderPageDisplayMode,
            setRef: (pagesIndex: number, element: HTMLElement | null) => void,
            readingMode: ReaderPagerProps['readingMode'],
            customFilter: ReaderPagerProps['customFilter'],
            pageScaleMode: ReaderPagerProps['pageScaleMode'],
            shouldStretchPage: ReaderPagerProps['shouldStretchPage'],
            readerWidth: ReaderPagerProps['readerWidth'],
            safeAreaInset: ReaderPagerProps['safeAreaInset'],
            readerNavBarWidth: ReaderPagerProps['readerNavBarWidth'],
        ) => ReactNode;
        slots?: { boxProps?: BoxProps };
    }) => {
    const previousCurrentPageIndex = useRef(getPreviousCurrentPageIndex(resumeMode));
    const {
        isActive: isPageTurnActive,
        hasHorizontalOverflow,
        showPreviousChapterPreview,
        showNextChapterPreview,
    } = useContext(ReaderPageTurnContext);
    const { direction: themeDirection } = useTheme();
    const isContinuous = isContinuousReadingMode(readingMode);
    const shouldRenderPageTurnTarget = isCurrentChapter && !isPreviousChapter && !isNextChapter && !isContinuous;
    const isPreviousChapterPreview =
        !isCurrentChapter && isPreviousChapter && showPreviousChapterPreview && !isContinuous;
    const isNextChapterPreview = !isCurrentChapter && isNextChapter && showNextChapterPreview && !isContinuous;
    const currentPagesIndex = shouldRenderPageTurnTarget
        ? pages.findIndex(({ primary, secondary }) => [primary.index, secondary?.index].includes(currentPageIndex))
        : -1;
    let previousTargetPagesIndex = -1;
    let nextTargetPagesIndex = -1;
    if (isPageTurnActive) {
        if (shouldRenderPageTurnTarget) {
            if (transitionPageMode === ReaderTransitionPageMode.PREVIOUS && pages.length > 0) {
                nextTargetPagesIndex = 0;
            } else if (transitionPageMode === ReaderTransitionPageMode.NEXT && pages.length > 0) {
                previousTargetPagesIndex = pages.length - 1;
            } else if (currentPagesIndex >= 0) {
                previousTargetPagesIndex = currentPagesIndex > 0 ? currentPagesIndex - 1 : -1;
                nextTargetPagesIndex = currentPagesIndex < pages.length - 1 ? currentPagesIndex + 1 : -1;
            }
        } else if (isPreviousChapterPreview && pages.length > 0) {
            previousTargetPagesIndex = pages.length - 1;
        } else if (isNextChapterPreview && pages.length > 0) {
            nextTargetPagesIndex = 0;
        }
    }
    const getTargetLeft = (pagesIndex: number): string => {
        const isTargetBeforeCurrent = pagesIndex === previousTargetPagesIndex;
        const targetIsLeft = readingDirection === ReadingDirection.LTR ? isTargetBeforeCurrent : !isTargetBeforeCurrent;
        return targetIsLeft
            ? 'calc(var(--reader-page-turn-viewport-left, 0px) - var(--reader-page-turn-viewport-width, 100vw))'
            : 'calc(var(--reader-page-turn-viewport-left, 0px) + var(--reader-page-turn-viewport-width, 100vw))';
    };
    const shouldDisplay = [ReaderTransitionPageMode.NONE, ReaderTransitionPageMode.BOTH].includes(transitionPageMode);
    let targetFlexDirection: 'row' | 'row-reverse';
    if (themeDirection === 'ltr') {
        targetFlexDirection = readingDirection === ReadingDirection.LTR ? 'row' : 'row-reverse';
    } else {
        targetFlexDirection = readingDirection === ReadingDirection.LTR ? 'row-reverse' : 'row';
    }

    if (handleAsInitialRender) {
        previousCurrentPageIndex.current = getPreviousCurrentPageIndex(resumeMode);
    }

    const pagesIndexesToRender = useMemo(
        () =>
            getPageIndexesToLoad(
                currentChapterRemainingPages,
                currentPageIndex,
                pages,
                previousCurrentPageIndex.current,
                imagePreLoadAmount,
                readingMode,
                isCurrentChapter,
                isPreviousChapter,
                isNextChapter,
            ),
        [
            currentChapterRemainingPages,
            currentPageIndex,
            pages,
            imagePreLoadAmount,
            readingMode,
            isCurrentChapter,
            isPreviousChapter,
            isNextChapter,
        ],
    );
    useEffect(() => {
        if (isCurrentChapter) {
            previousCurrentPageIndex.current = currentPageIndex;
        }
    }, [pagesIndexesToRender, isCurrentChapter]);

    const setRef = useCallback(
        (pagesIndex: number, element: HTMLElement | null) => {
            // oxlint-disable-next-line no-param-reassign
            imageRefs.current[pagesIndex] = element;
        },
        [imageRefs],
    );

    return (
        <Box
            ref={ref}
            {...slots?.boxProps}
            sx={[
                {
                    width: 'fit-content',
                    height: 'fit-content',
                },
                ...(Array.isArray(slots?.boxProps?.sx) ? (slots?.boxProps?.sx ?? []) : [slots?.boxProps?.sx]),
                applyStyles(shouldRenderPageTurnTarget && isPageTurnActive && hasHorizontalOverflow, {
                    overflowX: 'clip',
                }),
                // hide pager, without actually unmounting it to prevent re-renders, while a chapter transition page is taking up the full screen
                applyStyles(
                    !isContinuousReadingMode(readingMode) && isATransitionPageVisible(transitionPageMode, readingMode),
                    {
                        visibility: shouldRenderPageTurnTarget && isPageTurnActive ? 'visible' : 'hidden',
                        width: 0,
                        height: 0,
                        m: 0,
                        p: 0,
                    },
                ),
            ]}
        >
            {pages.map((page, pagesIndex) => {
                const isPageTurnTarget = pagesIndex === previousTargetPagesIndex || pagesIndex === nextTargetPagesIndex;
                const shouldLoadPage = isPageTurnTarget || pagesIndexesToRender.includes(pagesIndex);
                // Continuous pagers must still create every page node for lazy-loading and viewport tracking.
                // Paged modes return `null` from `ReaderPage` when neither displayed nor loaded, so skipping
                // unloaded pages here avoids mounting hundreds of hook trees and wrappers in long chapters.
                if (!isContinuous && !shouldLoadPage) {
                    return null;
                }

                let pageDisplayMode: ReaderPageDisplayMode = 'hidden';
                if (isPageTurnTarget) {
                    pageDisplayMode = 'preview';
                } else if (shouldDisplay) {
                    pageDisplayMode = 'regular';
                }
                const pageContent = createPage(
                    page,
                    pagesIndex,
                    shouldLoadPage,
                    pageDisplayMode,
                    setRef,
                    readingMode,
                    customFilter,
                    pageScaleMode,
                    shouldStretchPage,
                    readerWidth,
                    safeAreaInset,
                    readerNavBarWidth,
                );

                if (isContinuous) {
                    return pageContent;
                }

                const isCurrentPage = shouldRenderPageTurnTarget && pagesIndex === currentPagesIndex;
                const wrapperStyle: CSSProperties = isPageTurnTarget
                    ? {
                          position: 'fixed',
                          left: getTargetLeft(pagesIndex),
                          top: 'var(--reader-page-turn-viewport-top, 0px)',
                          width: 'var(--reader-page-turn-viewport-width, 100vw)',
                          height: 'var(--reader-page-turn-viewport-height, 100vh)',
                          display: 'flex',
                          flexDirection: targetFlexDirection,
                          flexWrap: 'nowrap',
                          justifyContent: 'safe center',
                          alignItems: 'safe center',
                          overflow: 'hidden',
                          pointerEvents: 'none',
                      }
                    : PAGE_TURN_WRAPPER_STYLE;

                return (
                    <div
                        key={`reader-page-turn-wrapper-${page.primary.url}`}
                        aria-hidden={isPageTurnTarget ? true : undefined}
                        inert={isPageTurnTarget || undefined}
                        data-reader-page-turn-current={isCurrentPage ? '' : undefined}
                        data-reader-page-turn-target={isPageTurnTarget ? pagesIndex : undefined}
                        style={wrapperStyle}
                    >
                        {pageContent}
                    </div>
                );
            })}
        </Box>
    );
};

export const BasePager = memo(BaseBasePager);
