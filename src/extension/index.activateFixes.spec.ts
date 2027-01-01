// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

/* eslint-disable filenames/match-regex */
/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const proxyquire = require('proxyquire').noCallThru();

class CodeActionKind {
    static readonly Empty = new CodeActionKind('');
    static readonly QuickFix = new CodeActionKind('quickfix');

    constructor(readonly value: string) {}

    contains(other: CodeActionKind) {
        return !this.value || this.value === other.value || other.value.startsWith(this.value + '.');
    }
}

function getCodeActions(properties?: Record<string, unknown>, only?: CodeActionKind) {
    let provider: any;
    class CodeAction {
        command: unknown;
        diagnostics: unknown;
        readonly title: string;

        constructor(title: string, readonly kind: CodeActionKind) {
            this.title = title;
        }
    }
    const { activateFixes } = proxyquire('./index.activateFixes', {
        'vscode': {
            CodeAction,
            CodeActionKind,
            languages: {
                registerCodeActionsProvider: (_selector: unknown, value: unknown) => {
                    provider = value;
                    return {};
                },
            },
        },
        './getOriginalDoc': {
            getOriginalDoc: async () => undefined,
        },
        './index.activateGithubAnalyses': {
            getInitializedGitApi: async () => undefined,
        },
        './regionToSelection': {
            driftedRegionToSelection: () => undefined,
        },
        './resultDiagnostic': {
            ResultDiagnostic: class {},
        },
    });
    activateFixes([], { resultsFixed: [] } as any, {} as any);
    return provider.provideCodeActions(undefined, undefined, {
        only,
        diagnostics: [{
            result: {
                properties,
            },
        }],
    });
}

