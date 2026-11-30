/*
 * Copyright (C) Contributors to the Suwayomi project
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { Dispatch, SetStateAction } from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReaderPageSpreadState, ReaderStatePages } from '@/features/reader/Reader.types.ts';
import { ReadingMode } from '@/features/reader/Reader.types.ts';
import { isPageOfOutdatedPageLoadStates } from '@/features/reader/viewer/pager/ReaderPager.utils.tsx';
import { analyzeReaderPage } from '@/features/reader/Reader.utils.ts';
import { defaultPromiseErrorHandler } from '@/lib/DefaultPromiseErrorHandler.ts';

type AnalysisStatus = 'pending' | 'done' | 'failed';

interface PageAnalysisSession {
    signal: AbortSignal;
    colors: Map<string, AnalysisStatus>;
    spreads: Map<string, AnalysisStatus>;
}

/**
 * Runs spread detection and border color extraction once per loaded page within
 * the open chapter session, decoupled from page component mount/unmount cycles.
 */
export const useReaderProcessLoadedPages = ({
    arePagesFetched,
    pagesFromResponse,
    pageLoadStates,
    readingMode,
    setPagesToSpreadState,
    setPageBackgroundColors,
}: {
    arePagesFetched: boolean;
    pagesFromResponse: string[] | undefined;
    pageLoadStates: ReaderStatePages['pageLoadStates'];
    readingMode: ReadingMode;
    setPagesToSpreadState: Dispatch<SetStateAction<ReaderPageSpreadState[]>>;
    setPageBackgroundColors: ReaderStatePages['setPageBackgroundColor'];
}): ((index: number, url: string) => void) => {
    const [retryTick, setRetryTick] = useState(0);
    const sessionRef = useRef<PageAnalysisSession | null>(null);
    const isDoublePageMode = readingMode === ReadingMode.DOUBLE_PAGE;

    useLayoutEffect(() => {
        if (!arePagesFetched) {
            return undefined;
        }

        const controller = new AbortController();
        sessionRef.current = { signal: controller.signal, colors: new Map(), spreads: new Map() };
        return () => {
            sessionRef.current = null;
            controller.abort();
        };
    }, [arePagesFetched, pagesFromResponse]);

    useLayoutEffect(() => {
        const session = sessionRef.current;
        if (!isDoublePageMode && session) {
            session.spreads = new Map();
        }
    }, [isDoublePageMode]);

    const retryPageAnalysis = useCallback((index: number, url: string) => {
        const session = sessionRef.current;
        if (!session) {
            return;
        }

        const { colors, spreads } = session;
        const key = `${index}:${url}`;
        const retryColor = colors.get(key) === 'failed';
        const retrySpread = spreads.get(key) === 'failed';
        if (retryColor) {
            colors.delete(key);
        }
        if (retrySpread) {
            spreads.delete(key);
        }
        if (retryColor || retrySpread) {
            setRetryTick((count) => count + 1);
        }
    }, []);

    useEffect(() => {
        const session = sessionRef.current;
        if (!session) {
            return;
        }

        const { signal, colors, spreads } = session;

        pageLoadStates.forEach(({ url, loaded }, index) => {
            if (!loaded || !url) {
                return;
            }

            const key = `${index}:${url}`;
            const needsColor = !colors.has(key);
            const needsSpread = isDoublePageMode && !spreads.has(key);

            if (!needsColor && !needsSpread) {
                return;
            }

            if (needsColor) {
                colors.set(key, 'pending');
            }
            if (needsSpread) {
                spreads.set(key, 'pending');
            }

            const commitSpreadResult = (isSpread: boolean) => {
                if (signal.aborted || session.spreads !== spreads) {
                    return;
                }

                spreads.set(key, 'done');

                if (!isSpread) {
                    return;
                }

                setPagesToSpreadState((prevState) => {
                    const pageSpreadState = prevState[index];
                    if (pageSpreadState?.url !== url || pageSpreadState.isSpread) {
                        return prevState;
                    }

                    return prevState.toSpliced(index, 1, { url, isSpread });
                });
            };

            analyzeReaderPage({
                url,
                readingMode,
                needsColor,
                signal,
                onSpreadResolved: needsSpread ? commitSpreadResult : undefined,
            })
                .then((color) => {
                    if (signal.aborted || !needsColor) {
                        return;
                    }

                    colors.set(key, 'done');
                    if (color) {
                        setPageBackgroundColors((prevState) => {
                            const pageBackgroundColor = prevState[index];
                            if (isPageOfOutdatedPageLoadStates(url, pageBackgroundColor) || pageBackgroundColor.color) {
                                return prevState;
                            }

                            return prevState.toSpliced(index, 1, { url, color });
                        });
                    }
                })
                .catch((error) => {
                    if (signal.aborted) {
                        return;
                    }
                    if (needsColor) {
                        colors.set(key, 'failed');
                    }
                    if (needsSpread && spreads.get(key) === 'pending') {
                        spreads.set(key, 'failed');
                    }
                    if (!(error instanceof DOMException && error.name === 'AbortError')) {
                        defaultPromiseErrorHandler('useReaderProcessLoadedPages')(error);
                    }
                });
        });
    }, [
        arePagesFetched,
        pagesFromResponse,
        pageLoadStates,
        readingMode,
        isDoublePageMode,
        retryTick,
        setPagesToSpreadState,
        setPageBackgroundColors,
    ]);

    return retryPageAnalysis;
};
