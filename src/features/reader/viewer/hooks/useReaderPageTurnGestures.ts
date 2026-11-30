/*
 * Copyright (C) Contributors to the Suwayomi project
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { MutableRefObject } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReadingDirection, ReadingMode } from '@/features/reader/Reader.types.ts';
import { isContinuousReadingMode } from '@/features/reader/settings/ReaderSettings.utils.tsx';
import type { UseReaderPageTurnMotionResult } from '@/features/reader/viewer/hooks/useReaderPageTurnMotion.ts';
import type {
    DirectionalAllowance,
    PageTurnPhase,
    PointerState,
    StepOutcomeContext,
} from '@/features/reader/viewer/pager/ReaderPageTurn.utils.ts';
import {
    clampOffset,
    DRAG_START_DISTANCE,
    getDirectionalAllowance,
    getHorizontalWheelDelta,
    getStepForOffset,
    getWheelTurnDistance,
    isDirectionAllowed,
    isInteractiveTarget,
    resolvePointerCommitDirection,
    resolveStepOutcome,
    WHEEL_END_DELAY_MS,
} from '@/features/reader/viewer/pager/ReaderPageTurn.utils.ts';

interface UseReaderPageTurnGesturesOptions {
    scrollElementRef: MutableRefObject<HTMLDivElement | null>;
    readingDirection: ReadingDirection;
    readingMode: ReadingMode;
    isEnabled: boolean;
    getPhase: () => PageTurnPhase;
    setPhase: (phase: PageTurnPhase) => void;
    getBasePageIndex: () => number;
    outcomeContext: StepOutcomeContext;
    motion: UseReaderPageTurnMotionResult;
    onReset: () => void;
}

export interface UseReaderPageTurnGesturesResult {
    shouldSuppressClick: boolean;
    clearPendingGestures: () => void;
}

/**
 * Recognizes pointer drag/hold gestures, horizontal wheel input, and click
 * suppression after drags, delegating animations to the motion controller.
 */
