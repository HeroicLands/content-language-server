#!/usr/bin/env node
/*
 * This file is part of HeroicLands.
 * Copyright (c) 2026-2027 Tom Rodriguez ("Toasty") — <toasty@heroiclands.org>
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ContentWorkspace, runLanguageServer } from "../engine/content-language-server.mjs";

const USAGE =
    "Usage: heroiclands-content-language-server [--stdio | --print-index-path | --rebuild-index]";

/**
 * Choose the mode from the command-line arguments. `--stdio` is the flag LSP
 * clients conventionally pass; the server speaks stdio either way, so it selects
 * the same mode as no argument. Any other combination is a usage error.
 */
function parseMode(args) {
    if (args.length === 0 || (args.length === 1 && args[0] === "--stdio")) return "serve";
    if (args.length === 1 && args[0] === "--print-index-path") return "print-index-path";
    if (args.length === 1 && args[0] === "--rebuild-index") return "rebuild-index";
    return undefined;
}

const mode = parseMode(process.argv.slice(2));
if (mode === "print-index-path") {
    console.log(new ContentWorkspace().indexFile);
} else if (mode === "rebuild-index") {
    const workspace = new ContentWorkspace(undefined, {
        onStatus: (status) => {
            if (status) console.error(status);
        },
        onLog: (message) => console.error(message),
    });
    if (!workspace.rebuild()) process.exitCode = 1;
    else console.log(workspace.indexFile);
} else if (mode === "serve") {
    runLanguageServer();
} else {
    console.error(USAGE);
    process.exitCode = 2;
}
