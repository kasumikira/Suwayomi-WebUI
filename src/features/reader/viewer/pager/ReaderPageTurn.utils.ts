/*
 * Copyright (C) Contributors to the Suwayomi project
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { ReaderStatePages } from '@/features/reader/Reader.types.ts';
import { ReaderTransitionPageMode, ReadingDirection } from '@/features/reader/Reader.types.ts';
import { getNextPageIndex, getPage } from '@/features/reader/overlay/progress-bar/ReaderProgressBar.utils.tsx';

export const DRAG_START_DISTANCE = 8;
export const SHORT_FLICK_MAX_DURATION_MS = 300;
export const SHORT_FLICK_MIN_DISTANCE = 30;
export const LONG_DRAG_WIDTH_RATIO = 0.5;
export const WHEEL_TURN_DISTANCE_RATIO = 0.2;
export const WHEEL_TURN_MIN_DISTANCE = 48;
export const WHEEL_TURN_MAX_DISTANCE = 120;
export const PAGE_TURN_ANIMATION_MS = 180;
export const MIN_ANIMATION_MS = 90;
export const WHEEL_END_DELAY_MS = 100;
const EDGE_SCROLL_EPSILON = 2;

export type PageTurnPhase = 'idle' | 'armed' | 'dragging' | 'wheeling' | 'settling';
export type TurnStep = 'previous' | 'next';

export type StepOutcome =
    | { kind: 'page'; targetPageIndex: number }
    | { kind: 'boundary'; step: TurnStep; expectedTransitionMode?: ReaderTransitionPageMode };

export interface PointerState {
    id: number;
    startX: number;
    startY: number;
    startTime: number;
    dragBaseOffset: number;
    fromPaused: boolean;
    isDragging: boolean;
    allowLeft: boolean;
    allowRight: boolean;
}

export interface SettleState {
    fromOffset: number;
    toOffset: number;
    startTime: number | null;
    duration: number;
    outcome: StepOutcome | null;
    direction: number;
}

export type PendingSyncTarget =
    | { kind: 'page'; pagesIndex: number }
    | { kind: 'transition'; mode: ReaderTransitionPageMode };

export interface PendingOffsetSync {
    target: PendingSyncTarget;
    nextOffset: number;
    deactivate: boolean;
}

export interface DirectionalAllowance {
    allowLeft: boolean;
    allowRight: boolean;
}

export interface StepOutcomeContext {
    pages: ReaderStatePages['pages'];
    transitionPageMode: ReaderTransitionPageMode;
    hasPreviousChapter: boolean;
    hasNextChapter: boolean;
    shouldShowTransitionPage: boolean;
}

export const easeOutCubic = (t: number): number => 1 - (1 - t) ** 3;

export const clampOffset = (offset: number, width: number): number => {
    const maxOffset = Math.max(width, WHEEL_TURN_MAX_DISTANCE);
    return Math.max(-maxOffset, Math.min(maxOffset, offset));
};

export const getWheelTurnDistance = (width: number): number =>
    Math.max(WHEEL_TURN_MIN_DISTANCE, Math.min(WHEEL_TURN_MAX_DISTANCE, width * WHEEL_TURN_DISTANCE_RATIO));

export const getAnimationDuration = (distance: number, width: number): number => {
    const ratio = width > 0 ? distance / width : 1;
    return Math.round(
        Math.max(MIN_ANIMATION_MS, Math.min(PAGE_TURN_ANIMATION_MS, PAGE_TURN_ANIMATION_MS * Math.sqrt(ratio))),
    );
};

export const getStepForOffset = (offset: number, readingDirection: ReadingDirection): TurnStep => {
    const nextOffsetSign = readingDirection === ReadingDirection.LTR ? -1 : 1;
    return Math.sign(offset) === nextOffsetSign ? 'next' : 'previous';
};

const getHorizontalScrollBounds = (element: HTMLElement): { isAtLeftEdge: boolean; isAtRightEdge: boolean } => {
    const maxScroll = element.scrollWidth - element.clientWidth;
    if (maxScroll <= 1) {
        return { isAtLeftEdge: true, isAtRightEdge: true };
    }

    const style = getComputedStyle(element);
    const isRTLDirection = style.direction === 'rtl';
    const isFlexDirectionReversed = style.flexDirection === 'row-reverse';
    const isReversed = isRTLDirection !== isFlexDirectionReversed;

    if (isReversed) {
        return {
            isAtLeftEdge: element.scrollLeft <= -(maxScroll - EDGE_SCROLL_EPSILON),
            isAtRightEdge: element.scrollLeft >= -EDGE_SCROLL_EPSILON,
        };
    }

    return {
        isAtLeftEdge: element.scrollLeft <= EDGE_SCROLL_EPSILON,
        isAtRightEdge: element.scrollLeft >= maxScroll - EDGE_SCROLL_EPSILON,
    };
};

/**
 * Resolves whether a logical turn step moves to an in-chapter page, crosses a
 * chapter/transition-page boundary, or is locked (`null`) at the manga's ends.
 */