export const useReaderPageTurnGestures = ({
    scrollElementRef,
    readingDirection,
    readingMode,
    isEnabled,
    getPhase,
    setPhase,
    getBasePageIndex,
    outcomeContext,
    motion,
    onReset,
}: UseReaderPageTurnGesturesOptions): UseReaderPageTurnGesturesResult => {
    const [shouldSuppressClick, setShouldSuppressClick] = useState(false);

    const pointerRef = useRef<PointerState | undefined>(undefined);
    const wheelAllowRef = useRef<DirectionalAllowance>({ allowLeft: true, allowRight: true });
    const wheelEndTimeoutRef = useRef<number | undefined>(undefined);
    const suppressClickRef = useRef(false);
    const suppressClickTimeoutRef = useRef<number | undefined>(undefined);

    const {
        prefersReducedMotion,
        getOffset,
        setVirtualOffset,
        setActive,
        writeOffset,
        isCommitSettling,
        pauseAnimation,
        startSettling,
    } = motion;

    const latestRef = useRef({
        readingDirection,
        getPhase,
        setPhase,
        getBasePageIndex,
        outcomeContext,
        prefersReducedMotion,
        getOffset,
        setVirtualOffset,
        setActive,
        writeOffset,
        isCommitSettling,
        pauseAnimation,
        startSettling,
        onReset,
    });
    latestRef.current = {
        readingDirection,
        getPhase,
        setPhase,
        getBasePageIndex,
        outcomeContext,
        prefersReducedMotion,
        getOffset,
        setVirtualOffset,
        setActive,
        writeOffset,
        isCommitSettling,
        pauseAnimation,
        startSettling,
        onReset,
    };

    const clearWheelTimeout = useCallback(() => {
        if (wheelEndTimeoutRef.current !== undefined) {
            window.clearTimeout(wheelEndTimeoutRef.current);
            wheelEndTimeoutRef.current = undefined;
        }
    }, []);

    const startClickSuppression = useCallback(() => {
        suppressClickRef.current = true;
        if (suppressClickTimeoutRef.current !== undefined) {
            window.clearTimeout(suppressClickTimeoutRef.current);
            suppressClickTimeoutRef.current = undefined;
        }
        setShouldSuppressClick(true);
    }, []);

    const scheduleClearClickSuppression = useCallback(() => {
        if (suppressClickTimeoutRef.current !== undefined) {
            window.clearTimeout(suppressClickTimeoutRef.current);
        }
        suppressClickTimeoutRef.current = window.setTimeout(() => {
            suppressClickRef.current = false;
            setShouldSuppressClick(false);
            suppressClickTimeoutRef.current = undefined;
        }, 0);
    }, []);

    const clearPendingGestures = useCallback(() => {
        clearWheelTimeout();
        if (pointerRef.current || suppressClickRef.current) {
            scheduleClearClickSuppression();
        }
        pointerRef.current = undefined;
    }, [clearWheelTimeout, scheduleClearClickSuppression]);

    useEffect(
        () => () => {
            clearWheelTimeout();
            if (suppressClickTimeoutRef.current !== undefined) {
                window.clearTimeout(suppressClickTimeoutRef.current);
                suppressClickTimeoutRef.current = undefined;
            }
        },
        [clearWheelTimeout],
    );

    useEffect(() => {
        const element = scrollElementRef.current;
        if (!element || !isEnabled || isContinuousReadingMode(readingMode)) {
            return undefined;
        }

        const applyDragOffset = (rawOffset: number, allowance: DirectionalAllowance) => {
            const { writeOffset: writeLatestOffset } = latestRef.current;
            if (rawOffset === 0 || !isDirectionAllowed(rawOffset, allowance)) {
                writeLatestOffset(0);
                return;
            }
            writeLatestOffset(clampOffset(rawOffset, element.clientWidth));
        };

        const commitDirectionTurn = (direction: number): boolean => {
            if (direction === 0) {
                return false;
            }
            const {
                getBasePageIndex: getLatestBasePageIndex,
                readingDirection: latestReadingDirection,
                outcomeContext: latestOutcomeContext,
                startSettling: startLatestSettling,
            } = latestRef.current;
            const outcome = resolveStepOutcome(
                getLatestBasePageIndex(),
                getStepForOffset(direction, latestReadingDirection),
                latestOutcomeContext,
            );
            if (!outcome) {
                return false;
            }
            clearWheelTimeout();
            startLatestSettling(outcome, direction);
            return true;
        };

        const cancelActivePointer = () => {
            const pointer = pointerRef.current;
            if (!pointer) {
                return;
            }
            pointerRef.current = undefined;
            if (element.hasPointerCapture(pointer.id)) {
                element.releasePointerCapture(pointer.id);
            }
            const {
                getPhase: getLatestPhase,
                setPhase: setLatestPhase,
                startSettling: startLatestSettling,
            } = latestRef.current;
            const phase = getLatestPhase();
            if (!pointer.isDragging) {
                if (phase === 'armed') {
                    setLatestPhase('idle');
                }
                return;
            }
            if (phase === 'dragging') {
                scheduleClearClickSuppression();
                startLatestSettling(null, 0);
            }
        };

        const handlePointerDown = (event: PointerEvent) => {
            if (
                !event.isPrimary ||
                (event.pointerType === 'mouse' && event.button !== 0) ||
                isInteractiveTarget(event.target)
            ) {
                return;
            }

            const { getPhase: getLatestPhase, setPhase: setLatestPhase } = latestRef.current;
            const phase = getLatestPhase();
            if (phase === 'dragging' || pointerRef.current) {
                return;
            }

            if (phase === 'idle') {
                setLatestPhase('armed');
            }
            pointerRef.current = {
                id: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                startTime: event.timeStamp,
                dragBaseOffset: 0,
                fromPaused: false,
                isDragging: false,
                allowLeft: false,
                allowRight: false,
            };
        };

        const handlePointerMove = (event: PointerEvent) => {
            const pointer = pointerRef.current;
            if (!pointer || pointer.id !== event.pointerId) {
                return;
            }
            if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
                cancelActivePointer();
                return;
            }

            const {
                getPhase: getLatestPhase,
                setPhase: setLatestPhase,
                getBasePageIndex: getLatestBasePageIndex,
                readingDirection: latestReadingDirection,
                outcomeContext: latestOutcomeContext,
                pauseAnimation: pauseLatestAnimation,
                getOffset: getLatestOffset,
                setActive: setLatestActive,
                prefersReducedMotion: latestPrefersReducedMotion,
            } = latestRef.current;
            const dx = event.clientX - pointer.startX;
            const dy = event.clientY - pointer.startY;

            if (!pointer.isDragging) {
                const allowance = getDirectionalAllowance(
                    element,
                    getLatestBasePageIndex(),
                    latestReadingDirection,
                    latestOutcomeContext,
                );

                const currentPhase = getLatestPhase();
                const currentOffset =
                    currentPhase === 'settling' || currentPhase === 'wheeling' ? getLatestOffset() : 0;
                const canStartDirection =
                    isDirectionAllowed(dx, allowance) ||
                    (currentOffset !== 0 && Math.sign(dx) !== Math.sign(currentOffset));

                if (!canStartDirection) {
                    pointer.startX = event.clientX;
                    pointer.startY = event.clientY;
                    pointer.startTime = event.timeStamp;
                    return;
                }
                if (Math.abs(dx) < DRAG_START_DISTANCE || Math.abs(dy) > Math.abs(dx)) {
                    return;
                }

                if (currentPhase === 'settling' || currentPhase === 'wheeling') {
                    clearWheelTimeout();
                    const pausedOffset = pauseLatestAnimation();
                    pointer.dragBaseOffset = pausedOffset;
                    pointer.fromPaused = true;
                    pointer.allowLeft = pausedOffset > 0 || allowance.allowLeft;
                    pointer.allowRight = pausedOffset < 0 || allowance.allowRight;
                } else {
                    pointer.allowLeft = allowance.allowLeft;
                    pointer.allowRight = allowance.allowRight;
                }

                pointer.isDragging = true;
                setLatestPhase('dragging');
                startClickSuppression();
                setLatestActive(true);
                try {
                    element.setPointerCapture(event.pointerId);
                } catch {
                    // Ignore capture errors for synthetic/unattached pointers
                }
            }

            if (getLatestPhase() !== 'dragging') {
                return;
            }

            event.preventDefault();
            if (!latestPrefersReducedMotion) {
                applyDragOffset(pointer.dragBaseOffset + dx, pointer);
            }
        };

        const handlePointerEnd = (event: PointerEvent) => {
            const pointer = pointerRef.current;
            if (!pointer || pointer.id !== event.pointerId) {
                return;
            }
            pointerRef.current = undefined;

            const {
                getPhase: getLatestPhase,
                setPhase: setLatestPhase,
                startSettling: startLatestSettling,
                prefersReducedMotion: latestPrefersReducedMotion,
                getOffset: getLatestOffset,
            } = latestRef.current;
            const phase = getLatestPhase();
            if (!pointer.isDragging) {
                if (phase === 'armed') {
                    setLatestPhase('idle');
                }
                return;
            }
            if (phase !== 'dragging') {
                return;
            }

            scheduleClearClickSuppression();
            if (element.hasPointerCapture(event.pointerId)) {
                element.releasePointerCapture(event.pointerId);
            }
            event.preventDefault();

            if (event.type === 'pointercancel' || event.type === 'lostpointercapture') {
                startLatestSettling(null, 0);
                return;
            }

            const dragDelta = event.clientX - pointer.startX;
            const width = element.clientWidth;
            const currentOffset = latestPrefersReducedMotion ? pointer.dragBaseOffset + dragDelta : getLatestOffset();
            const candidateDirection = resolvePointerCommitDirection({
                dragDelta,
                dragDuration: event.timeStamp - pointer.startTime,
                width,
                currentOffset,
                fromPaused: pointer.fromPaused,
            });

            if (isDirectionAllowed(candidateDirection, pointer) && commitDirectionTurn(candidateDirection)) {
                return;
            }
            startLatestSettling(null, 0);
        };

        const handleClickCapture = (event: MouseEvent) => {
            if (!suppressClickRef.current) {
                return;
            }
            suppressClickRef.current = false;
            event.preventDefault();
            event.stopPropagation();
        };

        const handleWheel = (event: WheelEvent) => {
            const horizontalDelta = getHorizontalWheelDelta(event);
            const {
                getPhase: getLatestPhase,
                setPhase: setLatestPhase,
                isCommitSettling: isLatestCommitSettling,
                pauseAnimation: pauseLatestAnimation,
                getBasePageIndex: getLatestBasePageIndex,
                readingDirection: latestReadingDirection,
                outcomeContext: latestOutcomeContext,
                setActive: setLatestActive,
                getOffset: getLatestOffset,
                writeOffset: writeLatestOffset,
                prefersReducedMotion: latestPrefersReducedMotion,
                setVirtualOffset: setLatestVirtualOffset,
            } = latestRef.current;
            const phase = getLatestPhase();
            if (horizontalDelta === 0 || phase === 'dragging') {
                return;
            }

            if (phase === 'settling' && isLatestCommitSettling()) {
                return;
            }

            if (phase !== 'wheeling') {
                const allowance = getDirectionalAllowance(
                    element,
                    getLatestBasePageIndex(),
                    latestReadingDirection,
                    latestOutcomeContext,
                );
                if (!isDirectionAllowed(-horizontalDelta, allowance)) {
                    return;
                }
                if (phase === 'settling') {
                    pauseLatestAnimation();
                }
                wheelAllowRef.current = allowance;
            }

            event.preventDefault();
            setLatestPhase('wheeling');
            setLatestActive(true);

            const rawOffset = getLatestOffset() - horizontalDelta;
            const allowance = wheelAllowRef.current;
            if (!isDirectionAllowed(rawOffset, allowance)) {
                clearWheelTimeout();
                writeLatestOffset(0);
                setLatestPhase('idle');
                setLatestActive(false);
                return;
            }

            if (!latestPrefersReducedMotion) {
                applyDragOffset(rawOffset, allowance);
            } else {
                setLatestVirtualOffset(rawOffset);
            }

            const width = element.clientWidth;
            const wheelThreshold = getWheelTurnDistance(width);
            if (Math.abs(getLatestOffset()) >= wheelThreshold && commitDirectionTurn(Math.sign(getLatestOffset()))) {
                return;
            }

            clearWheelTimeout();
            wheelEndTimeoutRef.current = window.setTimeout(() => {
                if (latestRef.current.getPhase() !== 'wheeling') {
                    return;
                }
                if (
                    Math.abs(latestRef.current.getOffset()) >= wheelThreshold &&
                    commitDirectionTurn(Math.sign(latestRef.current.getOffset()))
                ) {
                    return;
                }
                latestRef.current.startSettling(null, 0);
            }, WHEEL_END_DELAY_MS);
        };

        const handleDocumentPointerLeave = () => {
            if (pointerRef.current && !pointerRef.current.isDragging) {
                cancelActivePointer();
            }
        };

        element.addEventListener('pointerdown', handlePointerDown);
        element.addEventListener('pointermove', handlePointerMove, { passive: false });
        element.addEventListener('lostpointercapture', handlePointerEnd, { passive: false });
        element.addEventListener('click', handleClickCapture, true);
        element.addEventListener('wheel', handleWheel, { passive: false });
        window.addEventListener('pointerup', handlePointerEnd, { passive: false });
        window.addEventListener('pointercancel', handlePointerEnd, { passive: false });
        window.addEventListener('blur', cancelActivePointer);
        window.addEventListener('contextmenu', cancelActivePointer);
        document.documentElement.addEventListener('pointerleave', handleDocumentPointerLeave);

        return () => {
            element.removeEventListener('pointerdown', handlePointerDown);
            element.removeEventListener('pointermove', handlePointerMove);
            element.removeEventListener('lostpointercapture', handlePointerEnd);
            element.removeEventListener('click', handleClickCapture, true);
            element.removeEventListener('wheel', handleWheel);
            window.removeEventListener('pointerup', handlePointerEnd);
            window.removeEventListener('pointercancel', handlePointerEnd);
            window.removeEventListener('blur', cancelActivePointer);
            window.removeEventListener('contextmenu', cancelActivePointer);
            document.documentElement.removeEventListener('pointerleave', handleDocumentPointerLeave);
            latestRef.current.onReset();
        };
    }, [
        clearWheelTimeout,
        isEnabled,
        readingMode,
        scheduleClearClickSuppression,
        scrollElementRef,
        startClickSuppression,
    ]);

    return {
        shouldSuppressClick,
        clearPendingGestures,
    };
};
