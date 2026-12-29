/*
 * This file is part of HeroicLands.
 * Copyright (c) 2026-2027 Tom Rodriguez ("Toasty") — <toasty@heroiclands.org>
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
    ContentWorkspace,
    respond,
    runLanguageServer,
} from "../engine/content-language-server.mjs";
import { generatorVersion } from "../engine/content-language-index.mjs";
import { readCanonicalKey } from "@heroiclands/package-build/engine/address";
import { AddressLink, publishAddresses } from "@heroiclands/package-build/engine/address-values";

let root: string;
let workspace: ContentWorkspace;
let foreignDirectories: string[];

function note(file: string, text: string): string {
    const full = path.join(root, "assets/content", file);
    fs.writeFileSync(full, text);
    return pathToFileURL(full).href;
}

function index(records: object[]): void {
    indexFor(workspace, records);
}

/**
 * Write a fixture record in the published index's form. Fixtures state each
 * canonical Address as text and each anchor's kind where it is not `prose`;
 * package-build's own publisher writes the Address objects.
 */
function published(record: any): object {
    const canonical = record.address?.canonical;
    if (typeof canonical !== "string") return record;
    const tuple = readCanonicalKey(canonical);
    return {
        ...record,
        address: { ...record.address, canonical: publishAddresses(tuple) },
        ...(record.anchors ?
            {
                anchors: record.anchors.map((anchor: any) => {
                    const kind = anchor.kind ?? "prose";
                    return {
                        ...anchor,
                        kind,
                        link: publishAddresses(new AddressLink(tuple, anchor.slug, kind)),
                    };
                }),
            }
        :   {}),
    };
}

function indexFor(project: ContentWorkspace, records: object[]): void {
    writeIndex(
        project,
        records.map((record) => JSON.stringify(published(record))).join("\n") + "\n",
    );
}

/** Write index lines exactly as given, with a manifest that accepts them. */
function writeIndex(project: ContentWorkspace, text: string): void {
    fs.mkdirSync(project.cacheDirectory, { recursive: true });
    fs.writeFileSync(project.indexFile, text);
    fs.writeFileSync(
        path.join(project.cacheDirectory, "metadata.json"),
        JSON.stringify({
            package: project.config.contentPackage,
            generatorVersion,
            sha256: crypto.createHash("sha256").update(text).digest("hex"),
        }),
    );
    project.started = true;
    project.indexState = "";
}

const alpha = {
    package: "test",
    type: "lore",
    shortcode: "alpha",
    name: { full: "Ályra", en: ["First Light"] },
    nameAscii: "Alyra",
    formsAscii: { en: ["First Light"] },
    tags: ["myth"],
    address: { slug: "lore-alpha", canonical: "test-note-lore-alpha" },
    anchors: [{ slug: "history", line: 7, name: "History" }],
    file: { path: "Alpha.md" },
};

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "heroiclands-lsp-"));
    foreignDirectories = [];
    fs.mkdirSync(path.join(root, "assets/content"), { recursive: true });
    fs.mkdirSync(path.join(root, "build/content-index"), { recursive: true });
    workspace = new ContentWorkspace(
        {
            rootDir: root,
            contentPackage: "test",
            packs: [],
            skipDirectories: [],
            paths: {
                content: path.join(root, "assets/content"),
                assets: path.join(root, "assets"),
                contentIndex: path.join(root, "build/content-index"),
            },
        } as any,
        { cacheBase: path.join(root, "cache") },
    );
});

afterEach(() => {
    workspace.close();
    vi.useRealTimers();
    fs.rmSync(root, { recursive: true, force: true });
    for (const directory of foreignDirectories)
        fs.rmSync(directory, { recursive: true, force: true });
});

function savedLore(file: string, shortcode: string, name: string): string {
    return note(
        file,
        `---\ntype: lore\nshortcode: ${shortcode}\nname:\n  full: ${name}\n---\nBody.\n`,
    );
}

function foreignProject(contentPackage = "other") {
    const directory = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "heroiclands-foreign-")),
    );
    foreignDirectories.push(directory);
    fs.mkdirSync(path.join(directory, "assets/content"), { recursive: true });
    const config = {
        rootDir: directory,
        contentPackage,
        packs: [],
        skipDirectories: [],
        paths: {
            content: path.join(directory, "assets/content"),
            assets: path.join(directory, "assets"),
            contentIndex: path.join(directory, "build/content-index"),
        },
    };
    workspace.loadProjectConfig = (selected: string) => {
        if (selected !== directory) throw new Error("No content configuration at " + selected);
        return config;
    };
    const save = (file: string, text: string) => {
        const full = path.join(config.paths.content, file);
        fs.writeFileSync(full, text);
        return pathToFileURL(full).href;
    };
    return { directory, config, save };
}

