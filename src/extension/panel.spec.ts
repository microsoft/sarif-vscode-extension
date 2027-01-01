// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

import assert from 'assert';
import { observable } from 'mobx';
import { URI as Uri } from 'vscode-uri';
import { IndexStore } from '../panel/indexStore';
import { filtersColumn, filtersRow } from '../shared';
import { log } from '../test/mockLog';
import '../test/mockVscode';

const proxyquire = require('proxyquire').noCallThru();

describe('Results panel', () => {
    it('encodes bootstrap attributes and limits scripts to the two nonce-bearing assets', async () => {
        const punctuation = '"R&D\'s <notes>" \u2014 \u65e5';
        const escaped = '&quot;R&amp;D&#39;s &lt;notes&gt;&quot; \u2014 \u65e5';
        const cspSource = 'https://assets.example.test';
        const webview = {
            html: '',
            cspSource,
            asWebviewUri: (uri: Uri) => `${cspSource}${uri.path}?a=1&b=2`,
            postMessage: () => {},
            onDidReceiveMessage: () => {},
        };
        let roots: Uri[] = [];
        const { Panel } = proxyquire('./panel', {
            vscode: {
                Uri,
                ViewColumn: { Two: 2 },
                workspace: { workspaceFolders: [{ uri: Uri.file('/R&D') }] },
                window: {
                    createWebviewPanel: (_id: string, _title: string, _column: unknown, options: { localResourceRoots: Uri[] }) => {
                        roots = options.localResourceRoots;
                        return { webview, onDidDispose: () => {} };
                    },
                },
            },
            './getOriginalDoc': {},
            './loadLogs': {},
            './regionToSelection': {},
            './store': { Store: { globalState: new Map([['view', { label: punctuation }]]) } },
        });

        await new Panel({ extensionPath: '/extension', subscriptions: [] }, {}, {
            banner: punctuation,
            logs: observable.array([]),
            results: [],
            resultsFixed: observable.array([]),
        }).show();

        assert.deepStrictEqual(roots.map(uri => uri.path), ['/extension/out']);
        assert(webview.html.includes(`name="storeBanner"       content="${escaped}"`));
        assert(webview.html.includes('content="{&quot;label&quot;:&quot;\\&quot;R&amp;D&#39;s &lt;notes&gt;\\&quot;'));
        assert(webview.html.includes('content="file:///R%26D"'));
        assert(webview.html.includes('font-family: var(--vscode-editor-font-family)'));
        assert(webview.html.includes(`font-src    ${cspSource};`));
        assert(webview.html.includes(`style-src   ${cspSource} 'unsafe-inline';`));
        assert(!webview.html.includes('connect-src'));
        const scriptPolicy = /script-src\s+'nonce-([^']+)';/.exec(webview.html);
        assert(scriptPolicy);
        const scripts = webview.html.match(/<script\b[^>]*>/gi);
        assert.deepStrictEqual(scripts, ['panel.js', 'init.js'].map(asset =>
            `<script nonce="${scriptPolicy![1]}" src="${cspSource}/extension/out/${asset}?a=1&amp;b=2">`));
    });

    it('opens, groups, closes and reopens logs from text and reports invalid messages', async () => {
        const store = new IndexStore({ filtersColumn, filtersRow });
        const local = { uri: 'file:///local.sarif', text: JSON.stringify(log) };
        const downloaded = { uri: 'https://api.example.test/analyses/1', text: local.text };
        const splice = (removed: string[], added: {uri: string, text?: string}[]) =>
            store.onMessage({ data: { command: 'spliceLogs', removed, added } });

        await splice([], [local, downloaded]);
        assert.deepStrictEqual(store.logs.map(entry => entry._uri), [local.uri, downloaded.uri]);
        assert(store.results.some(result => result._id[0] === downloaded.uri));
        assert(store.resultTableStoreByRule.groupsFilteredSorted.length > 0);
        await splice([local.uri], []);
        assert(store.results.every(result => result._id[0] === downloaded.uri));
        await splice([], [local]);
        assert(store.results.some(result => result._id[0] === local.uri));
        await store.onMessage({ data: { command: 'setBanner', text: 'Results updated' } });
        assert.strictEqual(store.banner, 'Results updated');

        await assert.rejects(splice([], [{ uri: local.uri }]), /Missing SARIF log text/);
        await assert.rejects(splice([], [{ uri: local.uri, text: '{' }]), SyntaxError);
        assert.strictEqual(store.logs.length, 2);
    });
});
