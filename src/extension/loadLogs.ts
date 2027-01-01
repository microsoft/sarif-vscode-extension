// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

/// <reference path="jsonSourceMap.d.ts" />
import { readFileSync } from 'fs';
import { Log, ReportingDescriptor } from 'sarif';
import { eq, gt, lt } from 'semver';
import { Uri, window, workspace } from 'vscode';
import { augmentLog } from '../shared';
import * as Telemetry from './telemetry';

export const driverlessRules = new Map<string, ReportingDescriptor>();

export async function loadLogs(uris: Uri[], token?: { isCancellationRequested: boolean }) {
    const logs = uris
        .map(uri => {
            if (token?.isCancellationRequested) return undefined;
            try {
                const file = readFileSync(uri.fsPath, 'utf8')  // Assume scheme file.
                    .replace(/^\uFEFF/, ''); // Trim BOM.
                const log = JSON.parse(file) as Log;
                log._uri = uri.toString();
                return log;
            } catch (error) {
                window.showErrorMessage(`Failed to parse '${uri.fsPath}'`);
                return undefined;
            }
        })
        .filter(log => log) as Log[];

    logs.forEach(log => Telemetry.sendLogVersion(log.version, log.$schema ?? ''));
    logs.forEach(tryFastUpgradeLog);

    const logsSupported = [] as Log[];
    const logsNotSupported = [] as Log[];
    const warnUpgradeExtension = logs.some(log => detectSupport(log, logsSupported, logsNotSupported));
    for (const log of logsNotSupported) {
        if (token?.isCancellationRequested) break;
        const {fsPath} = Uri.parse(log._uri, true);
        window.showWarningMessage(`'${fsPath}' was not loaded. Version '${log.version}' and schema '${log.$schema ?? ''}' is not supported.`);
    }

    // primaryWorkspaceFolderUriString expected to be
    // encoded as `file:///c%3A/folder/`  (toString(false /* encode */))
    // and not as `file:///c:/folder/`    (toString(true /* skip encode */))
    const primaryWorkspaceFolderUriString = workspace.workspaceFolders?.[0]?.uri.toString();
    const logsPrepared = logsSupported.filter(log => {
        const uri = log._uri;
        try {
            prepareLogForPanel(log, uri);
        } catch (error) {
            window.showErrorMessage(`Failed to prepare '${Uri.parse(uri, true).fsPath}': ${error}`);
            return false;
        }
        // Only supporting single workspaces for now.
        augmentLog(log, driverlessRules, primaryWorkspaceFolderUriString);
        return true;
    });

    if (warnUpgradeExtension) {
        window.showWarningMessage('Some log versions are newer than this extension.');
    }
    return logsPrepared;
}

export function prepareLogForPanel(log: Log, uri: string) {
    // Remove extension-owned fields before taking the pre-augmentation snapshot.
    const input: Partial<Log> = log;
    delete input._text;
    delete input._uri;
    delete input._uriUpgraded;
    delete input._jsonMap;
    delete input._augmented;
    delete input._distinct;
    log._text = stringifyLog(log);
    log._uri = uri;
}

function stringifyLog(log: Log): string {
    try {
        return JSON.stringify(log);
    } catch (error) {
        if (!(error instanceof RangeError)) throw error;
    }

    // Older runtimes can exhaust the call stack when serializing parsed JSON.
    const chunks: string[] = [];
    const pending: (string | { value: unknown })[] = [{ value: log }];
    while (pending.length) {
        const next = pending.pop()!;
        if (typeof next === 'string') {
            chunks.push(next);
            continue;
        }
        const value = next.value;
        if (typeof value !== 'object' || value === null) {
            chunks.push(JSON.stringify(value) ?? 'null');
            continue;
        }
        const isArray = Array.isArray(value);
        const entries = Object.entries(value);
        chunks.push(isArray ? '[' : '{');
        pending.push(isArray ? ']' : '}');
        for (let i = entries.length - 1; i >= 0; i--) {
            const [key, child] = entries[i];
            pending.push({ value: child });
            if (!isArray) pending.push(`${JSON.stringify(key)}:`);
            if (i > 0) pending.push(',');
        }
    }
    return chunks.join('');
}

export function normalizeSchema(schema: string): string {
    if (schema === '') return '';
    return new URL(schema).pathname.split('/').pop()
        ?.replace('-schema', '')
        ?.replace(/\.json$/, '')
        ?? '';
}

export function detectSupport(log: Log, logsSupported: Log[], logsNotSupported: Log[]): boolean {
    const {version} = log;
    if (!version || lt(version, '2.1.0')) {
        logsNotSupported.push(log);
    } else if (gt(version, '2.1.0')) {
        return true; // warnUpgradeExtension
    } else if (eq(version, '2.1.0')) {
        const normalizedSchema = normalizeSchema(log.$schema ?? '');
        const supportedSchemas = [
            '',
            'sarif-2.1.0-rtm.6',
            'sarif-2.1.0-rtm.5',
            'sarif-2.1.0', // As of Aug 2020 the contents of `2.1.0` = `2.1.0-rtm.6`. Still true April 2023.
        ];
        if (supportedSchemas.includes(normalizedSchema)) {
            logsSupported.push(log);
        } else {
            logsNotSupported.push(log);
        }
    }
    return false;
}

/**
 * Attempts to in-memory upgrade SARIF log. Only some versions (those with simple upgrades) supported.
 * @returns Success of the upgrade.
 */
export function tryFastUpgradeLog(log: Log): boolean {
    const { version } = log;
    if (!eq(version, '2.1.0')) return false;

    const schema = normalizeSchema(log.$schema ?? '').replace(/^sarif-/, '');
    switch (schema) {
        case '2.1.0-rtm.1':
        case '2.1.0-rtm.2':
        case '2.1.0-rtm.3':
        case '2.1.0-rtm.4':
            applyRtm5(log);
            return true;
        case '2.1.0-rtm.6':
            // No impactful changes between rtm.6 and rtm.5.
            return true;
        default:
            return false;
    }
}

function applyRtm5(log: Log) {
    // Skipping upgrading inlineExternalProperties as the viewer does not use it.
    log.$schema = 'https://schemastore.azurewebsites.net/schemas/json/sarif-2.1.0-rtm.5.json';
    log.runs?.forEach(run => {
        run.results?.forEach(result => {
            // Pre-rtm5 suppression type is different, thus casting as `any`.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            result.suppressions?.forEach((suppression: any) => {
                if (!suppression.state) return;
                suppression.status = suppression.state;
                delete suppression.state;
            });
        });
    });
}