describe("content language server", () => {
    it("locates broken body links and embeds while leaving valid, incomplete, and fenced text quiet", () => {
        const text =
            "😀 [[lore-missing|Lost]] [[lore-alpha#absent|Section]] [[lore-alpha#history|OK]]\n" +
            "![[lore-alpha|Portrait]] ![[image-camel|Camel]] [[unfinished\n" +
            "```md\n[[lore-missing|Code]]\n```\n[[lore-missing|Again]]\n";
        const source = note("Source.md", text);
        index([
            alpha,
            { ...alpha, address: { canonical: "test-none-lore-alpha" } },
            {
                package: "test",
                type: "image",
                shortcode: "camel",
                address: { canonical: "test-none-image-camel" },
                asset: { path: "images/camel.webp" },
            },
        ]);
        const found = workspace.diagnostics(source);
        expect(found).toHaveLength(4);
        expect(found.map((item) => item.range.start)).toEqual([
            { line: 0, character: 5 },
            { line: 0, character: 27 },
            { line: 1, character: 3 },
            { line: 5, character: 2 },
        ]);
        expect(found.map((item) => item.message)).toEqual([
            expect.stringContaining("lore-missing"),
            expect.stringContaining("#absent"),
            expect.stringContaining("only an `icon`, an `image` or an `audio`"),
            expect.stringContaining("lore-missing"),
        ]);
    });

    it("checks declared frontmatter address values and map keys", () => {
        const source = note(
            "Source.md",
            "---\nshortcode: source\ntype: affiliation\ndata:\n  relations:\n    lore-missing: friendly\n---\n",
        );
        index([alpha]);
        const found = workspace.diagnostics(source);
        expect(found).toHaveLength(1);
        expect(found[0].range.start).toEqual({ line: 5, character: 4 });
    });

    it("checks declared frontmatter asset values with the none default", () => {
        const source = note(
            "Source.md",
            "---\nshortcode: source\ntype: being\ndata:\n  icon: missing\n---\n",
        );
        index([alpha]);
        const found = workspace.diagnostics(source);
        expect(found).toHaveLength(1);
        expect(found[0].range).toEqual({
            start: { line: 4, character: 8 },
            end: { line: 4, character: 15 },
        });
    });

    it("distinguishes undeclared foreign content from an unavailable declared index", () => {
        const foreign = foreignProject();
        const source = note("Source.md", "[[other-note-lore-alpha|Foreign]]\n");
        index([alpha]);
        workspace.configureForeignRoots([foreign.directory]);
        const remote = workspace.foreignWorkspace(foreign.directory);
        indexFor(remote, [
            { ...alpha, package: "other", address: { canonical: "other-note-lore-alpha" } },
        ]);
        expect(workspace.diagnostics(source)[0].message).toContain(
            "not a declared content dependency",
        );
        workspace.config.relationships = { requires: [{ id: "other" }] } as any;
        expect(workspace.diagnostics(source)).toEqual([]);
        workspace.configureForeignRoots([]);
        const unavailable = workspace.diagnostics(source);
        expect(unavailable).toHaveLength(1);
        expect(unavailable[0].severity).toBe(2);
        expect(unavailable[0].message).toContain("unavailable");
    });

    it("publishes debounced diagnostics from unsaved edits and clears them on close", () => {
        vi.useFakeTimers();
        const source = note("Source.md", "[[lore-alpha|OK]]\n");
        index([alpha]);
        const published: { uri: string; diagnostics: any[] }[] = [];
        workspace.onDiagnostics = (uri, diagnostics) => published.push({ uri, diagnostics });
        respond(workspace, {
            method: "textDocument/didOpen",
            params: { textDocument: { uri: source, text: "[[lore-alpha|OK]]\n" } },
        });
        respond(workspace, {
            method: "textDocument/didChange",
            params: {
                textDocument: { uri: source },
                contentChanges: [{ text: "[[lore-missing|Lost]]\n" }],
            },
        });
        vi.advanceTimersByTime(299);
        expect(published).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(published[0].diagnostics).toHaveLength(1);
        respond(workspace, {
            method: "textDocument/didClose",
            params: { textDocument: { uri: source } },
        });
        expect(published.at(-1)).toEqual({ uri: source, diagnostics: [] });
    });

    it("rechecks open notes when a saved index refreshes", () => {
        vi.useFakeTimers();
        const source = note("Source.md", "[[lore-alpha|Known]]\n");
        index([alpha]);
        const published: any[][] = [];
        workspace.onDiagnostics = (_uri, diagnostics) => published.push(diagnostics);
        respond(workspace, {
            method: "textDocument/didOpen",
            params: { textDocument: { uri: source, text: "[[lore-alpha|Known]]\n" } },
        });
        vi.advanceTimersByTime(300);
        expect(published.at(-1)).toEqual([]);
        index([]);
        workspace.refresh();
        vi.advanceTimersByTime(300);
        expect(published.at(-1)).toHaveLength(1);
    });

    it("uses note for wikilinks and none for embedded asset completion", () => {
        const source = note("Source.md", "[[camel");
        index([
            {
                ...alpha,
                type: "macro",
                shortcode: "camel",
                name: { full: "Camel Macro" },
                address: { slug: "macro-camel", canonical: "test-note-macro-camel" },
            },
            {
                ...alpha,
                type: "macro",
                shortcode: "camel",
                name: { full: "Camel Macro" },
                address: { slug: "macro-camel", canonical: "test-none-macro-camel" },
            },
            {
                package: "test",
                type: "image",
                shortcode: "camel",
                name: { full: "Camel Portrait" },
                address: { canonical: "test-none-image-camel" },
                asset: { path: "images/camel.webp" },
            },
        ]);
        const links = respond(workspace, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 0, character: 7 } },
        }) as any[];
        expect(
            links.find((item) => item.detail.includes("test-note-macro-camel"))?.textEdit.newText,
        ).toBe("macro-camel");
        expect(
            links.find((item) => item.detail.includes("test-none-macro-camel"))?.textEdit.newText,
        ).toBe("none-macro-camel");
        respond(workspace, {
            method: "textDocument/didChange",
            params: { textDocument: { uri: source }, contentChanges: [{ text: "![[camel" }] },
        });
        const embeds = respond(workspace, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 0, character: 8 } },
        }) as any[];
        expect(embeds.map((item) => item.textEdit.newText)).toEqual(["camel"]);
        expect(embeds[0].detail).toContain("test-none-image-camel");
    });

    it("resolves link and embed targets with their own defaults and counts each once", () => {
        const text = "[[macro-camel|note]] [[none-macro-camel|sheet]]\n![[image-camel|picture]]\n";
        const source = note("Source.md", text);
        index([
            {
                ...alpha,
                type: "macro",
                shortcode: "camel",
                address: { canonical: "test-note-macro-camel" },
            },
            {
                ...alpha,
                type: "macro",
                shortcode: "camel",
                address: { canonical: "test-none-macro-camel" },
            },
            {
                package: "test",
                type: "image",
                shortcode: "camel",
                address: { canonical: "test-none-image-camel" },
                asset: { path: "images/camel.webp" },
            },
        ]);
        workspace.requireIndex();
        expect(workspace.resolve("note-macro-camel")?.address.canonical).toBe(
            "test-note-macro-camel",
        );
        expect(workspace.resolve("none-macro-camel")?.address.canonical).toBe(
            "test-none-macro-camel",
        );
        const found = workspace.referencesInText(text, fileURLToPath(source));
        expect(found.map((entry) => entry.record.address.canonical)).toEqual([
            "test-note-macro-camel",
            "test-none-macro-camel",
            "test-none-image-camel",
        ]);
    });

    it("completes an art field against the systemless asset", () => {
        const source = note(
            "Source.md",
            "---\ntype: being\nshortcode: source\ndata:\n  icon: cam\n---\n",
        );
        index([
            {
                package: "test",
                type: "icon",
                shortcode: "camel",
                name: { full: "Camel Icon" },
                address: { canonical: "test-none-icon-camel" },
                asset: { path: "icons/camel.webp" },
            },
        ]);
        const items = respond(workspace, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 4, character: 11 } },
        }) as any[];
        expect(items.map((item) => item.textEdit.newText)).toEqual(["camel"]);
    });

    it("completes middle-of-name matches with the shortest unambiguous Address", () => {
        const source = note("Source.md", "See [[camel");
        const localBeing = {
            ...alpha,
            package: "test",
            type: "being",
            shortcode: "bctrncml",
            name: { full: "Xerathian Bactrian Camel" },
            nameAscii: "Xerathian Bactrian Camel",
            address: { slug: "being-bctrncml", canonical: "test-sohl-being-bctrncml" },
            file: { path: "Camel.md" },
        };
        index([
            localBeing,
            {
                ...localBeing,
                type: "being",
                address: { slug: "being-bctrncml", canonical: "test-note-being-bctrncml" },
            },
            {
                ...alpha,
                shortcode: "triceritops",
                name: { full: "Bicamelan Triceritops" },
                nameAscii: "Bicamelan Triceritops",
                address: { slug: "lore-triceritops", canonical: "test-note-lore-triceritops" },
                file: { path: "Triceritops.md" },
            },
        ]);
        const foreign = foreignProject("sohl");
        indexFor(workspace.foreignWorkspace(foreign.directory), [
            {
                ...localBeing,
                package: "sohl",
                name: { full: "Bactrian Camel" },
                nameAscii: "Bactrian Camel",
                address: { slug: "being-bctrncml", canonical: "sohl-sohl-being-bctrncml" },
            },
        ]);
        workspace.configureForeignRoots([foreign.directory]);
        const items = respond(workspace, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 0, character: 11 } },
        }) as any[];
        expect(items.some((item) => item.label.startsWith("Bicamelan Triceritops"))).toBe(true);
        expect(items.some((item) => item.label.startsWith("Bactrian Camel"))).toBe(true);
        expect(items.some((item) => item.label.startsWith("Xerathian Bactrian Camel"))).toBe(true);
        expect(
            items.find((item) => item.detail.includes("test-sohl-being-bctrncml"))?.textEdit,
        ).toMatchObject({ newText: "sohl-being-bctrncml" });
        expect(
            items.find((item) => item.detail.includes("sohl-sohl-being-bctrncml"))?.textEdit,
        ).toMatchObject({ newText: "sohl-sohl-being-bctrncml" });
        expect(
            items.filter((item) => item.detail.includes("test-note-being-bctrncml")),
        ).toHaveLength(1);
        expect(items.every((item) => item.filterText === "camel")).toBe(true);
        expect(items.every((item) => item.textEdit.range.start.character === 6)).toBe(true);
    });

    it("completes an indexed title derived from a language and both forms of alias", () => {
        const uri = note(
            "Harbor.md",
            "---\ntype: lore\nshortcode: harbor\nname:\n  fr: {full: Port du Nord, aliases: [Port Bleu]}\n  en: {aliases: [North Harbor]}\n---\nBody.\n",
        );
        const result = respond(workspace, { method: "initialize" });
        expect(result?.capabilities.documentSymbolProvider).toBe(true);
        const address = "test-note-lore-harbor";
        expect(workspace.byAddress.get(address)).toMatchObject({
            nameFullDerived: true,
            name: { full: "Port du Nord" },
        });
        expect(
            respond(workspace, {
                method: "textDocument/documentSymbol",
                params: { textDocument: { uri } },
            }),
        ).toMatchObject([{ name: "Port du Nord" }]);
        const source = pathToFileURL(path.join(root, "assets/content/Source.md")).href;
        for (const [query, display, exact] of [
            ["harb", "Port du Nord", false],
            ["Port du Nord", "Port du Nord", true],
            ["Port Bleu", "Port Bleu", true],
            ["North Harbor", "North Harbor", true],
        ] as const) {
            respond(workspace, {
                method: "textDocument/didChange",
                params: { textDocument: { uri: source }, contentChanges: [{ text: `[[${query}` }] },
            });
            const items = respond(workspace, {
                method: "textDocument/completion",
                params: {
                    textDocument: { uri: source },
                    position: { line: 0, character: query.length + 2 },
                },
            });
            expect(items).toMatchObject([
                {
                    label: "Port du Nord — test-note-lore-harbor",
                    data: { address, display, exact },
                    textEdit: { newText: "lore-harbor" },
                },
            ]);
            expect(workspace.symbols(`name:${query}`)).toMatchObject([
                { name: "Port du Nord", location: { uri } },
            ]);
        }
    });

    it("uses the open note's exact Address for its outline and never guesses from its forms", () => {
        const uri = savedLore("Alpha.md", "alpha", "First");
        index([
            { ...alpha, nameFullDerived: true },
            {
                ...alpha,
                name: { full: "Wrong system" },
                address: { canonical: "test-none-lore-alpha" },
            },
            {
                ...alpha,
                type: "place",
                name: { full: "The hill" },
                address: { canonical: "test-note-place-alpha" },
            },
        ]);
        const outline = (text: string) => {
            respond(workspace, {
                method: "textDocument/didChange",
                params: { textDocument: { uri }, contentChanges: [{ text }] },
            });
            return respond(workspace, {
                method: "textDocument/documentSymbol",
                params: { textDocument: { uri } },
            });
        };
        const text =
            "---\r\ntype: lore\r\nshortcode: alpha\r\nname: {fr: {full: Unsaved}}\r\n---\r\nBody.";
        expect(outline(text)).toEqual([
            {
                name: "Ályra",
                kind: 1,
                range: { start: { line: 0, character: 0 }, end: { line: 5, character: 5 } },
                selectionRange: {
                    start: { line: 2, character: 11 },
                    end: { line: 2, character: 16 },
                },
            },
        ]);
        expect(outline(text.replace("lore", "place"))).toMatchObject([{ name: "The hill" }]);
        expect(outline(text.replace("alpha", "newnote"))).toMatchObject([{ name: "newnote" }]);
        expect(outline(text.replace("fr: {full: Unsaved}", "full: Written"))).toMatchObject([
            { name: "Written" },
        ]);
        expect(outline("---\ntype: lore\nshortcode: [alpha\n---\n")).toEqual([]);
        expect(outline("Body only.")).toEqual([]);
    });

    it("shows the shortcode for a new unsaved file with no index", () => {
        const uri = pathToFileURL(path.join(root, "assets/content/New.md")).href;
        respond(workspace, {
            method: "textDocument/didOpen",
            params: {
                textDocument: {
                    uri,
                    text: "---\ntype: lore\nshortcode: newnote\nname: {fr: [Port]}\n---\n",
                },
            },
        });
        expect(
            respond(workspace, {
                method: "textDocument/documentSymbol",
                params: { textDocument: { uri } },
            }),
        ).toMatchObject([{ name: "newnote" }]);
    });

    it("reads the title from the package that owns a foreign buffer", () => {
        const foreign = foreignProject();
        const uri = foreign.save("Alpha.md", "---\ntype: lore\nshortcode: alpha\n---\nBody.");
        workspace.configureForeignRoots([foreign.directory]);
        index([alpha]);
        indexFor(workspace.foreignWorkspace(foreign.directory), [
            {
                ...alpha,
                package: "other",
                name: { full: "Foreign title" },
                address: { canonical: "other-note-lore-alpha" },
            },
        ]);
        expect(
            respond(workspace, {
                method: "textDocument/documentSymbol",
                params: { textDocument: { uri } },
            }),
        ).toMatchObject([{ name: "Foreign title" }]);
    });

    it("marks exact names and alternate names for editor display while retaining target identity", () => {
        const source = note("Source.md", "[[First Light");
        index([
            alpha,
            {
                ...alpha,
                package: "test",
                shortcode: "beta",
                name: { full: "Another Light", en: ["First Light"] },
                address: { slug: "lore-beta", canonical: "test-note-lore-beta" },
                file: { path: "Beta.md" },
            },
        ]);
        const complete = (query: string) => {
            respond(workspace, {
                method: "textDocument/didChange",
                params: {
                    textDocument: { uri: source },
                    contentChanges: [{ text: `[[${query}` }],
                },
            });
            return respond(workspace, {
                method: "textDocument/completion",
                params: {
                    textDocument: { uri: source },
                    position: { line: 0, character: query.length + 2 },
                },
            }) as any[];
        };
        expect(complete("First Light").map((item) => item.data)).toEqual([
            { address: "test-note-lore-alpha", display: "First Light", exact: true },
            { address: "test-note-lore-beta", display: "First Light", exact: true },
        ]);
        expect(complete("Alyra")[0].data).toEqual({
            address: "test-note-lore-alpha",
            display: "Ályra",
            exact: true,
        });
        expect(complete("Light").map((item) => item.data)).toEqual([
            { address: "test-note-lore-alpha", display: "Ályra", exact: false },
            { address: "test-note-lore-beta", display: "Another Light", exact: false },
        ]);
    });

    it("completes an empty link and a qualified Address without editing a closed link", () => {
        const source = note("Source.md", "[[");
        index([alpha, alpha]);
        const empty = respond(workspace, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 0, character: 2 } },
        }) as any[];
        expect(empty).toHaveLength(1);
        respond(workspace, {
            method: "textDocument/didChange",
            params: {
                textDocument: { uri: source },
                contentChanges: [{ text: "[[test-note-lore-al" }],
            },
        });
        const qualified = respond(workspace, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 0, character: 19 } },
        }) as any[];
        expect(qualified).toHaveLength(1);
        expect(qualified[0].textEdit.newText).toBe("lore-alpha");
        respond(workspace, {
            method: "textDocument/didChange",
            params: {
                textDocument: { uri: source },
                contentChanges: [{ text: "[[lore-alpha|Ályra]]" }],
            },
        });
        expect(
            respond(workspace, {
                method: "textDocument/completion",
                params: { textDocument: { uri: source }, position: { line: 0, character: 6 } },
            }),
        ).toEqual([]);
    });

    it("completes inside editor-paired wikilinks without replacing the closing brackets", () => {
        const source = note("Source.md", "[[]]");
        index([alpha]);
        const empty = respond(workspace, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 0, character: 2 } },
        }) as any[];
        expect(empty).toHaveLength(1);
        expect(empty[0].textEdit).toMatchObject({
            range: {
                start: { line: 0, character: 2 },
                end: { line: 0, character: 2 },
            },
            newText: "lore-alpha",
        });
        respond(workspace, {
            method: "textDocument/didChange",
            params: {
                textDocument: { uri: source },
                contentChanges: [{ text: "[[light]]" }],
            },
        });
        const named = respond(workspace, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 0, character: 7 } },
        }) as any[];
        expect(named).toHaveLength(1);
        expect(named[0].textEdit.range.end.character).toBe(7);
        expect(named[0].textEdit.newText).toBe("lore-alpha");
        respond(workspace, {
            method: "textDocument/didChange",
            params: {
                textDocument: { uri: source },
                contentChanges: [{ text: "[[lore-alpha#his]]" }],
            },
        });
        const anchors = respond(workspace, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 0, character: 16 } },
        }) as any[];
        expect(anchors).toHaveLength(1);
        expect(anchors[0].textEdit).toMatchObject({
            range: {
                start: { line: 0, character: 13 },
                end: { line: 0, character: 16 },
            },
            newText: "history",
        });
    });

    it("does not load foreign indexes for completion in ordinary prose", () => {
        const source = note("Source.md", "Plain prose.\n");
        index([alpha]);
        const missing = path.join(root, "missing-project");
        const status: string[] = [];
        workspace.onStatus = (message: string | null) => {
            if (message) status.push(message);
        };
        workspace.configureForeignRoots([missing]);
        expect(
            respond(workspace, {
                method: "textDocument/completion",
                params: { textDocument: { uri: source }, position: { line: 0, character: 5 } },
            }),
        ).toEqual([]);
        expect(status).toEqual([]);
    });

    it("completes aliases and anchors with exact UTF-16 edits", () => {
        const source = note("Source.md", "🐪 [[light");
        index([alpha]);
        const named = respond(workspace, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 0, character: 10 } },
        }) as any[];
        expect(named).toHaveLength(1);
        expect(named[0].textEdit).toEqual({
            range: {
                start: { line: 0, character: 5 },
                end: { line: 0, character: 10 },
            },
            newText: "lore-alpha",
        });
        respond(workspace, {
            method: "textDocument/didChange",
            params: {
                textDocument: { uri: source },
                contentChanges: [{ text: "See [[lore-alpha#his" }],
            },
        });
        const anchors = respond(workspace, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 0, character: 20 } },
        }) as any[];
        expect(anchors).toHaveLength(1);
        expect(anchors[0].textEdit).toMatchObject({ newText: "history" });
    });

    it("completes declared frontmatter Address values from indexed records", () => {
        const text =
            "---\ntype: place\nshortcode: route\ndata:\n  routes:\n    - to: cam\n---\nBody.\n";
        const source = note("Route.md", text);
        index([
            {
                ...alpha,
                type: "place",
                shortcode: "camel",
                name: { full: "Camel Crossing" },
                nameAscii: "Camel Crossing",
                address: { slug: "place-camel", canonical: "test-note-place-camel" },
                file: { path: "Camel.md" },
            },
            alpha,
        ]);
        const items = respond(workspace, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 5, character: 13 } },
        }) as any[];
        expect(items).toHaveLength(1);
        expect(items[0].textEdit).toEqual({
            range: {
                start: { line: 5, character: 10 },
                end: { line: 5, character: 13 },
            },
            newText: "camel",
        });
    });

    it("completes declared Address keys while leaving their mapped values intact", () => {
        const text =
            "---\ntype: affiliation\nshortcode: source\ndata:\n  relations:\n    cam: rival\n---\n";
        const source = note("Source.md", text);
        index([
            {
                ...alpha,
                type: "affiliation",
                shortcode: "camel",
                name: { full: "Camel Guild" },
                nameAscii: "Camel Guild",
                address: {
                    slug: "affiliation-camel",
                    canonical: "test-note-affiliation-camel",
                },
            },
        ]);
        const items = respond(workspace, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 5, character: 7 } },
        }) as any[];
        expect(items).toHaveLength(1);
        expect(items[0].textEdit).toEqual({
            range: {
                start: { line: 5, character: 4 },
                end: { line: 5, character: 7 },
            },
            newText: "camel",
        });
    });

    it("searches foreign indexes only with an explicit symbol scope", () => {
        savedLore("Alpha.md", "alpha", "Shared Name");
        const foreign = foreignProject();
        const foreignUri = foreign.save(
            "Beta.md",
            "---\ntype: lore\nshortcode: beta\nname:\n  full: Shared Name\n---\n",
        );
        respond(workspace, {
            method: "initialize",
            params: { initializationOptions: { foreignRoots: [foreign.directory] } },
        });
        expect(workspace.symbols("Shared Name")).toHaveLength(1);
        const foreignWorkspace = workspace.foreignWorkspace(foreign.directory);
        expect(fs.existsSync(foreignWorkspace.indexFile)).toBe(false);
        const symbols = workspace.symbols("all:Shared Name");
        expect(symbols).toHaveLength(2);
        expect(symbols.map((symbol) => symbol.containerName)).toEqual([
            expect.stringContaining("test ·"),
            expect.stringContaining("other ·"),
        ]);
        expect(symbols[1].location.uri).toBe(foreignUri);
        expect(fs.existsSync(foreignWorkspace.indexFile)).toBe(true);
        respond(workspace, {
            method: "workspace/didChangeConfiguration",
            params: { settings: { heroiclands: { foreignRoots: [] } } },
        });
        expect(workspace.symbols("all:Shared Name")).toHaveLength(1);
    });

    it("opens foreign canonical notes and assets from their owning roots", () => {
        const sourceText = "See [[other-note-lore-beta|Beta]] and ![[other-none-icon-sun|Sun]].\n";
        const source = note("Source.md", sourceText);
        savedLore("Alpha.md", "alpha", "Local");
        const foreign = foreignProject();
        const target = foreign.save(
            "Beta.md",
            "---\ntype: lore\nshortcode: beta\nname:\n  full: Beta\n---\n",
        );
        const asset = path.join(foreign.directory, "assets/icons/sun.webp");
        fs.mkdirSync(path.dirname(asset), { recursive: true });
        fs.writeFileSync(asset, "image bytes");
        foreign.save("Icon.md", "---\ntype: icon\nshortcode: sun\n---\n");
        respond(workspace, {
            method: "initialize",
            params: { initializationOptions: { foreignRoots: [foreign.directory] } },
        });
        indexFor(workspace.foreignWorkspace(foreign.directory), [
            {
                ...alpha,
                package: "other",
                shortcode: "beta",
                name: { full: "Beta" },
                address: { slug: "lore-beta", canonical: "other-note-lore-beta" },
                file: { path: "Beta.md" },
            },
            {
                package: "other",
                type: "icon",
                shortcode: "sun",
                address: { slug: "icon-sun", canonical: "other-none-icon-sun" },
                asset: { path: "icons/sun.webp" },
            },
        ]);
        expect(workspace.definition(source, { line: 0, character: 16 })?.uri).toBe(target);
        expect(
            workspace.definition(source, {
                line: 0,
                character: sourceText.indexOf("other-none-icon-sun") + 5,
            })?.uri,
        ).toBe(pathToFileURL(asset).href);
    });

    it("uses the citing package for a bare Address across configured projects", () => {
        const source = note("Source.md", "See [[lore-alpha|Shared]].\n");
        savedLore("Alpha.md", "alpha", "Local");
        const foreign = foreignProject();
        foreign.save(
            "Alpha.md",
            "---\ntype: lore\nshortcode: alpha\nname:\n  full: Foreign\n---\n",
        );
        respond(workspace, {
            method: "initialize",
            params: { initializationOptions: { foreignRoots: [foreign.directory] } },
        });
        index([alpha]);
        indexFor(workspace.foreignWorkspace(foreign.directory), [
            {
                ...alpha,
                package: "other",
                file: { path: "Alpha.md" },
                address: {
                    slug: "lore-alpha",
                    canonical: "other-note-lore-alpha",
                },
            },
        ]);
        const result = workspace.definition(source, { line: 0, character: 10 });
        expect(result?.uri).toContain(root);
    });

    it("finds foreign body and indexed frontmatter references with saved ranges", () => {
        const target = note("Guild.md", "---\ntype: place\nshortcode: guild\n---\n");
        const foreign = foreignProject();
        const source = foreign.save(
            "Route.md",
            "---\ntype: place\nshortcode: route\ndata:\n  routes:\n    - to: test-note-place-guild\n---\nSee [[test-note-place-guild|Guild]].\n",
        );
        respond(workspace, {
            method: "initialize",
            params: { initializationOptions: { foreignRoots: [foreign.directory] } },
        });
        index([
            {
                ...alpha,
                type: "place",
                shortcode: "guild",
                address: { slug: "place-guild", canonical: "test-note-place-guild" },
                file: { path: "Guild.md" },
            },
        ]);
        indexFor(workspace.foreignWorkspace(foreign.directory), [
            {
                package: "other",
                type: "place",
                shortcode: "route",
                data: { routes: [{ to: "test-note-place-guild" }] },
                file: { path: "Route.md" },
            },
        ]);
        respond(workspace, {
            method: "textDocument/didOpen",
            params: {
                textDocument: {
                    uri: source,
                    text: "See [[test-note-place-guild|Unsaved]] twice.\n",
                },
            },
        });
        const results = workspace.references(target, { line: 2, character: 14 });
        expect(results).toHaveLength(2);
        expect(results.every((result) => result.uri === source)).toBe(true);
        expect(results.map((result) => result.range.start.line)).toEqual([7, 5]);
    });

    it("reports a missing foreign root while preserving available results", () => {
        savedLore("Alpha.md", "alpha", "Shared Name");
        const foreign = foreignProject();
        foreign.save(
            "Beta.md",
            "---\ntype: lore\nshortcode: beta\nname:\n  full: Shared Name\n---\n",
        );
        const missing = path.join(root, "missing-project");
        const status: string[] = [];
        workspace.onStatus = (message: string | null) => {
            if (message) status.push(message);
        };
        respond(workspace, {
            method: "initialize",
            params: { initializationOptions: { foreignRoots: [missing, foreign.directory] } },
        });
        expect(workspace.symbols("all:Shared Name")).toHaveLength(2);
        expect(status.join("\n")).toContain(missing);
    });

    it("recovers a missing foreign index after a foreign note is saved", () => {
        vi.useFakeTimers();
        savedLore("Alpha.md", "alpha", "Shared Name");
        const foreign = foreignProject();
        const status: string[] = [];
        workspace.onStatus = (message: string | null) => {
            if (message) status.push(message);
        };
        respond(workspace, {
            method: "initialize",
            params: { initializationOptions: { foreignRoots: [foreign.directory] } },
        });
        expect(workspace.symbols("all:Shared Name")).toHaveLength(1);
        expect(status.join("\n")).toContain("No index is available");
        const uri = foreign.save(
            "Beta.md",
            "---\ntype: lore\nshortcode: beta\nname:\n  full: Shared Name\n---\n",
        );
        respond(workspace, { method: "textDocument/didSave", params: { textDocument: { uri } } });
        vi.advanceTimersByTime(300);
        expect(workspace.symbols("all:Shared Name")).toHaveLength(2);
    });

    it("validates a complete foreign cache on first use without rebuilding it", () => {
        savedLore("Alpha.md", "alpha", "Local");
        const foreign = foreignProject();
        foreign.save("Beta.md", "---\ntype: lore\nshortcode: beta\n---\n");
        respond(workspace, {
            method: "initialize",
            params: { initializationOptions: { foreignRoots: [foreign.directory] } },
        });
        const project = workspace.foreignWorkspace(foreign.directory);
        indexFor(project, [
            {
                ...alpha,
                package: "other",
                shortcode: "beta",
                name: { full: "Cached Foreign" },
                file: { path: "Beta.md" },
            },
        ]);
        project.started = false;
        const rebuild = vi.spyOn(project, "rebuild");
        expect(workspace.symbols("all:Cached Foreign")).toHaveLength(1);
        expect(rebuild).not.toHaveBeenCalled();
    });

    it("rebuilds an incompatible foreign cache before searching it", () => {
        savedLore("Alpha.md", "alpha", "Local");
        const foreign = foreignProject();
        foreign.save(
            "Beta.md",
            "---\ntype: lore\nshortcode: beta\nname:\n  full: Fresh Foreign\n---\n",
        );
        respond(workspace, {
            method: "initialize",
            params: { initializationOptions: { foreignRoots: [foreign.directory] } },
        });
        const project = workspace.foreignWorkspace(foreign.directory);
        indexFor(project, [
            {
                ...alpha,
                package: "other",
                name: { full: "Old Foreign" },
                file: { path: "Beta.md" },
            },
        ]);
        const manifest = path.join(project.cacheDirectory, "metadata.json");
        const metadata = JSON.parse(fs.readFileSync(manifest, "utf8"));
        metadata.generatorVersion = "0.0.0";
        fs.writeFileSync(manifest, JSON.stringify(metadata));
        project.started = false;
        expect(workspace.symbols("all:Fresh Foreign")).toHaveLength(1);
        expect(workspace.symbols("all:Old Foreign")).toHaveLength(0);
    });

    it("builds its private index from saved notes on initialization", () => {
        savedLore("Alpha.md", "alpha", "Alpha");
        const result = respond(workspace, { method: "initialize" });
        expect(result?.capabilities.workspaceSymbolProvider).toBe(true);
        expect(workspace.indexFile).not.toContain("build/content-index");
        expect(fs.existsSync(workspace.indexFile)).toBe(true);
        expect(workspace.symbols("Alpha")).toHaveLength(1);
    });

    it("regenerates stale, corrupt, and wrong-version caches before answering", () => {
        savedLore("Alpha.md", "alpha", "Fresh");
        for (const corrupt of ["stale", "corrupt", "wrong-version"]) {
            index([{ ...alpha, name: { full: "Stale" } }]);
            if (corrupt === "corrupt") fs.writeFileSync(workspace.indexFile, "partial");
            if (corrupt === "wrong-version") {
                const file = path.join(workspace.cacheDirectory, "metadata.json");
                const metadata = JSON.parse(fs.readFileSync(file, "utf8"));
                metadata.generatorVersion = "0.0.0";
                fs.writeFileSync(file, JSON.stringify(metadata));
            }
            workspace.started = false;
            respond(workspace, { method: "initialize" });
            expect(workspace.symbols("Fresh")).toHaveLength(1);
            expect(workspace.symbols("Stale")).toHaveLength(0);
        }
    });

    it("coalesces saves and reflects additions, changes, moves, and deletions", () => {
        vi.useFakeTimers();
        const first = savedLore("Alpha.md", "alpha", "First");
        respond(workspace, { method: "initialize" });
        const rebuild = vi.spyOn(workspace, "rebuild");
        savedLore("Beta.md", "beta", "Second");
        for (let i = 0; i < 3; i++) {
            respond(workspace, {
                method: "textDocument/didSave",
                params: { textDocument: { uri: first } },
            });
            vi.advanceTimersByTime(100);
        }
        expect(rebuild).not.toHaveBeenCalled();
        vi.advanceTimersByTime(300);
        expect(rebuild).toHaveBeenCalledTimes(1);
        expect(workspace.symbols("Second")).toHaveLength(1);
        fs.renameSync(
            path.join(root, "assets/content/Beta.md"),
            path.join(root, "assets/content/Gamma.md"),
        );
        fs.rmSync(path.join(root, "assets/content/Alpha.md"));
        respond(workspace, { method: "workspace/didRenameFiles" });
        vi.advanceTimersByTime(300);
        expect(workspace.symbols("First")).toHaveLength(0);
        expect(workspace.symbols("Second")[0].location.uri).toContain("Gamma.md");
    });

    it("updates indexed names, aliases, tags, shortcodes, and addresses after save", () => {
        vi.useFakeTimers();
        const target = savedLore("Alpha.md", "alpha", "First");
        const source = note("Source.md", "See [[lore-beta|Second]].\n");
        respond(workspace, { method: "initialize" });
        note(
            "Alpha.md",
            "---\ntype: lore\nshortcode: beta\nname:\n  full: Second\n  en:\n    - Other Name\ntags:\n  - myth\n---\nBody.\n",
        );
        respond(workspace, {
            method: "textDocument/didSave",
            params: { textDocument: { uri: target } },
        });
        vi.advanceTimersByTime(300);
        expect(workspace.symbols("First")).toHaveLength(0);
        expect(workspace.symbols("Second")).toHaveLength(1);
        expect(workspace.symbols("Other Name")).toHaveLength(1);
        expect(workspace.symbols("tag:myth")).toHaveLength(1);
        expect(workspace.symbols("lore-beta")).toHaveLength(1);
        expect(workspace.symbols("lore-alpha")).toHaveLength(0);
        expect(workspace.definition(source, { line: 0, character: 8 })?.uri).toBe(target);
    });

    it("keeps the last complete snapshot on failure and recovers after a save", () => {
        savedLore("Alpha.md", "alpha", "First");
        const status: string[] = [];
        workspace.onStatus = (message: string | null) => {
            if (message) status.push(message);
        };
        respond(workspace, { method: "initialize" });
        const old = fs.readFileSync(workspace.indexFile, "utf8");
        fs.rmSync(path.join(root, "assets/content/Alpha.md"));
        expect(workspace.rebuild()).toBe(false);
        expect(fs.readFileSync(workspace.indexFile, "utf8")).toBe(old);
        expect(workspace.symbols("First")).toHaveLength(1);
        expect(status.at(-1)).toContain("last complete snapshot");
        savedLore("Beta.md", "beta", "Second");
        expect(workspace.rebuild()).toBe(true);
        expect(workspace.symbols("Second")).toHaveLength(1);
        expect(workspace.symbols("First")).toHaveLength(0);
    });

    it("refuses to replace a snapshot from a newer generator", () => {
        savedLore("Alpha.md", "alpha", "First");
        respond(workspace, { method: "initialize" });
        const file = path.join(workspace.cacheDirectory, "metadata.json");
        const metadata = JSON.parse(fs.readFileSync(file, "utf8"));
        metadata.generatorVersion = "999.0.0";
        fs.writeFileSync(file, JSON.stringify(metadata));
        const old = fs.readFileSync(workspace.indexFile, "utf8");
        savedLore("Beta.md", "beta", "Second");
        const status: string[] = [];
        workspace.onStatus = (message: string | null) => {
            if (message) status.push(message);
        };
        expect(workspace.rebuild()).toBe(false);
        expect(fs.readFileSync(workspace.indexFile, "utf8")).toBe(old);
        expect(status.at(-1)).toContain("newer generator");
    });

    it("recovers the last complete pair after interrupted publication", () => {
        savedLore("Alpha.md", "alpha", "First");
        respond(workspace, { method: "initialize" });
        const manifest = path.join(workspace.cacheDirectory, "metadata.json");
        fs.copyFileSync(workspace.indexFile, `${workspace.indexFile}.previous`);
        fs.copyFileSync(manifest, `${manifest}.previous`);
        fs.writeFileSync(workspace.indexFile, "incomplete\n");
        workspace.records = [];
        workspace.indexState = "";
        expect(workspace.refresh()).toBe(true);
        expect(workspace.symbols("First")).toHaveLength(1);
    });

    it("does not read or replace the project's build index", () => {
        savedLore("Alpha.md", "alpha", "Private");
        index([{ ...alpha, name: { full: "Build Output" } }]);
        const buildFile = path.join(root, "build/content-index/test-metadata.jsonl");
        fs.writeFileSync(buildFile, "build-only\n");
        workspace.started = false;
        respond(workspace, { method: "initialize" });
        expect(workspace.symbols("Private")).toHaveLength(1);
        expect(workspace.symbols("Build Output")).toHaveLength(0);
        expect(fs.readFileSync(buildFile, "utf8")).toBe("build-only\n");
        fs.rmSync(path.join(root, "build"), { recursive: true });
        expect(workspace.symbols("Private")).toHaveLength(1);
    });

    it("searches indexed names, aliases, shortcodes, and tags once per note", () => {
        note("Alpha.md", "---\ntype: lore\nshortcode: alpha\n---\nÁlyra\n");
        index([alpha, { ...alpha, type: "lore" }]);
        expect(workspace.symbols("alyra")).toHaveLength(1);
        expect(workspace.symbols("first light")).toHaveLength(1);
        expect(workspace.symbols("lore-alpha")).toHaveLength(1);
        expect(workspace.symbols("tag:myth")).toHaveLength(1);
        expect(workspace.symbols("tag:other")).toHaveLength(0);
    });

    it("filters symbols by indexed name, shortcode, type, and package", () => {
        note("Alpha.md", "---\ntype: lore\nshortcode: alpha\n---\nÁlyra\n");
        note("Beta.md", "---\ntype: place\nshortcode: beta\n---\nCamel\n");
        index([
            alpha,
            { ...alpha, type: "lore" },
            {
                ...alpha,
                type: "place",
                shortcode: "beta",
                name: { full: "Camel Crossing", en: ["Old Ford"], vy: ["Kámel Dras"] },
                nameAscii: "Camel Crossing",
                formsAscii: { en: ["Old Ford"], vy: ["Kamel Dras"] },
                tags: [],
                address: { slug: "place-beta", canonical: "test-note-place-beta" },
                file: { path: "Beta.md" },
            },
        ]);
        expect(workspace.symbols("name:alyra")).toHaveLength(1);
        expect(workspace.symbols("name:old ford")).toHaveLength(1);
        expect(workspace.symbols("name:kamel dras")).toHaveLength(1);
        expect(workspace.symbols("name:Kámel")).toHaveLength(1);
        expect(workspace.symbols("shortcode:beta")).toHaveLength(1);
        expect(workspace.symbols("type:place")).toHaveLength(1);
        expect(workspace.symbols("package:test")).toHaveLength(2);
        expect(workspace.symbols("name:")).toEqual([]);
        expect(workspace.symbols("unknown:camel")).toEqual([]);
        expect(workspace.symbols("")).toHaveLength(2);
        expect(workspace.symbols("tag:myth")).toHaveLength(1);
    });

    it("selects configured foreign projects by package without admitting unconfigured caches", () => {
        savedLore("Alpha.md", "alpha", "Shared Name");
        const foreign = foreignProject();
        const foreignUri = foreign.save(
            "Beta.md",
            "---\ntype: lore\nshortcode: beta\nname:\n  full: Shared Name\n---\n",
        );
        respond(workspace, {
            method: "initialize",
            params: { initializationOptions: { foreignRoots: [foreign.directory] } },
        });
        const symbols = respond(workspace, {
            method: "workspace/symbol",
            params: { query: "package:other name:shared" },
        }) as any[];
        expect(symbols).toHaveLength(1);
        expect(symbols[0].location.uri).toBe(foreignUri);
        expect(symbols[0].containerName).toContain("other ·");
        expect(workspace.symbols("all:type:lore")).toHaveLength(2);
        expect(workspace.symbols("package:missing")).toEqual([]);
        respond(workspace, {
            method: "workspace/didChangeConfiguration",
            params: { settings: { heroiclands: { foreignRoots: [] } } },
        });
        expect(workspace.symbols("package:other")).toEqual([]);
    });

    it("finds indexed draft and stub notes without published addresses", () => {
        note("Stub.md", "---\ntype: lore\nshortcode: stub\n---\n");
        index([
            {
                ...alpha,
                name: { full: "Unwritten Legend" },
                address: null,
                anchors: null,
                file: { path: "Stub.md" },
            },
        ]);
        expect(workspace.symbols("unwritten")).toHaveLength(1);
    });

    it("follows an indexed anchor from an unsaved buffer", () => {
        note("Alpha.md", "One\nTwo\nThree\nFour\nFive\nSix\nHistory\n");
        const source = note("Source.md", "See [[lore-alpha#history|Ályra]].\n");
        index([alpha]);
        respond(workspace, {
            method: "textDocument/didOpen",
            params: {
                textDocument: { uri: source, text: "See [[lore-alpha#history|Ályra]] and more.\n" },
            },
        });
        expect(workspace.definition(source, { line: 0, character: 10 })?.range.start).toEqual({
            line: 6,
            character: 0,
        });
    });

    it("follows a same-note anchor", () => {
        const source = note(
            "Alpha.md",
            "See [[#history|History]].\n\nOne\nTwo\nThree\nFour\nHistory\n",
        );
        index([alpha]);
        expect(workspace.definition(source, { line: 0, character: 9 })?.range.start).toEqual({
            line: 6,
            character: 0,
        });
    });

    it("finds actual links, excluding prose and unrelated frontmatter", () => {
        const target = note("Alpha.md", "---\ntype: lore\nshortcode: alpha\n---\nÁlyra\n");
        note(
            "Source.md",
            "---\ntype: lore\nshortcode: source\n---\nSee [[lore-alpha|Ályra]]. lore-alpha is prose.\n",
        );
        index([alpha]);
        expect(workspace.references(target, { line: 2, character: 12 })).toEqual([
            expect.objectContaining({
                range: { start: { line: 4, character: 6 }, end: { line: 4, character: 16 } },
            }),
        ]);
    });

    it("counts embeds but excludes links written as code examples", () => {
        const target = note("Icon.md", "---\ntype: icon\nshortcode: sun\n---\n");
        note(
            "Source.md",
            "![[icon-sun|Sun]]\n\n```markdown\n![[icon-sun|Example]]\n[[icon-sun|Example]]\n```\n",
        );
        index([
            {
                ...alpha,
                type: "icon",
                shortcode: "sun",
                name: { full: "Sun" },
                address: { slug: "icon-sun", canonical: "test-none-icon-sun" },
                file: { path: "Icon.md" },
            },
        ]);
        expect(workspace.references(target, { line: 2, character: 13 })).toEqual([
            expect.objectContaining({
                range: { start: { line: 0, character: 3 }, end: { line: 0, character: 11 } },
            }),
        ]);
    });

    it("opens indexed assets from the asset root", () => {
        const source = note("Source.md", "![[icon-sun|Sun]]\n");
        const asset = path.join(root, "assets/icons/sun.webp");
        fs.mkdirSync(path.dirname(asset), { recursive: true });
        fs.writeFileSync(asset, "image bytes");
        index([
            {
                package: "test",
                type: "icon",
                shortcode: "sun",
                address: { canonical: "test-none-icon-sun" },
                asset: { path: "icons/sun.webp" },
            },
        ]);
        expect(workspace.definition(source, { line: 0, character: 7 })?.uri).toBe(
            pathToFileURL(asset).href,
        );
    });

    it("finds declared Address keys in frontmatter", () => {
        const target = note("Guild.md", "---\ntype: affiliation\nshortcode: guild\n---\nGuild.\n");
        note(
            "Ally.md",
            "---\ntype: affiliation\nshortcode: ally\ndata:\n  relations:\n    guild: ally\n---\nThe guild is nearby.\n",
        );
        index([
            {
                ...alpha,
                type: "affiliation",
                shortcode: "guild",
                address: { slug: "affiliation-guild", canonical: "test-note-affiliation-guild" },
                file: { path: "Guild.md" },
            },
            {
                package: "test",
                type: "affiliation",
                shortcode: "ally",
                data: { relations: { guild: "ally" } },
                file: { path: "Ally.md" },
            },
        ]);
        expect(workspace.references(target, { line: 2, character: 13 })).toEqual([
            expect.objectContaining({
                range: { start: { line: 5, character: 4 }, end: { line: 5, character: 9 } },
            }),
        ]);
    });

    it("reloads the index after a completed rebuild", () => {
        note("Alpha.md", "---\ntype: lore\nshortcode: alpha\n---\nÁlyra\n");
        index([alpha]);
        expect(workspace.symbols("alpha")).toHaveLength(1);
        index([{ ...alpha, name: { full: "Changed" } }, alpha]);
        expect(workspace.symbols("changed")).toHaveLength(1);
    });

    it("reports a missing index and a save recovery action", () => {
        expect(() => workspace.symbols("alpha")).toThrow("save a note to retry");
    });

    it("accepts framed JSON-RPC requests split across input chunks", () => {
        note("Alpha.md", "---\ntype: lore\nshortcode: alpha\n---\nÁlyra\n");
        index([alpha]);
        const input = new PassThrough();
        const output = new PassThrough();
        let reply = "";
        output.on("data", (chunk) => {
            reply += chunk.toString();
        });
        runLanguageServer(input, output, workspace);
        const body = JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "workspace/symbol",
            params: { query: "Alyra" },
        });
        const frame = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
        input.write(frame.slice(0, 9));
        input.write(frame.slice(9));
        expect(reply).toContain('"id":1');
        expect(reply).toContain('"name":"Ályra"');
    });

    it("sends publishDiagnostics notifications for open notes", () => {
        vi.useFakeTimers();
        index([alpha]);
        const source = note("Source.md", "[[lore-missing|Lost]]\n");
        const input = new PassThrough();
        const output = new PassThrough();
        let reply = "";
        output.on("data", (chunk) => {
            reply += chunk.toString();
        });
        runLanguageServer(input, output, workspace);
        const body = JSON.stringify({
            jsonrpc: "2.0",
            method: "textDocument/didOpen",
            params: { textDocument: { uri: source, text: "[[lore-missing|Lost]]\n" } },
        });
        input.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
        expect(reply).not.toContain("publishDiagnostics");
        vi.advanceTimersByTime(300);
        expect(reply).toContain('"method":"textDocument/publishDiagnostics"');
        expect(reply).toContain('"severity":1');
    });
});

