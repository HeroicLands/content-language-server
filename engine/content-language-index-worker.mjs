/*
 * This file is part of HeroicLands.
 * Copyright (c) 2026-2027 Tom Rodriguez ("Toasty") — <toasty@heroiclands.org>
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { parentPort, workerData } from "node:worker_threads";
import { rebuildLanguageIndex } from "./content-language-index.mjs";

/** Rebuild one project's editor index off the main thread and report the outcome. */
try {
    parentPort.postMessage(rebuildLanguageIndex(workerData.config, workerData.directory));
} catch (error) {
    parentPort.postMessage({ error: error.message });
}
