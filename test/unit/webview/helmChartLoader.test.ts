/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/

import * as chai from 'chai';
import * as sinon from 'sinon';
import sinonChai from 'sinon-chai';
import * as vscode from 'vscode';
import { ToolsConfig } from '../../../src/tools';
import { ChildProcessUtil } from '../../../src/util/childProcessUtil';
import HelmChartLoader, { HelmCommand, cleanInstallErrorMessage } from '../../../src/webview/helm-chart/helmChartLoader';

const { expect } = chai;
chai.use(sinonChai);

suite('webview/helm-chart/helmChartLoader', () => {
    let sandbox: sinon.SinonSandbox;
    let postMessage: sinon.SinonStub;
    let disposePanel!: () => void;

    setup(async () => {
        sandbox = sinon.createSandbox();
        postMessage = sandbox.stub().resolves(true);
        const fakePanel = {
            reveal: sandbox.stub(),
            onDidDispose: (callback: () => void): { dispose(): void } => {
                disposePanel = callback;
                return { dispose(): void { /* no-op */ } };
            },
            webview: {
                postMessage,
                onDidReceiveMessage: () => ({ dispose(): void { /* no-op */ } }),
                asWebviewUri: (uri: vscode.Uri): vscode.Uri => uri,
                cspSource: 'vscode-webview-test',
                html: '',
            },
        } as unknown as vscode.WebviewPanel;
        sandbox.stub(vscode.window, 'createWebviewPanel').returns(fakePanel);
        await HelmChartLoader.loadView('Helm Charts');
    });

    teardown(() => {
        disposePanel(); // reset the module-level panel so every test builds a fresh one
        sandbox.restore();
    });

    suite('cleanInstallErrorMessage', () => {
        test('strips the INSTALLATION FAILED prefix when present', () => {
            const message = cleanInstallErrorMessage(new Error('Exited with code 1: INSTALLATION FAILED: cannot re-use a name'));
            expect(message).to.equal('cannot re-use a name');
        });

        test('keeps the message intact when the prefix is missing', () => {
            const message = cleanInstallErrorMessage(new Error('Exited with code 1: Error: cannot re-use a name that is still in use'));
            expect(message).to.equal('Error: cannot re-use a name that is still in use');
        });

        test('does not chop characters when there is no exit-code wrapper', () => {
            expect(cleanInstallErrorMessage(new Error('spawn helm ENOENT'))).to.equal('spawn helm ENOENT');
        });

        test('handles non-Error inputs without throwing', () => {
            expect(cleanInstallErrorMessage(undefined)).to.equal('undefined');
            expect(cleanInstallErrorMessage('plain failure')).to.equal('plain failure');
        });
    });

    suite('installHelmChart', () => {
        const installEvent = {
            data: { name: 'my-release', repoName: 'repo', chartName: 'chart', version: '1.0.0', yamlValues: '' },
        };

        test('rejects a duplicate release name before installing', async () => {
            sandbox.stub(ToolsConfig, 'detect').resolves('helm');
            sandbox.stub(ChildProcessUtil.prototype, 'execute').resolves({
                error: undefined,
                stderr: '',
                stdout: JSON.stringify([{ name: 'my-release', namespace: 'ns1', chart: 'chart-1.0.0' }]),
            });

            await HelmCommand.installHelmChart(installEvent);

            // inline error on the Name field, with the namespace from the cluster
            expect(postMessage).to.have.been.calledWith(sinon.match({
                action: 'validatedName',
                data: sinon.match(/already exists in namespace 'ns1'/),
            }));
            // spinner reset + status Alert
            expect(postMessage).to.have.been.calledWith(sinon.match({
                action: 'installStatus',
                data: sinon.match({ error: true, message: sinon.match(/already exists/) }),
            }));
        });
    });
});