describe("published index records", () => {
    const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
    let thalorna: ContentWorkspace;

    function thalornaNote(file: string, text: string): string {
        const full = path.join(root, "thalorna/assets/content", file);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text);
        return pathToFileURL(full).href;
    }

    beforeEach(() => {
        fs.mkdirSync(path.join(root, "thalorna/assets/content"), { recursive: true });
        thalorna = new ContentWorkspace(
            {
                rootDir: path.join(root, "thalorna"),
                contentPackage: "thalorna",
                packs: [],
                skipDirectories: [],
                paths: {
                    content: path.join(root, "thalorna/assets/content"),
                    assets: path.join(root, "thalorna/assets"),
                    contentIndex: path.join(root, "thalorna/build/content-index"),
                },
            } as any,
            { cacheBase: path.join(root, "cache") },
        );
        writeIndex(
            thalorna,
            fs.readFileSync(path.join(fixtures, "thalorna-published.jsonl"), "utf8"),
        );
    });

    afterEach(() => thalorna.close());

    it("reads Address objects into completion, symbols and definitions", () => {
        const lines = Array.from({ length: 160 }, (_, i) => `Line ${i + 1}.`);
        const target = thalornaNote("Lore/Cultures/Khazryn.md", lines.join("\n") + "\n");
        thalorna.requireIndex();
        expect(thalorna.resolve("lore-khazrynclt")?.shortcode).toBe("khazrynclt");
        expect(thalorna.symbols("khazrynclt")).toEqual([
            expect.objectContaining({ location: expect.objectContaining({ uri: target }) }),
        ]);
        const typing = thalornaNote("Typing.md", "See [[khazryn");
        const names = respond(thalorna, {
            method: "textDocument/completion",
            params: { textDocument: { uri: typing }, position: { line: 0, character: 13 } },
        }) as any[];
        expect(names.map((item: any) => item.textEdit.newText)).toEqual(["lore-khazrynclt"]);
        expect(names[0].data.address).toBe("thalorna-note-lore-khazrynclt");
        const text = "See [[lore-khazrynclt#glossary|Glossary]].\n";
        const source = thalornaNote("Source.md", text);
        expect(
            thalorna.definition(source, { line: 0, character: text.indexOf("khazrynclt") }),
        ).toMatchObject({ uri: target, range: { start: { line: 152, character: 0 } } });
    });

    it("completes only prose anchors in a wikilink", () => {
        const source = thalornaNote("Source.md", "See [[lore-khazrynclt#");
        const anchors = respond(thalorna, {
            method: "textDocument/completion",
            params: { textDocument: { uri: source }, position: { line: 0, character: 22 } },
        }) as any[];
        expect(anchors.map((item: any) => item.textEdit.newText)).toEqual(["glossary"]);
    });

    it("reports a wikilink that names an event anchor", () => {
        const text =
            "[[lore-khazrynclt#migration|Migration]] [[lore-khazrynclt#glossary|Glossary]]\n";
        const source = thalornaNote("Source.md", text);
        thalorna.documents.set(source, text);
        const findings = thalorna.diagnostics(source);
        expect(findings).toHaveLength(1);
        expect(findings[0].range.start.character).toBe(2);
        expect(findings[0].message).toContain("names an event");
    });

    it("refuses a record whose Addresses are strings, naming the package and record", () => {
        const status: string[] = [];
        thalorna.onStatus = (message: string | null) => {
            if (message) status.push(message);
        };
        writeIndex(
            thalorna,
            fs.readFileSync(path.join(fixtures, "thalorna-string-addresses.jsonl"), "utf8"),
        );
        expect(() => thalorna.symbols("khelathuadvguide")).toThrow("No editor index");
        expect(status).toHaveLength(1);
        expect(status[0]).toContain(`${thalorna.indexFile}:1: error: `);
        expect(status[0]).toContain("thalorna");
        expect(status[0]).toContain("doc khelathuadvguide");
        expect(status[0]).toContain("address.canonical");
    });
});

