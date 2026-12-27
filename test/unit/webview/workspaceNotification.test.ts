/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/

import * as chai from 'chai';
import * as sinon from 'sinon';
import sinonChai from 'sinon-chai';
import * as vscode from 'vscode';
import {
    getWorkspaceFolderPaths,
    notifyExistingComponentNotInWorkspace,
    resetNotifiedComponentFolders,
} from '../../../src/webview/common-ext/workspaceNotification';
import { ValidationResult, ValidationStatus } from '../../../src/webview/common/validationResult';

const { expect } = chai;
chai.use(sinonChai);

suite('webview/common-ext/workspaceNotification', () => {
    let sandbox: sinon.SinonSandbox;
    let showInformationMessage: sinon.SinonStub;
    let updateWorkspaceFolders: sinon.SinonStub;
    let executeCommand: sinon.SinonStub;

    const existingComponent = '/ws/some-component';

    const flaggedResult: ValidationResult = {
        status: ValidationStatus.error,
        message: `A component already exists in ${existingComponent} but it is not in the workspace`,
        existingComponentNotInWorkspace: existingComponent,
    };

    setup(() => {
        sandbox = sinon.createSandbox();
        showInformationMessage = sandbox.stub<any, any>(vscode.window, 'showInformationMessage').resolves(undefined);
        updateWorkspaceFolders = sandbox.stub<any, any>(vscode.workspace, 'updateWorkspaceFolders');
        executeCommand = sandbox.stub<any, any>(vscode.commands, 'executeCommand').resolves(undefined);
        resetNotifiedComponentFolders();
    });

    teardown(() => {
        sandbox.restore();
        resetNotifiedComponentFolders();
    });

    test('stays silent when the validation result has no existing component', async () => {
        await notifyExistingComponentNotInWorkspace({ status: ValidationStatus.ok, message: 'ok' });

        expect(showInformationMessage).to.not.have.been.called;
        expect(updateWorkspaceFolders).to.not.have.been.called;
    });

    test('notifies only once for the same folder', async () => {
        await notifyExistingComponentNotInWorkspace(flaggedResult);
        await notifyExistingComponentNotInWorkspace(flaggedResult);

        expect(showInformationMessage).to.have.been.calledOnce;
        expect(updateWorkspaceFolders).to.not.have.been.called;
    });

    test('adds the folder to the workspace and refreshes when accepted', async () => {
        showInformationMessage.resolves('Add to Workspace');

        await notifyExistingComponentNotInWorkspace(flaggedResult);

        expect(updateWorkspaceFolders).to.have.been.calledOnce;
        expect(updateWorkspaceFolders.firstCall.args[2].uri.fsPath).to.equal(vscode.Uri.file(existingComponent).fsPath);
        expect(executeCommand).to.have.been.calledWith('openshift.componentsView.refresh');
    });

    test('does not touch the workspace when the notification is dismissed', async () => {
        showInformationMessage.resolves(undefined);

        await notifyExistingComponentNotInWorkspace(flaggedResult);

        expect(updateWorkspaceFolders).to.not.have.been.called;
        expect(executeCommand).to.not.have.been.called;
    });

    test('resetNotifiedComponentFolders allows notifying the same folder again', async () => {
        await notifyExistingComponentNotInWorkspace(flaggedResult);
        resetNotifiedComponentFolders();
        showInformationMessage.resetHistory();

        await notifyExistingComponentNotInWorkspace(flaggedResult);

        expect(showInformationMessage).to.have.been.calledOnce;
    });

    test('getWorkspaceFolderPaths returns the fs paths of the workspace folders', () => {
        const expected = vscode.workspace.workspaceFolders?.map((wsFolder) => wsFolder.uri.fsPath) ?? [];

        expect(getWorkspaceFolderPaths()).to.deep.equal(expected);
    });
});
