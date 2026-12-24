/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/

import * as chai from 'chai';
import { requireArgument, VsCommandError } from '../../src/vscommand';

const { expect } = chai;

suite('vscommand', () => {
    suite('requireArgument()', () => {
        test('passes through defined values', () => {
            expect(() => requireArgument({ contextPath: '/tmp/component' }, 'component')).to.not.throw();
            expect(() => requireArgument('value', 'name')).to.not.throw();
            expect(() => requireArgument(0, 'count')).to.not.throw();
        });

        test('throws VsCommandError for undefined', () => {
            expect(() => requireArgument(undefined, 'component'))
                .to.throw(VsCommandError, 'No component selected. Select a component and try again.');
        });

        test('throws VsCommandError for null', () => {
            expect(() => requireArgument(null, 'component'))
                .to.throw(VsCommandError, 'No component selected. Select a component and try again.');
        });

        test('telemetry message names the missing argument', () => {
            let thrown: unknown;
            try {
                requireArgument(undefined, 'component');
            } catch (err) {
                thrown = err;
            }
            expect(thrown).to.be.instanceOf(VsCommandError);
            expect((thrown as VsCommandError).telemetryMessage).to.equal('Missing required \'component\' argument');
        });
    });
});