describe("wikilink labels with spaces", () => {
    const labels = [
        "[[lore-alpha|the Mahanodi]]",
        "[[lore-alpha#history|a name of your own]]",
        "[[lore-alpha|Vilérian Empire]]",
        "[[lore-alpha|the clubs' tale of a scribe]]",
        "[[lore-alpha|Plain]]",
    ];
    const line = labels.join(" ") + "\n";

    function setup(text: string): string {
        const source = note("Source.md", text);
        savedLore("Alpha.md", "alpha", "Ályra");
        index([alpha]);
        return source;
    }

    it("follows a link from every character between its brackets", () => {
        const source = setup(line);
        const target = pathToFileURL(path.join(root, "assets/content/Alpha.md")).href;
        for (const label of labels) {
            const start = line.indexOf(label);
            for (let offset = start; offset <= start + label.length; offset++) {
                const found = workspace.definition(source, { line: 0, character: offset });
                expect(found, `${label} at ${offset - start}`).toBeTruthy();
                expect((found as any).uri).toBe(target);
            }
        }
        expect(
            workspace.definition(source, { line: 0, character: line.indexOf(" [[") + 0 }),
        ).toBeTruthy();
    });

    it("lands on the anchor line from the label of an anchored link", () => {
        const source = setup(line);
        const inLabel = line.indexOf("name of your");
        const found: any = workspace.definition(source, { line: 0, character: inLabel });
        expect(found.range.start.line).toBe(6);
    });

    it("finds references from a label and reports one per link", () => {
        const source = setup(line);
        const found = workspace.references(source, {
            line: 0,
            character: line.indexOf("Mahanodi"),
        });
        expect(found.map((item: any) => item.range.start.character)).toEqual(
            labels.map((label) => line.indexOf(label) + 2),
        );
    });

    it("reports a finding at the Address of a link whose label has spaces", () => {
        const text = "[[lore-missing|the Mahanodi]] [[lore-alpha#absent|a name of your own]]\n";
        const source = setup(text);
        const found = workspace.diagnostics(source);
        expect(found.map((item) => item.range.start.character)).toEqual([2, 32]);
        expect(found.map((item) => item.range.end.character)).toEqual([14, 42]);
    });

    it("follows links in list items and table cells", () => {
        const text =
            "- see [[lore-alpha|the Mahanodi]] and [[lore-alpha|Vilérian Empire]]\n" +
            "\n| Name | Link |\n| --- | --- |\n| x | [[lore-alpha\\|the clubs' tale]] |\n";
        const source = setup(text);
        for (const [needle, row] of [
            ["Mahanodi", 0],
            ["Empire", 0],
            ["clubs", 4],
        ] as const) {
            const lineText = text.split("\n")[row];
            const found: any = workspace.definition(source, {
                line: row,
                character: lineText.indexOf(needle),
            });
            expect(found?.uri, needle).toContain("Alpha.md");
        }
        expect(workspace.diagnostics(source)).toEqual([]);
    });

    it("follows an embed from its label and its options", () => {
        const text = "![[icon-sun|the bright sun]]{width=40}\n";
        const source = note("Source.md", text);
        const asset = path.join(root, "assets/icons/sun.webp");
        fs.mkdirSync(path.dirname(asset), { recursive: true });
        fs.writeFileSync(asset, "image bytes");
        index([
            {
                package: "test",
                type: "icon",
                shortcode: "sun",
                address: { canonical: "test-none-icon-sun" },
                asset: { path: "icons/sun.webp" },
            },
        ]);
        for (const needle of ["sun|", "bright", "]]", "width"]) {
            const found: any = workspace.definition(source, {
                line: 0,
                character: text.indexOf(needle) + 1,
            });
            expect(found?.uri, needle).toBe(pathToFileURL(asset).href);
        }
    });

    it("keeps frontmatter Address values and plain prose as they were", () => {
        const text =
            "---\ntype: affiliation\nshortcode: source\ndata:\n  relations:\n    lore-alpha: friendly\n---\n" +
            "Alpha is not a link here, and neither is the Mahanodi.\n";
        const source = setup(text);
        expect(
            workspace.definition(source, { line: 5, character: 6 })?.uri ??
                (workspace.definition(source, { line: 5, character: 6 }) as any),
        ).toBeTruthy();
        expect(workspace.definition(source, { line: 7, character: 46 })).toBeNull();
    });
});

