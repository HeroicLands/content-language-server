/*
 * This file is part of HeroicLands.
 * Copyright (c) 2026-2027 Tom Rodriguez ("Toasty") — <toasty@heroiclands.org>
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
    indexRecordsFor,
    serializeContentIndex,
} from "@heroiclands/package-build/engine/content-index";
import {
    flattenPublishedAddresses,
    isPublishedAddress,
} from "@heroiclands/package-build/engine/address-values";
import { formatDiagnostic } from "@heroiclands/package-build/engine/diagnostics";
import packageBuild from "@heroiclands/package-build/package.json" with { type: "json" };

/** Version of the server package that generates editor index records. */
export const generatorVersion = packageBuild.version;

function defaultCacheBase() {
    if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Caches");
    if (process.platform === "win32")
        return process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    return process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache");
}

/** Keep one cache directory for each canonical project root across server versions. */
export function languageIndexDirectory(config, cacheBase = defaultCacheBase()) {
    const root = fs.realpathSync(config.rootDir ?? path.dirname(config.paths.assets));
    const hash = crypto.createHash("sha256").update(root).digest("hex");
    return path.join(cacheBase, "HeroicLands", "content-language-server", hash);
}

function checksum(text) {
    return crypto.createHash("sha256").update(text).digest("hex");
}

function compareVersions(left, right) {
    const a = left.split(".").map(Number);
    const b = right.split(".").map(Number);
    for (let i = 0; i < 3; i++) {
        if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
    }
    return 0;
}

function withProjectLock(directory, action) {
    fs.mkdirSync(directory, { recursive: true });
    const lock = path.join(directory, ".rebuild-lock");
    const deadline = Date.now() + 30000;
    while (true) {
        try {
            fs.mkdirSync(lock);
            break;
        } catch (error) {
            if (error.code !== "EEXIST") throw error;
            const stat = fs.statSync(lock, { throwIfNoEntry: false });
            if (!stat) continue;
            if (Date.now() - stat.mtimeMs > 300000) {
                fs.rmSync(lock, { recursive: true, force: true });
                continue;
            }
            if (Date.now() >= deadline)
                throw new Error(`Timed out waiting for index lock at ${lock}`);
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        }
    }
    try {
        return action();
    } finally {
        fs.rmdirSync(lock);
    }
}

/** The kinds an index anchor carries: a body anchor, or an event's `id`. */
const ANCHOR_KINDS = new Set(["prose", "event"]);

/**
 * The first field of RECORD that is not in the published index's shape, or
 * null. Every Address the index writes is `{ address, anchor, anchorKind }`,
 * and every anchor states its kind.
 */
function misshapenField(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)) return "record";
    if (record.address != null && !isPublishedAddress(record.address.canonical))
        return "address.canonical";
    if (record.documentation != null && !isPublishedAddress(record.documentation))
        return "documentation";
    if (record.anchors != null) {
        if (!Array.isArray(record.anchors)) return "anchors";
        for (const anchor of record.anchors) {
            if (!ANCHOR_KINDS.has(anchor?.kind)) return "anchors[].kind";
            if (anchor.link != null && !isPublishedAddress(anchor.link)) return "anchors[].link";
        }
    }
    return null;
}

/**
 * Read index lines written by package-build's `serializeContentIndex`.
 *
 * Each Address object becomes the text an author writes — the canonical
 * Address, with `#<anchor>` where it carries one — so a record compares
 * directly with an Address in a note. An anchor keeps its `kind`.
 *
 * @param {string} text - JSON Lines.
 * @param {string} file - The file the lines came from, for the finding.
 * @param {string} contentPackage - The package the index describes.
 * @returns {object[]} The records.
 * @throws {Error} A `file:line: error:` finding naming the package, the record
 *   and the field, when a record is not in the published shape.
 */
export function readIndexRecords(text, file, contentPackage) {
    return text
        .split("\n")
        .map((line, number) => ({ line, number: number + 1 }))
        .filter(({ line }) => line)
        .map(({ line, number }) => {
            const record = JSON.parse(line);
            const field = misshapenField(record);
            if (field) {
                const named = [record?.type, record?.shortcode].filter(Boolean).join(" ");
                throw new Error(
                    formatDiagnostic({
                        file,
                        line: number,
                        severity: "error",
                        message:
                            `the ${contentPackage} editor index is not in the shape package-build ` +
                            `${generatorVersion} publishes` +
                            (named ? ` (record ${named}, field ${field})` : ` (field ${field})`) +
                            `: an Address is an { address, anchor, anchorKind } object and an ` +
                            `anchor states its kind. Save a note in ${contentPackage} to rebuild ` +
                            `the index`,
                    }),
                );
            }
            return flattenPublishedAddresses(record);
        });
}

function readPair(indexFile, manifestFile, contentPackage) {
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    if (manifest.package !== contentPackage || manifest.generatorVersion !== generatorVersion)
        throw new Error(`Incompatible editor index at ${indexFile}`);
    const text = fs.readFileSync(indexFile, "utf8");
    if (checksum(text) !== manifest.sha256) throw new Error(`Corrupt editor index at ${indexFile}`);
    return {
        records: readIndexRecords(text, indexFile, contentPackage),
        findings: Array.isArray(manifest.findings) ? manifest.findings : [],
    };
}

