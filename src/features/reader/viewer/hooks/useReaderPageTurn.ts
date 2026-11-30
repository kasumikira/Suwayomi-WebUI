/*
 * Copyright (C) Contributors to the Suwayomi project
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { MutableRefObject } from 'react';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ReaderStatePages, ReaderTransitionPageMode, ReadingMode } from '@/features/reader/Reader.types.ts';
import { ReadingDirection } from '@/features/reader/Reader.types.ts';
import { setReaderPageTurnHandler } from '@/features/reader/services/ReaderControls.ts';
import { isContinuousReadingMode } from '@/features/reader/settings/ReaderSettings.utils.tsx';
import { useReaderPageTurnGestures } from '@/features/reader/viewer/hooks/useReaderPageTurnGestures.ts';
import { useReaderPageTurnMotion } from '@/features/reader/viewer/hooks/useReaderPageTurnMotion.ts';
import type {
    PageTurnPhase,
    StepOutcome,
    StepOutcomeContext,
    TurnStep,
} from '@/features/reader/viewer/pager/ReaderPageTurn.utils.ts';
import { resolveStepOutcome } from '@/features/reader/viewer/pager/ReaderPageTurn.utils.ts';

interface UseReaderPageTurnOptions {
    scrollElementRef: MutableRefObject<HTMLDivElement | null>;
    currentPageIndex: number;
    pages: ReaderStatePages['pages'];
    readingDirection: ReadingDirection;
    readingMode: ReadingMode;
    transitionPageMode: ReaderTransitionPageMode;
    hasPreviousChapter: boolean;
    hasNextChapter: boolean;
    shouldShowTransitionPage: boolean;
    isEnabled: boolean;
}

interface UseReaderPageTurnResult {
    isActive: boolean;
    shouldSuppressClick: boolean;
    hasHorizontalOverflow: boolean;
}

/**
 * Coordinates paged reader page-turn state across gesture recognition,
 * animation/viewport sync, and `ReaderControls` programmatic turn requests.
 */
