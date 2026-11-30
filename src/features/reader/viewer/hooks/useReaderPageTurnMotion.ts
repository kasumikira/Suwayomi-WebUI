/*
 * Copyright (C) Contributors to the Suwayomi project
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { MutableRefObject } from 'react';
import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReaderStatePages, ReaderTransitionPageMode, ReadingMode } from '@/features/reader/Reader.types.ts';
import { getPage } from '@/features/reader/overlay/progress-bar/ReaderProgressBar.utils.tsx';
import { ReaderControls } from '@/features/reader/services/ReaderControls.ts';
import { getReaderPagesStore } from '@/features/reader/stores/ReaderStore.ts';
import { isContinuousReadingMode } from '@/features/reader/settings/ReaderSettings.utils.tsx';
import type {
    PageTurnPhase,
    PendingOffsetSync,
    SettleState,
    StepOutcome,
    TurnStep,
} from '@/features/reader/viewer/pager/ReaderPageTurn.utils.ts';
import { easeOutCubic, getAnimationDuration } from '@/features/reader/viewer/pager/ReaderPageTurn.utils.ts';

interface UseReaderPageTurnMotionOptions {
    scrollElementRef: MutableRefObject<HTMLDivElement | null>;
    currentPageIndex: number;
    pages: ReaderStatePages['pages'];
    readingMode: ReadingMode;
    transitionPageMode: ReaderTransitionPageMode;
    isEnabled: boolean;
    getPhase: () => PageTurnPhase;
    setPhase: (phase: PageTurnPhase) => void;
    getBasePageIndex: () => number;
    setBasePageIndex: (pageIndex: number) => void;
    onExternalReset: () => void;
}

export interface UseReaderPageTurnMotionResult {
    isActive: boolean;
    hasHorizontalOverflow: boolean;
    prefersReducedMotion: boolean;
    getOffset: () => number;
    setVirtualOffset: (offset: number) => void;
    setActive: (active: boolean) => void;
    writeOffset: (offset: number) => void;
    getSettle: () => SettleState | null;
    isCommitSettling: () => boolean;
    pauseAnimation: () => number;
    commitPageWithSync: (targetPageIndex: number, nextOffset: number, deactivate: boolean) => void;
    commitTransitionWithSync: (
        boundaryStep: TurnStep,
        expectedTransitionMode: ReaderTransitionPageMode,
        nextOffset: number,
        deactivate: boolean,
    ) => void;
    startSettling: (outcome: StepOutcome | null, direction: number, fromOffsetOverride?: number) => void;
    finishTurn: (outcome: StepOutcome | null) => void;
    resetMotion: () => void;
}

/**
 * Manages page-turn frame animation (`requestAnimationFrame`), viewport CSS
 * metrics, and layout-effect synchronization with store page/transition commits.
 */