export const resolveStepOutcome = (
    basePageIndex: number,
    step: TurnStep,
    { pages, transitionPageMode, hasPreviousChapter, hasNextChapter, shouldShowTransitionPage }: StepOutcomeContext,
): StepOutcome | null => {
    if (transitionPageMode === ReaderTransitionPageMode.PREVIOUS) {
        if (step === 'next') {
            return { kind: 'boundary', step: 'next', expectedTransitionMode: ReaderTransitionPageMode.NONE };
        }
        return hasPreviousChapter ? { kind: 'boundary', step: 'previous' } : null;
    }

    if (transitionPageMode === ReaderTransitionPageMode.NEXT) {
        if (step === 'previous') {
            return {
                kind: 'boundary',
                step: 'previous',
                expectedTransitionMode: ReaderTransitionPageMode.NONE,
            };
        }
        return hasNextChapter ? { kind: 'boundary', step: 'next' } : null;
    }

    const basePagesIndex = getPage(basePageIndex, pages).pagesIndex;
    const targetPageIndex = getNextPageIndex(step, basePagesIndex, pages);
    if (getPage(targetPageIndex, pages).pagesIndex !== basePagesIndex) {
        return { kind: 'page', targetPageIndex };
    }

    if (step === 'previous') {
        const opensTransitionPage = shouldShowTransitionPage || !hasPreviousChapter;
        return {
            kind: 'boundary',
            step: 'previous',
            expectedTransitionMode: opensTransitionPage ? ReaderTransitionPageMode.PREVIOUS : undefined,
        };
    }

    const opensTransitionPage = shouldShowTransitionPage || !hasNextChapter;
    return {
        kind: 'boundary',
        step: 'next',
        expectedTransitionMode: opensTransitionPage ? ReaderTransitionPageMode.NEXT : undefined,
    };
};

export const getDirectionalAllowance = (
    element: HTMLElement,
    basePageIndex: number,
    readingDirection: ReadingDirection,
    context: StepOutcomeContext,
): DirectionalAllowance => {
    const bounds = getHorizontalScrollBounds(element);
    return {
        allowLeft:
            bounds.isAtLeftEdge &&
            resolveStepOutcome(basePageIndex, getStepForOffset(1, readingDirection), context) !== null,
        allowRight:
            bounds.isAtRightEdge &&
            resolveStepOutcome(basePageIndex, getStepForOffset(-1, readingDirection), context) !== null,
    };
};

export const isDirectionAllowed = (direction: number, { allowLeft, allowRight }: DirectionalAllowance): boolean =>
    (direction > 0 && allowLeft) || (direction < 0 && allowRight);

export const resolvePointerCommitDirection = ({
    dragDelta,
    dragDuration,
    width,
    currentOffset,
    fromPaused,
}: {
    dragDelta: number;
    dragDuration: number;
    width: number;
    currentOffset: number;
    fromPaused: boolean;
}): number => {
    const isShortFlick = dragDuration <= SHORT_FLICK_MAX_DURATION_MS && Math.abs(dragDelta) > SHORT_FLICK_MIN_DISTANCE;
    if (isShortFlick) {
        const flickDirection = Math.sign(dragDelta);
        const isCancellingMidTurn =
            fromPaused &&
            currentOffset !== 0 &&
            flickDirection !== Math.sign(currentOffset) &&
            Math.abs(dragDelta) <= Math.abs(currentOffset);
        return isCancellingMidTurn ? 0 : flickDirection;
    }

    const isLongDrag = width > 0 && Math.abs(currentOffset) > width * LONG_DRAG_WIDTH_RATIO;
    return isLongDrag ? Math.sign(currentOffset) : 0;
};

export const isInteractiveTarget = (eventTarget: EventTarget | null): boolean =>
    eventTarget instanceof Element && !!eventTarget.closest('button, a, input, textarea, select, [role="button"]');

export const getHorizontalWheelDelta = (event: WheelEvent): number => {
    if (event.ctrlKey) {
        return 0;
    }
    const deltaX = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaX * 16 : event.deltaX;
    const deltaY = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY;
    if (Math.abs(deltaX) >= Math.abs(deltaY)) {
        return deltaX;
    }
    return event.shiftKey ? deltaY : 0;
};
