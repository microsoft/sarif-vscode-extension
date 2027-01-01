// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

/* eslint-disable @typescript-eslint/no-explicit-any */ // Allowing any for mocks.

import assert from 'assert';
import { Log } from 'sarif';
import { stub } from 'sinon';
import { URI as Uri } from 'vscode-uri';
import '../shared';
import '../shared/extension';

const proxyquire = require('proxyquire').noCallThru();

describe('loadLogs', () => {
    const files: Record<string, any> = {
        '/Double.sarif': {
            $schema: 'https://schemastore.azurewebsites.net/schemas/json/sarif-2.1.0-rtm.4.json',
            version: '2.1.0',
        },
        '/EmbeddedContent.sarif': {
            $schema: 'https://schemastore.azurewebsites.net/schemas/json/sarif-2.1.0-rtm.5.json',
            version: '2.1.0',
        },
        '/bad-eval-with-code-flow.sarif': {
            version: '2.1.0',
        },
        '/oldLog.sarif': {
            $schema: 'http://json.schemastore.org/sarif-2.0.0-csd.2.beta.2019-01-24',
            version: '2.0.0-csd.2.beta.2019-01-24',
        },
    };
    const uris = Object.keys(files).map(path => Uri.file(path));
    const stubs = {
        'fs': {
            readFileSync: (fsPath: string) => JSON.stringify(files[Uri.file(fsPath).path]),
        },
        'vscode': {
            Uri,
            window: {
                showWarningMessage: () => { },
            },
            workspace: {
                workspaceFolders: undefined,
            },
        },
        './telemetry': {
            activate: () => { },
            sendLogVersion: () => { },
        },
    };

    it('loads', async () => {
        const { loadLogs } = proxyquire('./loadLogs', stubs);
        const logs = await loadLogs(uris) as Log[];
        assert.strictEqual(logs.every(log => log.version === '2.1.0'), true);
    });

    it('sends a normalized snapshot while keeping source metadata separate', async () => {
        const source = {
            ...files['/Double.sarif'],
            _uri: 'provided-uri',
            _uriUpgraded: 'provided-upgrade',
            _jsonMap: {},
            _text: 'provided-text',
            _augmented: true,
            _distinct: {},
            properties: { _uri: 'property-bag-value' },
            runs: [{
                tool: { driver: { name: 'Test' } },
                results: [{ message: { text: 'a'.repeat(1024 * 1024) }, suppressions: [{ state: 'accepted' }] }],
            }],
        };
        const original = JSON.stringify(source, null, 2);
        const { loadLogs } = proxyquire('./loadLogs', {
            ...stubs,
            fs: { readFileSync: () => original },
        });
        const uri = Uri.file('/Double.sarif');
        const [log] = await loadLogs([uri]) as Log[];
        const snapshot = JSON.parse(log._text);
        assert.deepStrictEqual(snapshot, {
            version: source.version,
            $schema: 'https://schemastore.azurewebsites.net/schemas/json/sarif-2.1.0-rtm.5.json',
            properties: source.properties,
            runs: [{
                tool: source.runs[0].tool,
                results: [{ message: source.runs[0].results[0].message, suppressions: [{ status: 'accepted' }] }],
            }],
        });
        assert.strictEqual(log._uri, uri.toString());
        assert.strictEqual(log._uriUpgraded, undefined);
        assert.strictEqual(log._jsonMap, undefined);
        assert.deepStrictEqual(log.runs[0].results![0]._id, [uri.toString(), 0, 0]);
    });

    it('recovers from a serializer stack limit and skips only logs it cannot prepare', async () => {
        const properties = { label: 'Quotes: "SARIF"', values: [null, true, { count: 2 }] };
        const good = { version: '2.1.0', properties };
        const bad = { version: '2.1.0', properties: { label: 'Unreadable' } };
        const goodText = JSON.stringify(good);
        const badText = JSON.stringify(bad);
        const errors: string[] = [];
        const { loadLogs } = proxyquire('./loadLogs', {
            ...stubs,
            fs: { readFileSync: (path: string) => path.endsWith('bad.sarif') ? badText : goodText },
            vscode: { ...stubs.vscode, window: { showErrorMessage: (message: string) => errors.push(message) } },
        });
        const stringify = JSON.stringify;
        const serializer = stub(JSON, 'stringify').callsFake(value => {
            if (value?.properties?.label === properties.label) throw new RangeError('Stack limit');
            if (value?.properties?.label === bad.properties.label) throw new TypeError('Cannot serialize');
            return stringify(value);
        });
        let logs: Log[];
        try {
            logs = await loadLogs([Uri.file('/bad.sarif'), Uri.file('/good.sarif')]);
        } finally {
            serializer.restore();
        }
        assert.deepStrictEqual(logs.map(log => JSON.parse(log._text)), [good]);
        assert.strictEqual(errors.length, 1);
        assert(/Failed to prepare '.*bad\.sarif': TypeError: Cannot serialize/.test(errors[0]));
    });

    it('detects supported vs unsupported logs', async () => {
        const logsSupported = [] as Log[];
        const logsNotSupported = [] as Log[];
        const { detectSupport } = proxyquire('./loadLogs', stubs);

        detectSupport({
            version: '2.1.0',
            $schema: 'https://schemastore.azurewebsites.net/schemas/json/sarif-2.1.0-rtm.5.json',
        } as any, logsSupported, logsNotSupported);
        assert.strictEqual(logsSupported.length, 1);
        assert.strictEqual(logsNotSupported.length, 0);

        detectSupport({
            version: '2.1.0',
            $schema: 'https://schemastore.azurewebsites.net/schemas/json/sarif-2.1.0-rtm.4.json',
        } as any, logsSupported, logsNotSupported);
        assert.strictEqual(logsSupported.length, 1);
        assert.strictEqual(logsNotSupported.length, 1);

        detectSupport({
            version: '2.1.0',
        } as any, logsSupported, logsNotSupported);
        assert.strictEqual(logsSupported.length, 2);
        assert.strictEqual(logsNotSupported.length, 1);
    });

    it('honors cancellation', async () => {
        const cancel = { isCancellationRequested: true };
        const { loadLogs } = proxyquire('./loadLogs', stubs);
        const logs = await loadLogs(uris, cancel);
        assert.strictEqual(logs.length, 0);
    });

    it('can quick upgrade if appropriate', async () => {
        const { tryFastUpgradeLog } = proxyquire('./loadLogs', stubs);

        const runs = [{
            results: [{
                suppressions: [{
                    state: 'accepted'
                }],
            }],
        }];

        const rtm5 = {
            version: '2.1.0',
            $schema: 'https://schemastore.azurewebsites.net/schemas/json/sarif-2.1.0-rtm.5.json',
            runs,
        } as any;
        assert.strictEqual(await tryFastUpgradeLog(rtm5), false);

        const rtm4 = {
            version: '2.1.0',
            $schema: 'https://schemastore.azurewebsites.net/schemas/json/sarif-2.1.0-rtm.4.json',
            runs,
        } as any;
        assert.strictEqual(await tryFastUpgradeLog(rtm4), true);
        assert.strictEqual(rtm4.runs[0].results[0].suppressions[0].status, 'accepted');
        assert.strictEqual(rtm4.runs[0].results[0].suppressions[0].state, undefined);
    });

    it('can normalize schema strings', () => {
        const { normalizeSchema } = proxyquire('./loadLogs', stubs);

        // Actual schemas from telemetry, ordered by popularity.
        const schemas = [
            ['https://schemastore.azurewebsites.net/schemas/json/sarif-2.1.0-rtm.5.json'                                                        , 'sarif-2.1.0-rtm.5'],
            ['https://schemastore.azurewebsites.net/schemas/json/sarif-2.1.0-rtm.4.json'                                                        , 'sarif-2.1.0-rtm.4'],
            ['https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json'                                   , 'sarif-2.1.0'],
            ['http://json.schemastore.org/sarif-2.1.0-rtm.1'                                                                                    , 'sarif-2.1.0-rtm.1'],
            ['https://docs.oasis-open.org/sarif/sarif/v2.1.0/cos02/schemas/sarif-schema-2.1.0.json'                                             , 'sarif-2.1.0'],
            ['https://json.schemastore.org/sarif-2.1.0.json'                                                                                    , 'sarif-2.1.0'],
            ['http://json.schemastore.org/sarif-2.1.0-rtm.4'                                                                                    , 'sarif-2.1.0-rtm.4'],
            [''                                                                                                                                 , ''],
            ['http://json.schemastore.org/sarif-1.0.0'                                                                                          , 'sarif-1.0.0'],
            ['http://json.schemastore.org/sarif-2.1.0-rtm.5'                                                                                    , 'sarif-2.1.0-rtm.5'],
            ['https://json.schemastore.org/sarif-2.1.0-rtm.5.json'                                                                              , 'sarif-2.1.0-rtm.5'],
            ['https://schemastore.azurewebsites.net/schemas/json/sarif-1.0.0.json'                                                              , 'sarif-1.0.0'],
            ['http://json.schemastore.org/sarif-2.1.0-rtm.5.json'                                                                               , 'sarif-2.1.0-rtm.5'],
            ['https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Documents/CommitteeSpecifications/2.1.0/sarif-schema-2.1.0.json'    , 'sarif-2.1.0'],
            ['http://json.schemastore.org/sarif-2.1.0'                                                                                          , 'sarif-2.1.0'],
            ['https://docs.oasis-open.org/sarif/sarif/v2.1.0/cos02/schemas/sarif-schema-2.1.0'                                                  , 'sarif-2.1.0'],
            ['http://json-schema.org/draft-04/schema#'                                                                                          , 'schema'],
            ['http://json.schemastore.org/sarif-2.1.0-rtm.0'                                                                                    , 'sarif-2.1.0-rtm.0'],
            ['http://json.schemastore.org/sarif-2.1.0.json'                                                                                     , 'sarif-2.1.0'],
            ['https://www.schemastore.org/schemas/json/sarif-2.1.0-rtm.5.json'                                                                  , 'sarif-2.1.0-rtm.5'],
            ['https://docs.oasis-open.org/sarif/sarif/v2.1.0/cos01/schemas/sarif-schema-2.1.0.json'                                             , 'sarif-2.1.0'],
            ['https://docs.oasis-open.org/sarif/sarif/v2.0/csprd02/schemas/sarif-schema-2.1.0.json'                                             , 'sarif-2.1.0'],
            ['https://schemastore.azurewebsites.net/schemas/json/sarif-2.1.0.json'                                                              , 'sarif-2.1.0'],
            ['http://docs.oasis-open.org/sarif/sarif/v2.1.0/os/schemas/sarif-schema-2.1.0.json'                                                 , 'sarif-2.1.0'],
            ['https://docs.oasis-open.org/sarif/sarif/v2.1.0/csprd01/schemas/sarif-schema-2.1.0.json'                                           , 'sarif-2.1.0'],
            ['http://json.schemastore.org/sarif-2.0.0'                                                                                          , 'sarif-2.0.0'],
            ['https://raw.githubusercontent.com/schemastore/schemastore/master/src/schemas/json/sarif-2.1.0-rtm.5.json'                         , 'sarif-2.1.0-rtm.5'],
        ];

        assert(schemas.every(([schema, normalized]) => normalizeSchema(schema) === normalized));
    });
});
