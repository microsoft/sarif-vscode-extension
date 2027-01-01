// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

import assert from 'assert';
import { Position } from 'vscode';
import { TextDocumentLike } from './stringTextDocument';

const proxyquire = require('proxyquire').noCallThru();

type Coordinates = Pick<Position, 'line' | 'character'>;

class Selection {
    readonly start: Coordinates;
    readonly end: Coordinates;

    constructor(a: Coordinates | number, b: Coordinates | number, c?: number, d?: number) {
        if (typeof a === 'number' && typeof b === 'number' && c !== undefined && d !== undefined) {
            this.start = { line: a, character: b };
            this.end = { line: c, character: d };
        } else if (typeof a !== 'number' && typeof b !== 'number') {
            this.start = a;
            this.end = b;
        } else {
            throw new Error('Invalid selection');
        }
    }
}

const { driftedRegionToSelection } = proxyquire('./regionToSelection', { 'vscode': { Selection } });

function document(text: string): TextDocumentLike {
    const lines = text.split('\n');
    return {
        lineAt: line => ({
            firstNonWhitespaceCharacterIndex: lines[line].search(/\S|$/),
            range: { end: { character: lines[line].length } },
        }),
        positionAt: offset => {
            const precedingLines = text.slice(0, offset).split('\n');
            return { line: precedingLines.length - 1, character: precedingLines[precedingLines.length - 1].length } as Position;
        },
        offsetAt: position => lines.slice(0, position.line).reduce((offset, line) => offset + line.length + 1, 0)
            + position.character,
    };
}

describe('driftedRegionToSelection', () => {
    const text = 'αβγ\n  hello world\n';
    const doc = document(text);
    const charOffset = text.indexOf('hello');
    const byteOffset = Buffer.byteLength(text.slice(0, charOffset));
    const binary = { byteOffset, byteLength: 5 };
    const line = { startLine: 2, startColumn: 3, endLine: 2, endColumn: 8 };
    const chars = { charOffset, charLength: 5 };
    const expected = new Selection(1, 2, 1, 7);

    it('prefers line and column coordinates when a text region also contains byte offsets', () => {
        assert.deepStrictEqual(driftedRegionToSelection([], doc, { ...line, ...binary }), expected);
    });

    it('prefers character offsets when a text region also contains byte offsets', () => {
        assert.deepStrictEqual(driftedRegionToSelection([], doc, { ...chars, ...binary }), expected);
    });

    it('preserves line-only and character-only selections', () => {
        assert.deepStrictEqual(driftedRegionToSelection([], doc, line), expected);
        assert.deepStrictEqual(driftedRegionToSelection([], doc, chars), expected);
    });

    it('preserves the hex-editor coordinates for binary-only regions', () => {
        assert.deepStrictEqual(driftedRegionToSelection([], doc, { byteOffset: 24, byteLength: 5 }),
            new Selection(1, 22, 1, 29));
    });

    it('treats an unknown text location as binary when byte offsets are provided', () => {
        assert.deepStrictEqual(driftedRegionToSelection([], doc, { startLine: 0, charOffset: -1, byteOffset: 0 }),
            new Selection(0, 10, 0, 10));
    });

    it('uses the original text coordinates when adjusting a mixed region for drift', () => {
        const prefix = 'inserted\n';
        const current = document(prefix + text);
        const blocks = [{ value: prefix, added: true }, { value: text }];
        assert.deepStrictEqual(driftedRegionToSelection(blocks, current, { ...line, ...binary }, doc),
            new Selection(2, 2, 2, 7));
    });
});