/**
 * Read only a complete snapshot produced by this generator and package.
 *
 * @param {string} directory - The project's cache directory.
 * @param {string} contentPackage - The package the index describes.
 * @returns {{records: object[], findings: object[]}} The records, and the
 *   findings outside the notes that the rebuild reported without failing.
 */
export function readLanguageIndex(directory, contentPackage) {
    const indexFile = path.join(directory, "metadata.jsonl");
    const manifestFile = path.join(directory, "metadata.json");
    try {
        return readPair(indexFile, manifestFile, contentPackage);
    } catch (error) {
        try {
            return readPair(`${indexFile}.previous`, `${manifestFile}.previous`, contentPackage);
        } catch {
            throw error;
        }
    }
}

/** Whether FILE, relative to BASE when not absolute, lies inside DIRECTORY. */
function inside(directory, file, base) {
    if (typeof file !== "string" || !directory) return false;
    const relative = path.relative(path.resolve(directory), path.resolve(base, file));
    return (
        relative !== "" &&
        !path.isAbsolute(relative) &&
        relative !== ".." &&
        !relative.startsWith(".." + path.sep)
    );
}

/**
 * Derive the editor's records from saved notes and assets.
 *
 * The editor index needs names, Addresses, links and anchors, not pictures or
 * glyphs. It reads no artwork archive and no pinned fonts zip, so it needs no
 * `package-build deps fetch`. An image recipe whose master is in an archive
 * therefore gets no record, and its finding is returned instead.
 *
 * @param {object} config - The resolved project configuration.
 * @returns {{records: object[], findings: object[]}} The records, and every
 *   finding about a file outside the content tree.
 * @throws {Error} The formatted findings, when a note in the content tree has
 *   an error.
 */
function editorIndexRecords(config) {
    const problems = [];
    const records = indexRecordsFor({
        config: { ...config, fonts: null },
        problems,
        ...(config.art?.archives?.length ?
            { masterRecords: [], identifiedMasters: new Map() }
        :   {}),
    });
    const notes = problems.filter(
        (finding) =>
            finding.severity !== "warning" &&
            inside(config.paths.content, finding.file, config.rootDir ?? process.cwd()),
    );
    if (notes.length) throw new Error(notes.map(formatDiagnostic).join("\n"));
    const reported = new Set();
    return {
        records,
        findings: problems
            .filter((finding) => {
                const line = formatDiagnostic(finding);
                if (reported.has(line)) return false;
                reported.add(line);
                return true;
            })
            .map(({ file, line, column, severity, rule, message, address }) => ({
                file,
                line,
                column,
                severity,
                rule,
                message,
                address: typeof address === "string" ? address : undefined,
            })),
    };
}

/**
 * Rebuild from saved inputs, publishing complete files while holding the project lock.
 *
 * @param {object} config - The resolved project configuration.
 * @param {string} directory - The project's cache directory.
 * @returns {{records: object[], findings: object[]}} The published records, and
 *   the findings outside the notes, which the manifest also keeps.
 */
export function rebuildLanguageIndex(config, directory) {
    return withProjectLock(directory, () => {
        let existing;
        try {
            existing = JSON.parse(fs.readFileSync(path.join(directory, "metadata.json"), "utf8"));
        } catch {
            existing = null;
        }
        if (
            existing?.generatorVersion &&
            compareVersions(existing.generatorVersion, generatorVersion) > 0
        )
            throw new Error(
                `Editor index uses newer generator ${existing.generatorVersion}; upgrade this language server`,
            );
        const { records, findings } = editorIndexRecords(config);
        if (records.length === 0)
            throw new Error(`${config.paths.content} yielded no index records`);
        const text = serializeContentIndex(records);
        const manifest = JSON.stringify({
            package: config.contentPackage,
            generatorVersion,
            sha256: checksum(text),
            ...(findings.length ? { findings } : {}),
        });
        const suffix = `${process.pid}-${crypto.randomUUID()}`;
        const indexTemp = path.join(directory, `metadata.jsonl.${suffix}.tmp`);
        const manifestTemp = path.join(directory, `metadata.json.${suffix}.tmp`);
        const indexFile = path.join(directory, "metadata.jsonl");
        const manifestFile = path.join(directory, "metadata.json");
        const priorIndex = `${indexFile}.previous`;
        const priorManifest = `${manifestFile}.previous`;
        try {
            fs.writeFileSync(indexTemp, text);
            fs.writeFileSync(manifestTemp, manifest);
            try {
                readPair(indexFile, manifestFile, config.contentPackage);
                fs.copyFileSync(indexFile, priorIndex);
                fs.copyFileSync(manifestFile, priorManifest);
            } catch {
                // A recovery snapshot, if present, stays available during publication.
            }
            fs.renameSync(indexTemp, indexFile);
            fs.renameSync(manifestTemp, manifestFile);
            fs.rmSync(priorIndex, { force: true });
            fs.rmSync(priorManifest, { force: true });
        } finally {
            fs.rmSync(indexTemp, { force: true });
            fs.rmSync(manifestTemp, { force: true });
        }
        return {
            records: readIndexRecords(
                text,
                path.join(directory, "metadata.jsonl"),
                config.contentPackage,
            ),
            findings,
        };
    });
}