describe("an editor index without artwork", () => {
    const MASTER = "assets/masters/non-ai/paintings-missing.png#sha256:" + "0".repeat(64);

    /** Declare an artwork archive and a composed recipe whose master only that archive holds. */
    function recipeWithoutMaster(): void {
        const recipes = path.join(root, "assets/image-recipes");
        fs.mkdirSync(recipes, { recursive: true });
        fs.writeFileSync(
            path.join(recipes, "harbour.yaml"),
            "# Rights: CC-BY-SA-4.0.\n" +
                "kind: composed\n" +
                "address: test-none-image-harbour\n" +
                "format: webp\n" +
                "size: { width: 400, height: 300 }\n" +
                `master: ${MASTER}\n`,
        );
        Object.assign(workspace.config, {
            images: { recipes },
            art: {
                archives: [
                    {
                        url: "https://example.invalid/art-originals.zip",
                        sha256: "1".repeat(64),
                    },
                ],
            },
        });
    }

    it("builds from the notes and reports the recipe without failing", () => {
        recipeWithoutMaster();
        savedLore("Alpha.md", "alpha", "Alpha");
        const source = note(
            "Source.md",
            "[[lore-alpha|Alpha]] [[lore-missing|Lost]] ![[image-harbour|Harbour]]\n",
        );
        const status: { message: string; type: number }[] = [];
        const log: string[] = [];
        workspace.onStatus = (message: string | null, type = 1) => {
            if (message) status.push({ message, type });
        };
        workspace.onLog = (message: string) => log.push(message);
        expect(workspace.rebuild()).toBe(true);
        expect(workspace.symbols("Alpha")).toHaveLength(1);
        expect(log).toEqual([
            expect.stringContaining("1 image recipe names a master that no project file holds"),
            expect.stringContaining("harbour.yaml: error: test-none-image-harbour"),
        ]);
        expect(status).toEqual([
            {
                type: 2,
                message: expect.stringContaining(
                    "Editor index built with 1 finding outside the notes",
                ),
            },
        ]);
        const found = workspace.diagnostics(source);
        expect(found.map((item) => [item.severity, item.range.start.character])).toEqual([
            [1, 23],
            [2, 46],
        ]);
        expect(found[0].message).toContain("lore-missing");
        expect(found[1].message).toContain(
            "the editor index has no record for it: test-none-image-harbour:",
        );
        expect(workspace.rebuild()).toBe(true);
        expect(status).toHaveLength(1);
        expect(log).toHaveLength(2);
    });

    it("logs a missing master singly when no archive is configured", () => {
        recipeWithoutMaster();
        delete (workspace.config as { art?: unknown }).art;
        savedLore("Alpha.md", "alpha", "Alpha");
        const log: string[] = [];
        workspace.onLog = (message: string) => log.push(message);
        expect(workspace.rebuild()).toBe(true);
        expect(log.some((line) => line.includes("no project file holds"))).toBe(false);
        expect(log.some((line) => line.includes("harbour.yaml"))).toBe(true);
    });

    it("rebuilds in the background and coalesces requests made meanwhile", async () => {
        savedLore("Alpha.md", "alpha", "Alpha");
        const background = new ContentWorkspace(workspace.config, {
            cacheBase: path.join(root, "cache"),
            background: true,
        });
        let changed = 0;
        background.onIndexChanged = () => {
            changed++;
        };
        background.start();
        expect(background.records).toHaveLength(0);
        background.requestRebuild();
        background.requestRebuild();
        await vi.waitFor(() => expect(background.rebuildWorker).toBeNull(), { timeout: 60000 });
        expect(changed).toBeGreaterThan(0);
        expect(background.rebuildQueued).toBe(false);
        expect(background.records.length).toBeGreaterThan(0);
        background.close();
    }, 70000);

    it("keeps the recipe findings with a cached snapshot", () => {
        recipeWithoutMaster();
        savedLore("Alpha.md", "alpha", "Alpha");
        expect(workspace.rebuild()).toBe(true);
        const reader = new ContentWorkspace(workspace.config, {
            cacheBase: path.join(root, "cache"),
        });
        reader.start(true);
        const source = note("Source.md", "![[image-harbour|Harbour]]\n");
        expect(reader.diagnostics(source)[0].severity).toBe(2);
        reader.close();
    });

    it("names the rebuild error in each unavailable-index finding and checks foreign links", () => {
        const foreign = foreignProject();
        respond(workspace, {
            method: "initialize",
            params: { initializationOptions: { foreignRoots: [foreign.directory] } },
        });
        indexFor(workspace.foreignWorkspace(foreign.directory), [
            { ...alpha, package: "other", address: { canonical: "other-note-lore-beta" } },
        ]);
        workspace.config.relationships = { requires: [{ id: "other" }] } as any;
        const source = note(
            "Source.md",
            "[[lore-alpha|Local]] [[other-note-lore-beta|Found]] [[other-note-lore-gone|Gone]]\n",
        );
        const found = workspace.diagnostics(source);
        expect(found).toHaveLength(2);
        expect(found[0].severity).toBe(2);
        expect(found[0].message).toBe(
            `Content index for test is unavailable; lore-alpha cannot be checked: ` +
                `${workspace.config.paths.content} yielded no index records`,
        );
        expect(found[1].severity).toBe(1);
        expect(found[1].message).toContain("other-note-lore-gone");
    });

    it("says no foreign root provides a declared package that is not configured", () => {
        savedLore("Alpha.md", "alpha", "Alpha");
        workspace.config.relationships = { requires: [{ id: "other" }] } as any;
        respond(workspace, { method: "initialize" });
        const source = note("Source.md", "[[other-note-lore-beta|Foreign]]\n");
        expect(workspace.diagnostics(source)[0].message).toContain(
            "no foreign root in the editor settings provides other",
        );
    });

    it("recomputes open diagnostics after a rebuild succeeds", () => {
        vi.useFakeTimers();
        const published: any[][] = [];
        workspace.onDiagnostics = (_uri: string, diagnostics: any[]) => published.push(diagnostics);
        respond(workspace, { method: "initialize" });
        const source = note("Source.md", "[[lore-alpha|Alpha]]\n");
        respond(workspace, {
            method: "textDocument/didOpen",
            params: { textDocument: { uri: source, text: "[[lore-alpha|Alpha]]\n" } },
        });
        vi.advanceTimersByTime(300);
        expect(published.at(-1)?.[0].message).toContain("unavailable");
        const target = savedLore("Alpha.md", "alpha", "Alpha");
        respond(workspace, {
            method: "textDocument/didSave",
            params: { textDocument: { uri: target } },
        });
        vi.advanceTimersByTime(600);
        expect(published.at(-1)).toEqual([]);
    });
});