describe('activateFixes', () => {
    it('does not offer GitHub dismissal actions without an alert number', () => {
        const actions = getCodeActions();

        assert.deepStrictEqual(actions.map((action: { title: string }) => action.title), ['Mark as fixed']);
    });

    it('offers GitHub dismissal actions for numeric alert numbers', () => {
        const actions = getCodeActions({ 'github/alertNumber': 42 });

        assert.deepStrictEqual(actions.map((action: { title: string }) => action.title), [
            'Mark as fixed',
            'Dismiss - False Positive',
            'Dismiss - Used in Tests',
            'Dismiss - Won\'t Fix',
        ]);
    });

    it('returns only quick fixes when requested, including dismissal commands', () => {
        const actions = getCodeActions({ 'github/alertNumber': 42 }, CodeActionKind.QuickFix);
        assert.strictEqual(actions.length, 4);
        assert(actions.every((action: { kind: CodeActionKind }) => CodeActionKind.QuickFix.contains(action.kind)));
        assert.deepStrictEqual(actions.slice(1).map((action: { command: { command: string } }) => action.command.command), [
            'sarif.alertDismissFalsePositive',
            'sarif.alertDismissUsedInTests',
            'sarif.alertDismissWontFix',
        ]);
    });

    it('does not return quick fixes for unrelated or narrower action kinds', () => {
        for (const kind of ['refactor', 'source', 'quickfix.someOtherProvider']) {
            assert.deepStrictEqual(getCodeActions({ 'github/alertNumber': 42 }, new CodeActionKind(kind)), []);
        }
    });

    it('includes all actions for an unrestricted action kind', () => {
        const actions = getCodeActions({ 'github/alertNumber': 42 }, CodeActionKind.Empty);
        assert.strictEqual(actions.length, 4);
        assert(actions.every((action: { kind: CodeActionKind }) => CodeActionKind.QuickFix.contains(action.kind)));
    });

    it('shows an error and does not mark the result fixed when a fix is refused', async () => {
        let provider: any;
        const errors: string[] = [];
        const resultsFixed: string[] = [];
        const { activateFixes } = proxyquire('./index.activateFixes', {
            'vscode': {
                CodeAction: class {},
                CodeActionKind: { QuickFix: {} },
                languages: { registerCodeActionsProvider: (_selector: unknown, value: unknown) => { provider = value; return {}; } },
                window: { showErrorMessage: (message: string) => { errors.push(message); } },
                workspace: { getWorkspaceFolder: () => undefined },
            },
            './getOriginalDoc': { getOriginalDoc: async () => undefined },
            './index.activateGithubAnalyses': { getInitializedGitApi: async () => ({ repositories: [{ rootUri: { scheme: 'virtual', path: '/repo', with: (change: Record<string, unknown>) => ({ ...change }) } }] }) },
            './regionToSelection': { driftedRegionToSelection: () => undefined },
        });
        activateFixes([], { resultsFixed } as any, {} as any);

        const resolved = await provider.resolveCodeAction({ result: { _id: [0, 0, 0] }, fix: { properties: { diff: 'patch' } } });

        assert.strictEqual(resolved, undefined);
        assert.deepStrictEqual(errors, ['Unable to apply fix: Fix target repository is outside the workspace.']);
        assert.deepStrictEqual(resultsFixed, []);
    });

    describe('applyFix', () => {
        let tmp: string;
        let workspaceDir: string;
        let outsideDir: string;

        beforeEach(() => {
            tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sarif-fix-'));
            workspaceDir = path.join(tmp, 'workspace');
            outsideDir = path.join(tmp, 'outside');
            fs.mkdirSync(workspaceDir);
            fs.mkdirSync(outsideDir);
            fs.writeFileSync(path.join(workspaceDir, 'inside.txt'), '');
            fs.writeFileSync(path.join(outsideDir, 'secret.txt'), '');
            fs.symlinkSync(outsideDir, path.join(workspaceDir, 'link'), 'junction');
            fs.mkdirSync(path.join(workspaceDir, 'd1', 'd2'), { recursive: true });
            fs.symlinkSync(path.join(workspaceDir, 'd1', 'd2'), path.join(workspaceDir, 'deep'), 'junction');
            fs.mkdirSync(path.join(workspaceDir, 'outside'));
            fs.writeFileSync(path.join(workspaceDir, 'outside', 'secret.txt'), ''); // Decoy that a symlink-first resolution of `deep/../..` would land on.
        });

        afterEach(() => {
            fs.unlinkSync(path.join(workspaceDir, 'link'));
            fs.unlinkSync(path.join(workspaceDir, 'deep'));
            fs.unlinkSync(path.join(workspaceDir, 'inside.txt'));
            fs.unlinkSync(path.join(workspaceDir, 'outside', 'secret.txt'));
            fs.unlinkSync(path.join(outsideDir, 'secret.txt'));
            [path.join(workspaceDir, 'outside'), path.join(workspaceDir, 'd1', 'd2'), path.join(workspaceDir, 'd1'), workspaceDir, outsideDir, tmp].forEach(dir => fs.rmdirSync(dir));
        });

        async function assertRejected(target: string) {
            const opened: string[] = [];
            let applied = false;
            const toUri = (fsPath: string) => ({ scheme: 'file', fsPath, toString: () => fsPath });
            const { applyFix } = proxyquire('./index.activateFixes', {
                'vscode': {
                    CodeAction: class {},
                    WorkspaceEdit: class { replace() { /* no-op */ } },
                    workspace: {
                        workspaceFolders: [{ uri: toUri(workspaceDir) }],
                        openTextDocument: async (uri: { fsPath: string }) => { opened.push(uri.fsPath); return { getText: () => '' }; },
                        applyEdit: () => { applied = true; },
                    },
                },
                './getOriginalDoc': { getOriginalDoc: async () => undefined },
                './index.activateGithubAnalyses': { getInitializedGitApi: async () => undefined },
                './regionToSelection': { driftedRegionToSelection: () => undefined },
            });
            const inside = path.join(workspaceDir, 'inside.txt');
            const fix = {
                artifactChanges: [inside, target].map(uri => ({
                    artifactLocation: { uri },
                    replacements: [{ insertedContent: { text: 'x' } }],
                })),
            };
            const baser = { translateArtifactToLocal: async (uri: string) => toUri(uri) };

            await assert.rejects(applyFix(fix, { _run: {} }, baser, {}), /outside the workspace/);
            assert.deepStrictEqual(opened, [inside]);
            assert.strictEqual(applied, false);
        }

        it('refuses to apply fixes outside the workspace', async () => {
            await assertRejected(path.join(outsideDir, 'secret.txt'));
            await assertRejected(path.join(workspaceDir, '..', 'outside', 'secret.txt'));
        });

        it('refuses to apply fixes through symlinks that leave the workspace', async () => {
            await assertRejected(path.join(workspaceDir, 'link', 'secret.txt'));
            await assertRejected([workspaceDir, 'deep', '..', '..', 'outside', 'secret.txt'].join(path.sep));
        });

        it('applies diffs only to repositories inside the workspace', async () => {
            const applied: string[] = [];
            let repoRoot = path.join(workspaceDir, 'link'); // Symlinked repository root that leaves the workspace.
            const { applyFix } = proxyquire('./index.activateFixes', {
                'vscode': {
                    CodeAction: class {},
                    Uri: { parse: (p: string) => p },
                    workspace: {
                        workspaceFolders: [{ uri: { scheme: 'file', fsPath: workspaceDir } }],
                        fs: { writeFile: async () => undefined, delete: async () => undefined },
                    },
                },
                './getOriginalDoc': { getOriginalDoc: async () => undefined },
                './index.activateGithubAnalyses': {
                    getInitializedGitApi: async () => ({ repositories: [{ rootUri: { scheme: 'file', fsPath: repoRoot }, apply: async () => { applied.push(repoRoot); } }] }),
                },
                './regionToSelection': { driftedRegionToSelection: () => undefined },
            });
            const fix = { properties: { diff: 'patch' } };

            await assert.rejects(applyFix(fix, { _run: {} }, {}, {}), /outside the workspace/);
            repoRoot = workspaceDir;
            await applyFix(fix, { _run: {} }, {}, {});
            assert.deepStrictEqual(applied, [workspaceDir]);
        });
    });
});
