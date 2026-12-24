/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/

import * as chai from 'chai';
import * as sinon from 'sinon';
import sinonChai from 'sinon-chai';
import * as vscode from 'vscode';
import { REDHAT_CLOUD_PROVIDER } from '../../../src/cloudProvider/redhatCloudProvider';
import { REDHAT_ACCOUNT_EXTENSION_ID } from '../../../src/util/redhatAccount';

const { expect } = chai;
chai.use(sinonChai);

suite('cloudProvider/redhatCloudProvider', () => {
    let sandbox: sinon.SinonSandbox;

    // All the paths under test take the "session is null" early-return branch,
    // so no cluster access and no sandbox API request is ever attempted.
    const stubAccountExtensionMissing = (): sinon.SinonStub => {
        const realGetExtension = vscode.extensions.getExtension;
        const getSession = sandbox.stub<any, any>(vscode.authentication, 'getSession').resolves(undefined);
        sandbox.stub<any, any>(vscode.extensions, 'getExtension').callsFake(
            (extensionId: string) => extensionId === REDHAT_ACCOUNT_EXTENSION_ID
                ? undefined
                : realGetExtension(extensionId),
        );
        sandbox.stub<any, any>(vscode.window, 'showErrorMessage').resolves(undefined);
        return getSession;
    };

    setup(() => {
        sandbox = sinon.createSandbox();
    });

    teardown(() => {
        sandbox.restore();
    });

    test('cloud view shows sign-in items when the Red Hat Authentication extension is missing', async () => {
        const getSession = stubAccountExtensionMissing();

        const items = await REDHAT_CLOUD_PROVIDER.treeDataProvider.getChildren(undefined);
        const labels = (items ?? []).map((item) => String(item.label));

        expect(labels).to.include('Sign in to Red Hat');
        expect(labels).to.include('Create Red Hat Account');
        expect(getSession).to.not.have.been.called;
    });

    test('sandbox signup command exits early without the Red Hat Authentication extension', async () => {
        const getSession = stubAccountExtensionMissing();

        await vscode.commands.executeCommand('openshift.sandbox.signup');

        expect(getSession).to.not.have.been.called;
    });

    test('cloud login command exits early without the Red Hat Authentication extension', async () => {
        const getSession = stubAccountExtensionMissing();

        await vscode.commands.executeCommand('cloud.redhat.login');

        expect(getSession).to.not.have.been.called;
    });

    test('sandbox dashboard command exits early without the Red Hat Authentication extension', async () => {
        const getSession = stubAccountExtensionMissing();

        await vscode.commands.executeCommand('openshift.sandbox.open.dashboard');

        expect(getSession).to.not.have.been.called;
    });
});
