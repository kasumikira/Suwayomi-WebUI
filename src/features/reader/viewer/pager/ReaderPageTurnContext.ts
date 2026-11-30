/*
 * Copyright (C) Contributors to the Suwayomi project
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { createContext } from 'react';

export interface ReaderPageTurnContextValue {
    isActive: boolean;
    hasHorizontalOverflow: boolean;
    showPreviousChapterPreview: boolean;
    showNextChapterPreview: boolean;
}

/**
 * Whether the active paged reader should expose adjacent page-turn slots
 * while a page-turn gesture or animation is active.
 */
export const ReaderPageTurnContext = createContext<ReaderPageTurnContextValue>({
    isActive: false,
    hasHorizontalOverflow: false,
    showPreviousChapterPreview: false,
    showNextChapterPreview: false,
});