describe("document links", () => {
    const alphaFile = () => pathToFileURL(path.join(root, "assets/content/Alpha.md")).href;

    /** The range a link covers: the text between `[[` and `]]` of NEEDLE on ROW. */
    function inner(text: string, row: number, needle: string) {
        const lineText = text.split("\n")[row];
        const open = lineText.indexOf(needle) + needle.indexOf("[[") + 2;
        const close = lineText.indexOf("]]", open);
        return { start: { line: row, character: open }, end: { line: row, character: close } };
    }

    function links(source: string) {
        return respond(workspace, {
            method: "textDocument/documentLink",
            params: { textDocument: { uri: source } },
        }) as any[];
    }

    it("advertises document links without a resolve step", () => {
        const result: any = respond(workspace, { method: "initialize", params: {} });
        expect(result.capabilities.documentLinkProvider).toEqual({ resolveProvider: false });
    });

    it("covers the whole text between the brackets of every link on one line", () => {
        const written = [
            "[[lore-alpha|Plain]]",
            "[[lore-alpha|the Mahanodi]]",
            "[[lore-alpha|the clubs' tale]]",
            "[[lore-alpha|Vilérian Empire]]",
            "[[lore-alpha#history|a name of your own]]",
        ];
        const text = "Ályra: " + written.join(" and ") + ".\n";
        const source = note("Source.md", text);
        savedLore("Alpha.md", "alpha", "Ályra");
        index([alpha]);
        expect(links(source)).toEqual(
            written.map((link) => ({
                range: inner(text, 0, link),
                target: alphaFile() + (link.includes("#history") ? "#L7" : ""),
                tooltip: "test-note-lore-alpha" + (link.includes("#history") ? "#history" : ""),
            })),
        );
    });

    it("links a same-note anchor to its own line", () => {
        const text = "See [[#history|History]].\n";
        const source = note("Alpha.md", text);
        index([alpha]);
        expect(links(source)).toEqual([
            expect.objectContaining({
                range: inner(text, 0, "[[#history"),
                target: alphaFile() + "#L7",
            }),
        ]);
    });

    it("covers an escaped table pipe and leaves unresolved targets without a link", () => {
        const text =
            "| Name | Link |\n| --- | --- |\n| x | [[lore-alpha\\|the clubs' tale]] |\n" +
            "\n[[lore-missing|Missing]] [[lore-alpha#absent|Absent]] [[not an address|Odd]]\n";
        const source = note("Source.md", text);
        savedLore("Alpha.md", "alpha", "Ályra");
        index([alpha]);
        expect(links(source)).toEqual([
            expect.objectContaining({
                range: inner(text, 2, "[[lore-alpha"),
                target: alphaFile(),
            }),
        ]);
        expect(text.split("\n")[2].slice(8, inner(text, 2, "[[").end.character)).toBe(
            "lore-alpha\\|the clubs' tale",
        );
    });

    it("covers an embed's text without its marker or options", () => {
        const text = "![[icon-sun|the bright sun]]{width=40}\n";
        const source = note("Source.md", text);
        const asset = path.join(root, "assets/icons/sun.webp");
        fs.mkdirSync(path.dirname(asset), { recursive: true });
        fs.writeFileSync(asset, "image bytes");
        index([
            {
                package: "test",
                type: "icon",
                shortcode: "sun",
                address: { canonical: "test-none-icon-sun" },
                asset: { path: "icons/sun.webp" },
            },
        ]);
        expect(links(source)).toEqual([
            {
                range: { start: { line: 0, character: 3 }, end: { line: 0, character: 26 } },
                target: pathToFileURL(asset).href,
                tooltip: "test-none-icon-sun",
            },
        ]);
    });

    it("links declared frontmatter Address values without their quotes", () => {
        const text =
            '---\ntype: affiliation\nshortcode: source\ndata:\n  relations:\n    "lore-alpha": friendly\n    lore-missing: hostile\n---\nBody.\n';
        const source = note("Source.md", text);
        savedLore("Alpha.md", "alpha", "Ályra");
        index([alpha]);
        expect(links(source)).toEqual([
            expect.objectContaining({
                range: { start: { line: 5, character: 5 }, end: { line: 5, character: 15 } },
                target: alphaFile(),
            }),
        ]);
    });

    it("links into a configured foreign root from an unsaved buffer", () => {
        const source = note("Source.md", "Saved.\n");
        savedLore("Alpha.md", "alpha", "Local");
        const foreign = foreignProject();
        const target = foreign.save(
            "Beta.md",
            "---\ntype: lore\nshortcode: beta\nname:\n  full: Beta\n---\n",
        );
        respond(workspace, {
            method: "initialize",
            params: { initializationOptions: { foreignRoots: [foreign.directory] } },
        });
        index([alpha]);
        indexFor(workspace.foreignWorkspace(foreign.directory), [
            {
                ...alpha,
                package: "other",
                shortcode: "beta",
                name: { full: "Beta" },
                address: { slug: "lore-beta", canonical: "other-note-lore-beta" },
                anchors: [{ slug: "roads", line: 3, name: "Roads" }],
                file: { path: "Beta.md" },
            },
        ]);
        const text =
            "See [[other-note-lore-beta#roads|the Beta roads]] and [[lore-alpha|Local]].\n";
        respond(workspace, {
            method: "textDocument/didOpen",
            params: { textDocument: { uri: source, text } },
        });
        expect(links(source)).toEqual([
            {
                range: inner(text, 0, "[[other-note"),
                target: target + "#L3",
                tooltip: "other-note-lore-beta#roads",
            },
            expect.objectContaining({ range: inner(text, 0, "[[lore-alpha"), target: alphaFile() }),
        ]);
    });
});
