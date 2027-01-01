/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/

import * as chai from 'chai';
import * as sinon from 'sinon';
import sinonChai from 'sinon-chai';
import * as Helm from '../../../src/helm/helm';
import { ToolsConfig } from '../../../src/tools';
import { ChildProcessUtil } from '../../../src/util/childProcessUtil';
import { VsCommandError } from '../../../src/vscommand';

const { expect } = chai;
chai.use(sinonChai);

suite('helm/helm', () => {
    let sandbox: sinon.SinonSandbox;
    let execStub: sinon.SinonStub;

    const stubCli = (stdout: string, error?: Error): void => {
        sandbox.stub(ToolsConfig, 'detect').resolves('helm');
        execStub = sandbox.stub(ChildProcessUtil.prototype, 'execute').resolves({
            error,
            stderr: error ? 'stderr text' : '',
            stdout,
        });
    };

    setup(() => {
        sandbox = sinon.createSandbox();
    });

    teardown(() => {
        sandbox.restore();
    });

    suite('installHelmChart', () => {
        test('throws ReleaseNameConflictError when the release name already exists', async () => {
            stubCli(JSON.stringify([{ name: 'taken', namespace: 'my-project', chart: 'chart-1.0.0' }]));

            let caught: unknown;
            try {
                await Helm.installHelmChart('taken', 'repo', 'chart', '1.0.0', undefined, 'my-project');
            } catch (e) {
                caught = e;
            }

            expect(caught).to.be.instanceOf(Helm.ReleaseNameConflictError);
            const conflict = caught as Helm.ReleaseNameConflictError;
            expect(conflict.releaseName).to.equal('taken');
            expect(conflict.namespace).to.equal('my-project');
            expect(conflict.message).to.contain('my-project');
            // fails on the release list alone - no repo sync or install runs
            expect(execStub.callCount).to.equal(1);
        });

        test('runs the install when no release matches the name', async () => {
            stubCli(JSON.stringify([{ name: 'other', namespace: 'my-project', chart: 'chart-1.0.0' }]));

            await Helm.installHelmChart('taken', 'repo', 'chart', '1.0.0', undefined, 'my-project');

            // helm list + repo update + helm install
            expect(execStub.callCount).to.equal(3);
        });

        test('does not block the install when the release list cannot be read', async () => {
            stubCli('', new Error('spawn helm ENOENT'));

            let caught: unknown;
            try {
                await Helm.installHelmChart('taken', 'repo', 'chart', '1.0.0', undefined, 'my-project');
            } catch (e) {
                caught = e;
            }

            // fail-open: the install is attempted anyway and fails with the
            // CLI error, exactly as it did before the pre-check existed
            expect(caught).to.be.instanceOf(VsCommandError);
            expect(execStub.callCount).to.equal(3);
        });
    });
});