export const useReaderPageTurnMotion = ({
    scrollElementRef,
    currentPageIndex,
    pages,
    readingMode,
    transitionPageMode,
    isEnabled,
    getPhase,
    setPhase,
    getBasePageIndex,
    setBasePageIndex,
    onExternalReset,
}: UseReaderPageTurnMotionOptions): UseReaderPageTurnMotionResult => {
    const [isActive, setIsActive] = useState(false);
    const [hasHorizontalOverflow, setHasHorizontalOverflow] = useState(false);
    const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

    const offsetRef = useRef(0);
    const settleRef = useRef<SettleState | null>(null);
    const pendingSyncRef = useRef<PendingOffsetSync | null>(null);
    const awaitingActivationRef = useRef(false);
    const animationFrameRef = useRef<number | undefined>(undefined);
    const viewportWidthRef = useRef<number | undefined>(undefined);
    const currentPageIndexRef = useRef(currentPageIndex);
    currentPageIndexRef.current = currentPageIndex;
    const committedIsActiveRef = useRef(isActive);

    const clearAnimationFrame = useCallback(() => {
        if (animationFrameRef.current !== undefined) {
            window.cancelAnimationFrame(animationFrameRef.current);
            animationFrameRef.current = undefined;
        }
    }, []);

    const getOffset = useCallback(() => offsetRef.current, []);

    const setVirtualOffset = useCallback((offset: number) => {
        offsetRef.current = offset;
    }, []);

    const writeOffset = useCallback(
        (offset: number) => {
            offsetRef.current = offset;
            scrollElementRef.current?.style.setProperty('--reader-page-turn-offset', `${offset}px`);
        },
        [scrollElementRef],
    );

    const getSettle = useCallback(() => settleRef.current, []);

    const isCommitSettling = useCallback(() => getPhase() === 'settling' && !!settleRef.current?.outcome, [getPhase]);

    const pauseAnimation = useCallback(() => {
        clearAnimationFrame();
        settleRef.current = null;
        awaitingActivationRef.current = false;
        return pendingSyncRef.current?.nextOffset ?? offsetRef.current;
    }, [clearAnimationFrame]);

    const deactivatePageTurn = useCallback(() => {
        startTransition(() => setIsActive(false));
    }, []);

    const commitPageWithSync = useCallback(
        (targetPageIndex: number, nextOffset: number, deactivate: boolean) => {
            const expectedPagesIndex = getPage(targetPageIndex, pages).pagesIndex;
            const currentPagesIndex = getPage(currentPageIndexRef.current, pages).pagesIndex;
            setBasePageIndex(targetPageIndex);

            if (expectedPagesIndex === currentPagesIndex) {
                pendingSyncRef.current = null;
                writeOffset(nextOffset);
                if (deactivate) {
                    setPhase('idle');
                    settleRef.current = null;
                    deactivatePageTurn();
                }
                return;
            }

            pendingSyncRef.current = {
                target: { kind: 'page', pagesIndex: expectedPagesIndex },
                nextOffset,
                deactivate,
            };
            getReaderPagesStore().setPageToScrollToIndex(targetPageIndex);
        },
        [deactivatePageTurn, pages, setBasePageIndex, setPhase, writeOffset],
    );

    const commitTransitionWithSync = useCallback(
        (
            boundaryStep: TurnStep,
            expectedTransitionMode: ReaderTransitionPageMode,
            nextOffset: number,
            deactivate: boolean,
        ) => {
            if (expectedTransitionMode === transitionPageMode) {
                pendingSyncRef.current = null;
                writeOffset(nextOffset);
                if (deactivate) {
                    setPhase('idle');
                    settleRef.current = null;
                    deactivatePageTurn();
                }
            } else {
                pendingSyncRef.current = {
                    target: { kind: 'transition', mode: expectedTransitionMode },
                    nextOffset,
                    deactivate,
                };
            }
            ReaderControls.openPage(boundaryStep, 'ltr', false, false);
        },
        [deactivatePageTurn, setPhase, transitionPageMode, writeOffset],
    );

    const finishTurn = useCallback(
        (outcome: StepOutcome | null) => {
            clearAnimationFrame();
            settleRef.current = null;
            awaitingActivationRef.current = false;
            setPhase('idle');

            if (outcome?.kind === 'boundary') {
                if (outcome.expectedTransitionMode !== undefined) {
                    commitTransitionWithSync(outcome.step, outcome.expectedTransitionMode, 0, true);
                    return;
                }

                pendingSyncRef.current = null;
                writeOffset(0);
                deactivatePageTurn();
                ReaderControls.openPage(outcome.step, 'ltr', false, false);
                return;
            }

            if (outcome?.kind === 'page') {
                commitPageWithSync(outcome.targetPageIndex, 0, true);
                return;
            }

            pendingSyncRef.current = null;
            writeOffset(0);
            deactivatePageTurn();
        },
        [clearAnimationFrame, commitPageWithSync, commitTransitionWithSync, deactivatePageTurn, setPhase, writeOffset],
    );

    const startSettling = useCallback(
        (outcome: StepOutcome | null, direction: number, fromOffsetOverride?: number) => {
            clearAnimationFrame();

            const fromOffset = fromOffsetOverride ?? offsetRef.current;
            const width = scrollElementRef.current?.clientWidth ?? 0;
            const toOffset = direction * width;
            const distance = Math.abs(toOffset - fromOffset);

            if (prefersReducedMotion || distance < 0.5) {
                finishTurn(outcome);
                return;
            }

            setPhase('settling');
            awaitingActivationRef.current = !committedIsActiveRef.current;
            setIsActive(true);
            settleRef.current = {
                fromOffset,
                toOffset,
                startTime: null,
                duration: getAnimationDuration(distance, width),
                outcome,
                direction,
            };

            const stepAnimation = (now: number) => {
                const settle = settleRef.current;
                if (getPhase() !== 'settling' || !settle) {
                    animationFrameRef.current = undefined;
                    return;
                }

                if (pendingSyncRef.current || awaitingActivationRef.current) {
                    animationFrameRef.current = window.requestAnimationFrame(stepAnimation);
                    return;
                }

                if (settle.startTime === null) {
                    settle.startTime = now;
                }

                const progress = Math.min(1, (now - settle.startTime) / settle.duration);
                writeOffset(settle.fromOffset + (settle.toOffset - settle.fromOffset) * easeOutCubic(progress));

                if (progress < 1) {
                    animationFrameRef.current = window.requestAnimationFrame(stepAnimation);
                    return;
                }

                animationFrameRef.current = undefined;
                finishTurn(settle.outcome);
            };

            animationFrameRef.current = window.requestAnimationFrame(stepAnimation);
        },
        [clearAnimationFrame, finishTurn, getPhase, prefersReducedMotion, scrollElementRef, setPhase, writeOffset],
    );

    const resetMotion = useCallback(() => {
        clearAnimationFrame();
        settleRef.current = null;
        pendingSyncRef.current = null;
        awaitingActivationRef.current = false;
        setPhase('idle');
        writeOffset(0);
        setIsActive(false);
    }, [clearAnimationFrame, setPhase, writeOffset]);

    useLayoutEffect(() => {
        committedIsActiveRef.current = isActive;
        if (isActive) {
            awaitingActivationRef.current = false;
        }
    }, [isActive]);

    useLayoutEffect(() => {
        const currentPagesIndex = getPage(currentPageIndex, pages).pagesIndex;
        const pendingSync = pendingSyncRef.current;
        if (pendingSync) {
            const matched =
                pendingSync.target.kind === 'page'
                    ? currentPagesIndex === pendingSync.target.pagesIndex
                    : transitionPageMode === pendingSync.target.mode;
            if (matched) {
                pendingSyncRef.current = null;
                writeOffset(pendingSync.nextOffset);
                if (pendingSync.deactivate) {
                    setPhase('idle');
                    settleRef.current = null;
                    deactivatePageTurn();
                }
            }
            return;
        }

        if (getPhase() === 'idle') {
            setBasePageIndex(currentPageIndex);
            return;
        }

        if (getPage(getBasePageIndex(), pages).pagesIndex !== currentPagesIndex) {
            setBasePageIndex(currentPageIndex);
            onExternalReset();
        }
    }, [
        currentPageIndex,
        deactivatePageTurn,
        getBasePageIndex,
        getPhase,
        onExternalReset,
        pages,
        setBasePageIndex,
        setPhase,
        transitionPageMode,
        writeOffset,
    ]);

    useEffect(() => () => clearAnimationFrame(), [clearAnimationFrame]);

    useEffect(() => {
        const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
        if (!media) {
            return undefined;
        }
        const update = () => setPrefersReducedMotion(media.matches);
        update();
        media.addEventListener?.('change', update);
        return () => media.removeEventListener?.('change', update);
    }, []);

    useEffect(() => {
        const element = scrollElementRef.current;
        if (!element || !isEnabled || isContinuousReadingMode(readingMode)) {
            setHasHorizontalOverflow(false);
            return undefined;
        }

        const updateViewportMetrics = () => {
            const rect = element.getBoundingClientRect();
            const previousWidth = viewportWidthRef.current;
            viewportWidthRef.current = element.clientWidth;

            setHasHorizontalOverflow(element.scrollWidth > element.clientWidth + 1);
            if (
                previousWidth !== undefined &&
                previousWidth !== element.clientWidth &&
                getPhase() === 'settling' &&
                settleRef.current &&
                settleRef.current.toOffset !== 0
            ) {
                settleRef.current.toOffset = settleRef.current.direction * element.clientWidth;
            }

            element.style.setProperty('--reader-page-turn-viewport-width', `${element.clientWidth}px`);
            element.style.setProperty('--reader-page-turn-viewport-height', `${element.clientHeight}px`);
            element.style.setProperty('--reader-page-turn-viewport-left', `${rect.left}px`);
            element.style.setProperty('--reader-page-turn-viewport-top', `${rect.top}px`);
        };

        updateViewportMetrics();
        const resizeObserver =
            typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(updateViewportMetrics);
        resizeObserver?.observe(element);
        Array.from(element.children).forEach((child) => resizeObserver?.observe(child));
        return () => resizeObserver?.disconnect();
    }, [getPhase, isEnabled, readingMode, scrollElementRef]);

    return {
        isActive,
        hasHorizontalOverflow,
        prefersReducedMotion,
        getOffset,
        setVirtualOffset,
        setActive: setIsActive,
        writeOffset,
        getSettle,
        isCommitSettling,
        pauseAnimation,
        commitPageWithSync,
        commitTransitionWithSync,
        startSettling,
        finishTurn,
        resetMotion,
    };
};