export const useReaderPageTurn = ({
    scrollElementRef,
    currentPageIndex,
    pages,
    readingDirection,
    readingMode,
    transitionPageMode,
    hasPreviousChapter,
    hasNextChapter,
    shouldShowTransitionPage,
    isEnabled,
}: UseReaderPageTurnOptions): UseReaderPageTurnResult => {
    const phaseRef = useRef<PageTurnPhase>('idle');
    const basePageIndexRef = useRef(currentPageIndex);
    const externalResetRef = useRef<() => void>(() => {});

    const outcomeContext = useMemo<StepOutcomeContext>(
        () => ({
            pages,
            transitionPageMode,
            hasPreviousChapter,
            hasNextChapter,
            shouldShowTransitionPage,
        }),
        [hasNextChapter, hasPreviousChapter, pages, shouldShowTransitionPage, transitionPageMode],
    );

    const handleExternalReset = useCallback(() => {
        externalResetRef.current();
    }, []);

    const getPhase = useCallback(() => phaseRef.current, []);
    const setPhase = useCallback((phase: PageTurnPhase) => {
        phaseRef.current = phase;
    }, []);
    const getBasePageIndex = useCallback(() => basePageIndexRef.current, []);
    const setBasePageIndex = useCallback((pageIndex: number) => {
        basePageIndexRef.current = pageIndex;
    }, []);

    const motion = useReaderPageTurnMotion({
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
        onExternalReset: handleExternalReset,
    });

    const {
        prefersReducedMotion,
        writeOffset,
        getSettle,
        pauseAnimation,
        commitPageWithSync,
        commitTransitionWithSync,
        startSettling,
        finishTurn,
        resetMotion,
    } = motion;

    const gestures = useReaderPageTurnGestures({
        scrollElementRef,
        readingDirection,
        readingMode,
        isEnabled,
        getPhase,
        setPhase,
        getBasePageIndex,
        outcomeContext,
        motion,
        onReset: handleExternalReset,
    });

    const { clearPendingGestures } = gestures;

    const resetTurn = useCallback(() => {
        clearPendingGestures();
        resetMotion();
    }, [clearPendingGestures, resetMotion]);

    externalResetRef.current = resetTurn;

    const beginTurn = useCallback(
        (step: TurnStep): boolean => {
            if (!isEnabled || isContinuousReadingMode(readingMode)) {
                return false;
            }
            if (phaseRef.current === 'dragging') {
                return true;
            }

            const width = scrollElementRef.current?.clientWidth ?? 0;
            const nextOffsetSign = readingDirection === ReadingDirection.LTR ? -1 : 1;
            const nextDirection = step === 'next' ? nextOffsetSign : -nextOffsetSign;

            const startOutcomeTurn = (outcome: StepOutcome, fromOffset: number) => {
                if (prefersReducedMotion || width <= 0) {
                    finishTurn(outcome);
                    return;
                }
                startSettling(outcome, nextDirection, fromOffset);
            };

            if (phaseRef.current === 'idle') {
                basePageIndexRef.current = currentPageIndex;
                const outcome = resolveStepOutcome(currentPageIndex, step, outcomeContext);
                if (!outcome) {
                    return true;
                }
                writeOffset(0);
                startOutcomeTurn(outcome, 0);
                return true;
            }

            const settle = getSettle();
            let precomputedOutcome: StepOutcome | null = null;
            if (!settle?.outcome) {
                precomputedOutcome = resolveStepOutcome(basePageIndexRef.current, step, outcomeContext);
                if (!precomputedOutcome) {
                    return true;
                }
            }

            clearPendingGestures();
            const currentOffset = pauseAnimation();

            if (settle?.outcome) {
                const pendingOutcome = settle.outcome;
                if (pendingOutcome.kind === 'boundary' && pendingOutcome.expectedTransitionMode === undefined) {
                    finishTurn(pendingOutcome);
                    return true;
                }

                const nextBasePageIndex =
                    pendingOutcome.kind === 'page' ? pendingOutcome.targetPageIndex : basePageIndexRef.current;
                const nextContext =
                    pendingOutcome.kind === 'boundary' && pendingOutcome.expectedTransitionMode !== undefined
                        ? { ...outcomeContext, transitionPageMode: pendingOutcome.expectedTransitionMode }
                        : outcomeContext;
                const nextOutcome = resolveStepOutcome(nextBasePageIndex, step, nextContext);
                if (!nextOutcome) {
                    finishTurn(pendingOutcome);
                    return true;
                }

                const commitPendingOutcome = (nextOffset: number, deactivate: boolean) => {
                    if (pendingOutcome.kind === 'page') {
                        commitPageWithSync(pendingOutcome.targetPageIndex, nextOffset, deactivate);
                        return;
                    }
                    if (pendingOutcome.expectedTransitionMode !== undefined) {
                        commitTransitionWithSync(
                            pendingOutcome.step,
                            pendingOutcome.expectedTransitionMode,
                            nextOffset,
                            deactivate,
                        );
                    }
                };

                if (prefersReducedMotion || width <= 0) {
                    if (pendingOutcome.kind === 'boundary' || nextOutcome.kind === 'boundary') {
                        commitPendingOutcome(0, true);
                    }
                    finishTurn(nextOutcome);
                    return true;
                }

                const rawRemappedOffset = currentOffset - settle.direction * width;
                const remappedOffset = Math.abs(rawRemappedOffset) <= width ? rawRemappedOffset : 0;

                commitPendingOutcome(remappedOffset, false);
                startOutcomeTurn(nextOutcome, remappedOffset);
                return true;
            }

            if (precomputedOutcome) {
                startOutcomeTurn(precomputedOutcome, currentOffset);
            }
            return true;
        },
        [
            clearPendingGestures,
            commitPageWithSync,
            commitTransitionWithSync,
            currentPageIndex,
            finishTurn,
            getSettle,
            isEnabled,
            outcomeContext,
            pauseAnimation,
            prefersReducedMotion,
            readingDirection,
            readingMode,
            scrollElementRef,
            startSettling,
            writeOffset,
        ],
    );

    useEffect(() => {
        basePageIndexRef.current = currentPageIndex;
        resetTurn();
    }, [readingDirection, readingMode, pages, resetTurn]);

    useEffect(() => {
        setReaderPageTurnHandler(isEnabled ? beginTurn : undefined);
        return () => setReaderPageTurnHandler(undefined);
    }, [beginTurn, isEnabled]);

    return {
        isActive: motion.isActive,
        shouldSuppressClick: gestures.shouldSuppressClick,
        hasHorizontalOverflow: motion.hasHorizontalOverflow,
    };
};
