/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/

import * as chai from 'chai';
import * as sinon from 'sinon';
import sinonChai from 'sinon-chai';
import * as vscode from 'vscode';
import { REDHAT_ACCOUNT_EXTENSION_ID } from '../../../src/util/redhatAccount';
import ClusterViewLoader from '../../../src/webview/cluster/clusterViewLoader';

const { expect } = chai;
chai.use(sinonChai);

suite('webview/cluster/clusterViewLoader', () => {
    let sandbox: sinon.SinonSandbox;
    let postMessage: sinon.SinonStub;
    let listener!: (event: { action?: string }) => Promise<unknown>;
    let disposePanel!: () => void;

    const stubAccountSession = (options: { installed: boolean; rejects?: Error }): sinon.SinonStub => {
        const realGetExtension = vscode.extensions.getExtension;
        const getSession = options.rejects
            ? sandbox.stub<any, any>(vscode.authentication, 'getSession').rejects(options.rejects)
            : sandbox.stub<any, any>(vscode.authentication, 'getSession').resolves(undefined);
        sandbox.stub<any, any>(vscode.extensions, 'getExtension').callsFake(
            (extensionId: string) => extensionId === REDHAT_ACCOUNT_EXTENSION_ID
                ? (options.installed ? {} as vscode.Extension<unknown> : undefined)
                : realGetExtension(extensionId),
        );
        sandbox.stub<any, any>(vscode.window, 'showErrorMessage').resolves(undefined);
        return getSession;
    };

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
                onDidReceiveMessage: (callback: (event: { action?: string }) => Promise<unknown>): { dispose(): void } => {
                    listener = callback;
                    return { dispose(): void { /* no-op */ } };
                },
                asWebviewUri: (uri: vscode.Uri): vscode.Uri => uri,
                cspSource: 'vscode-webview-test',
                html: '',
            },
        } as unknown as vscode.WebviewPanel;
        sandbox.stub(vscode.window, 'createWebviewPanel').returns(fakePanel);
        await ClusterViewLoader.loadView('Add OpenShift Cluster');
    });

    teardown(() => {
        disposePanel(); // reset the module-level panel so every test builds a fresh one
        sandbox.restore();
    });

    test('asks the webview to sign in when the Red Hat Authentication extension is missing', async () => {
        stubAccountSession({ installed: false });

        await listener({ action: 'sandboxCheckAuthSession' });

        expect(postMessage).to.have.been.calledWith(sinon.match({ action: 'sandboxPageLoginRequired' }));
    });

    test('falls back to the login view when the session check fails unexpectedly', async () => {
        stubAccountSession({ installed: true, rejects: new Error('Something unexpected happened') });

        await listener({ action: 'sandboxCheckAuthSession' });

        expect(postMessage).to.have.been.calledWith(sinon.match({ action: 'sandboxPageLoginRequired' }));
    });

    test('asks the webview to sign in when a sandbox login is requested without the extension', async () => {
        stubAccountSession({ installed: false });

        await listener({ action: 'sandboxLoginRequest' });

        expect(postMessage).to.have.been.calledWith(sinon.match({ action: 'sandboxPageLoginRequired' }));
    });
});
