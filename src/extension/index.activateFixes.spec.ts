// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

/* eslint-disable filenames/match-regex */
/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { stub } from 'sinon';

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

        function rawDiffApplier(apply: (filePath: string) => Promise<void>, repoRoot = workspaceDir, fsPromises = fs.promises,
            getPatchTempRoot = async () => tmp) {
            const { applyFix } = proxyquire('./index.activateFixes', {
                'vscode': {
                    CodeAction: class {},
                    workspace: { workspaceFolders: [{ uri: { scheme: 'file', fsPath: workspaceDir } }] },
                },
                'fs': { promises: fsPromises },
                './getOriginalDoc': { getOriginalDoc: async () => undefined },
                './index.activateGithubAnalyses': {
                    getInitializedGitApi: async () => ({ repositories: [{ rootUri: { scheme: 'file', fsPath: repoRoot }, apply }] }),
                },
                './quickFixTempRoot': { getPatchTempRoot },
                './regionToSelection': { driftedRegionToSelection: () => undefined },
            });
            return (diff = 'diff --git a/example.txt b/example.txt\n--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+after\n') =>
                applyFix({ properties: { diff } }, { _run: {} }, {}, {});
        }

        it('applies diffs only to repositories inside the workspace', async () => {
            let applied = 0;
            const apply = async () => { ++applied; };

            await assert.rejects(rawDiffApplier(apply, path.join(workspaceDir, 'link'))(), /outside the workspace/);
            assert.strictEqual(applied, 0);
            await rawDiffApplier(apply)();
            assert.strictEqual(applied, 1);
        });

        it('keeps overlapping patches separate and removes them after applying', async () => {
            const patches = new Map<string, Buffer>();
            let applying = 0;
            let release!: () => void;
            const bothApplying = new Promise<void>(resolve => { release = resolve; });
            const apply = rawDiffApplier(async filePath => {
                assert(path.isAbsolute(filePath));
                const directory = path.dirname(filePath);
                patches.set(directory, fs.readFileSync(filePath));
                if (++applying === 2) release();
                if (process.platform !== 'win32') {
                    assert.strictEqual(fs.statSync(directory).mode & 0o777, 0o700);
                    assert.strictEqual(fs.statSync(filePath).mode & 0o777, 0o600);
                }
                await bothApplying;
            });
            const first = '--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+caf\u00e9\n';
            const second = first.replace('caf\u00e9', 'after');

            const calls = [apply(first), apply(second)];
            try {
                await Promise.all(calls);
            } finally {
                release();
                await Promise.all(calls.map(call => call.catch(() => undefined)));
            }

            assert.deepStrictEqual([...patches.values()].sort(Buffer.compare), [Buffer.from(first), Buffer.from(second)].sort(Buffer.compare));
            assert([...patches.keys()].every(directory => !fs.existsSync(directory)));
        });

        it('cleans up after Git fails without masking the original failure', async () => {
            const originalError = new Error('git apply failed');
            const cleanupError = new Error('patch cleanup failed');
            const warn = stub(console, 'warn');
            let directory!: string;
            const apply = rawDiffApplier(async filePath => {
                directory = path.dirname(filePath);
                throw originalError;
            }, workspaceDir, {
                ...fs.promises,
                async unlink(filePath) {
                    await fs.promises.unlink(filePath);
                    throw cleanupError;
                },
            });

            try {
                await assert.rejects(apply(), (error: unknown) => error === originalError);
                assert(!fs.existsSync(directory));
                assert.strictEqual(warn.callCount, 1);
                assert.strictEqual(warn.firstCall.args[1], cleanupError);
            } finally {
                warn.restore();
            }
        });

        it('retries briefly locked patch files before removing the directory', async () => {
            let patchPath!: string;
            let unlinkAttempts = 0;
            const apply = rawDiffApplier(async filePath => { patchPath = filePath; }, workspaceDir, {
                ...fs.promises,
                async unlink(filePath) {
                    if (++unlinkAttempts === 1) throw Object.assign(new Error('patch is temporarily locked'), { code: 'EBUSY' });
                    await fs.promises.unlink(filePath);
                },
            });

            await apply();

            assert.strictEqual(unlinkAttempts, 2);
            assert(!fs.existsSync(path.dirname(patchPath)));
        });

        it('does not create a patch if the temporary directory cannot be verified', async () => {
            const before = fs.readdirSync(tmp);
            const apply = rawDiffApplier(async () => assert.fail('Git should not be called'), workspaceDir, fs.promises, async () => {
                throw new Error('Unable to verify private permissions');
            });

            await assert.rejects(apply(), /Unable to verify private permissions/);
            assert.deepStrictEqual(fs.readdirSync(tmp), before);
        });

        it('accepts a private temporary root and rejects it after permissions are widened', async () => {
            const { getPatchTempRoot } = proxyquire('./quickFixTempRoot', { 'os': { tmpdir: () => outsideDir } });
            if (process.platform !== 'win32') fs.chmodSync(outsideDir, 0o700);
            assert.strictEqual(await getPatchTempRoot(), await fs.promises.realpath(outsideDir));

            if (process.platform === 'win32') {
                execFileSync('icacls.exe', [outsideDir, '/grant', '*S-1-5-32-545:(W)']);
            } else {
                fs.chmodSync(outsideDir, 0o777);
            }

            await assert.rejects(getPatchTempRoot(), /Unable to verify private permissions/);
        }).timeout(30000);

        function setPrivateWindowsAcl(directory: string, ...grants: string[]) {
            const account = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' });
            const sid = /S-1-(?:\d+-)*\d+/.exec(account);
            if (!sid) throw new Error('Unable to read the current Windows SID.');
            execFileSync('icacls.exe', [directory, '/grant', ...grants.map(grant => `*${sid[0]}:${grant}`)]);
            execFileSync('icacls.exe', [directory, '/inheritance:r']);
        }

        it('accepts separate Windows rules for root access and inheritance', async function () {
            if (process.platform !== 'win32') this.skip();
            setPrivateWindowsAcl(outsideDir, '(M)', '(OI)(CI)(IO)(F)');
            const { getPatchTempRoot } = proxyquire('./quickFixTempRoot', { 'os': { tmpdir: () => outsideDir } });

            assert.strictEqual(await getPatchTempRoot(), await fs.promises.realpath(outsideDir));
        }).timeout(15000);

        it('applies and cleans up a patch under an inheritable Windows Modify grant', async function () {
            if (process.platform !== 'win32') this.skip();
            setPrivateWindowsAcl(outsideDir, '(OI)(CI)(M)');
            const { getPatchTempRoot } = proxyquire('./quickFixTempRoot', { 'os': { tmpdir: () => outsideDir } });
            const diff = '--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+after\n';
            let patchPath!: string;
            const apply = rawDiffApplier(async filePath => {
                patchPath = filePath;
                assert.strictEqual(await fs.promises.readFile(filePath, 'utf8'), diff);
            }, workspaceDir, fs.promises, getPatchTempRoot);

            await apply(diff);
            assert(!fs.existsSync(path.dirname(patchPath)));
        }).timeout(15000);

        it('rejects macOS allow ACLs on the temporary root or an ancestor', async function () {
            if (process.platform !== 'darwin') this.skip();
            const { getPatchTempRoot } = proxyquire('./quickFixTempRoot', { 'os': { tmpdir: () => outsideDir } });
            fs.chmodSync(outsideDir, 0o700);
            execFileSync('/usr/bin/xattr', ['-w', 'org.sarif.quick-fix-test', 'test', outsideDir]);
            const rule = 'everyone allow list';

            assert.strictEqual(await getPatchTempRoot(), await fs.promises.realpath(outsideDir));
            for (const directory of [outsideDir, tmp]) {
                execFileSync('/bin/chmod', ['+a', rule, directory]);
                try {
                    await assert.rejects(getPatchTempRoot(), /Unable to verify private permissions/);
                } finally {
                    execFileSync('/bin/chmod', ['-a', rule, directory]);
                }
            }
        }).timeout(30000);
    });
});
