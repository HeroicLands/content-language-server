/*
 * This file is part of HeroicLands.
 * Copyright (c) 2026-2027 Tom Rodriguez ("Toasty") — <toasty@heroiclands.org>
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const bin = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../bin/heroiclands-content-language-server.mjs",
);
const usage =
    "Usage: heroiclands-content-language-server [--stdio | --print-index-path | --rebuild-index]";

let project: string;
let cache: string;
let env: NodeJS.ProcessEnv;

beforeAll(() => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "heroiclands-cli-"));
    project = path.join(base, "project");
    cache = path.join(base, "cache");
    fs.mkdirSync(path.join(project, "assets/content"), { recursive: true });
    fs.mkdirSync(cache);
    fs.writeFileSync(
        path.join(project, "package-build.config.yaml"),
        "contentPackage: test\npackageKind: documentation\n",
    );
    fs.writeFileSync(
        path.join(project, "package.json"),
        JSON.stringify({ name: "test", version: "1.0.0", homepage: "https://example.org" }),
    );
    fs.writeFileSync(
        path.join(project, "assets/content/Alpha.md"),
        "---\ntype: lore\nshortcode: alpha\nname:\n  full: Alpha\n---\nBody.\n",
    );
    env = {
        ...process.env,
        XDG_CACHE_HOME: cache,
        LOCALAPPDATA: cache,
        HOME: cache,
    };
});

afterAll(() => {
    fs.rmSync(path.dirname(project), { recursive: true, force: true });
});

function frame(message: object): string {
    const body = JSON.stringify(message);
    return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
}

/** Run the server with the given arguments through initialize, shutdown and exit. */
function serve(args: string[]): Promise<{ code: number | null; messages: any[] }> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [bin, ...args], { cwd: project, env });
        const chunks: Buffer[] = [];
        child.stdout.on("data", (chunk) => chunks.push(chunk));
        child.on("error", reject);
        const timer = setTimeout(() => child.kill(), 20000);
        child.on("close", (code) => {
            clearTimeout(timer);
            const text = Buffer.concat(chunks).toString("utf8");
            const messages = [
                ...text.matchAll(/Content-Length: \d+\r\n\r\n(\{.*?\})(?=Content-Length|$)/gs),
            ].map((match) => JSON.parse(match[1]));
            resolve({ code, messages });
        });
        child.stdin.end(
            frame({ jsonrpc: "2.0", id: 1, method: "initialize", params: { capabilities: {} } }) +
                frame({ jsonrpc: "2.0", id: 2, method: "shutdown" }) +
                frame({ jsonrpc: "2.0", method: "exit" }),
        );
    });
}

function run(args: string[]) {
    return spawnSync(process.execPath, [bin, ...args], {
        cwd: project,
        env,
        encoding: "utf8",
        timeout: 20000,
    });
}

describe("command-line arguments", () => {
    for (const args of [[], ["--stdio"]]) {
        it(`runs the language server for ${args.length ? args.join(" ") : "no arguments"}`, async () => {
            const { code, messages } = await serve(args);
            expect(code).toBe(0);
            const initialize = messages.find((message) => message.id === 1);
            expect(initialize.result.capabilities).toBeTypeOf("object");
            expect(initialize.error).toBeUndefined();
            expect(messages.find((message) => message.id === 2)?.error).toBeUndefined();
        });
    }

    it("prints the index path for --print-index-path", () => {
        const result = run(["--print-index-path"]);
        expect(result.status).toBe(0);
        expect(result.stdout.trim()).toMatch(/metadata\.jsonl$/);
    });

    it("rebuilds the index for --rebuild-index", () => {
        const result = run(["--rebuild-index"]);
        expect(result.status).toBe(0);
        expect(fs.existsSync(result.stdout.trim())).toBe(true);
    });

    for (const args of [
        ["--stdio", "--rebuild-index"],
        ["--stdio", "--print-index-path"],
        ["--node-ipc"],
        ["--socket=1"],
        ["--bogus"],
    ]) {
        it(`rejects ${args.join(" ")} with the usage line`, () => {
            const result = run(args);
            expect(result.status).toBe(2);
            expect(result.stderr.trim()).toBe(usage);
            expect(result.stdout).toBe("");
        });
    }
});
