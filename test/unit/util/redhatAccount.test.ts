/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/

import * as chai from 'chai';
import pq from 'proxyquire';
import * as sinon from 'sinon';
import sinonChai from 'sinon-chai';
import * as vscode from 'vscode';
import { REDHAT_ACCOUNT_EXTENSION_ID } from '../../../src/util/redhatAccount';

const { expect } = chai;
chai.use(sinonChai);

suite('util/redhatAccount', () => {
    let sandbox: sinon.SinonSandbox;

    // proxyquire re-executes the module on every call, giving each test a
    // fresh instance with its own notification-dedupe state
    const freshAccount = (): typeof import('../../../src/util/redhatAccount') =>
        pq('../../../src/util/redhatAccount', {});

    setup(() => {
        sandbox = sinon.createSandbox();
    });

    teardown(() => {
        sandbox.restore();
    });

    test('reports available and stays silent when the extension is installed', async () => {
        const account = freshAccount();
        sandbox.stub(vscode.extensions, 'getExtension').returns({} as vscode.Extension<unknown>);
        const notify = sandbox.stub(vscode.window, 'showErrorMessage');

        expect(await account.ensureRedHatAccount()).to.be.true;
        expect(notify).to.not.have.been.called;
    });

    test('notifies exactly once when the extension is missing', async () => {
        const account = freshAccount();
        sandbox.stub(vscode.extensions, 'getExtension').returns(undefined);
        const notify = sandbox.stub(vscode.window, 'showErrorMessage').resolves(undefined);

        expect(await account.ensureRedHatAccount()).to.be.false;
        expect(await account.ensureRedHatAccount()).to.be.false;

        expect(notify).to.have.been.calledOnce;
        expect(notify.firstCall.args[0]).to.contain(REDHAT_ACCOUNT_EXTENSION_ID);
    });

    test('Install action runs workbench.extensions.installExtension', async () => {
        const account = freshAccount();
        sandbox.stub(vscode.extensions, 'getExtension').returns(undefined);
        sandbox.stub<any, any>(vscode.window, 'showErrorMessage').resolves('Install');
        const command = sandbox.stub(vscode.commands, 'executeCommand').resolves();

        await account.ensureRedHatAccount();

        expect(command).to.have.been.calledWith('workbench.extensions.installExtension', REDHAT_ACCOUNT_EXTENSION_ID);
    });

    test('falls back to a manual-install message when the install fails', async () => {
        const account = freshAccount();
        sandbox.stub(vscode.extensions, 'getExtension').returns(undefined);
        const notify = sandbox.stub<any, any>(vscode.window, 'showErrorMessage');
        notify.onFirstCall().resolves('Install');
        notify.onSecondCall().resolves(undefined);
        sandbox.stub(vscode.commands, 'executeCommand').rejects(new Error('extension not found'));

        const available = await account.ensureRedHatAccount(); // must not throw

        expect(available).to.be.false;
        expect(notify).to.have.been.calledTwice;
        expect(notify.secondCall.args[0]).to.contain('manually');
    });

    test('Learn More action opens the extension page and re-shows the notification', async () => {
        const account = freshAccount();
        sandbox.stub(vscode.extensions, 'getExtension').returns(undefined);
        const notify = sandbox.stub<any, any>(vscode.window, 'showErrorMessage');
        notify.resolves(undefined);          // 2nd (re-shown) toast: user dismisses it
        notify.onFirstCall().resolves('Learn More');
        const command = sandbox.stub(vscode.commands, 'executeCommand').resolves();

        await account.ensureRedHatAccount();

        expect(command).to.have.been.calledWith('extension.open', REDHAT_ACCOUNT_EXTENSION_ID);
        expect(notify).to.have.been.calledTwice;
        expect(notify.secondCall.args[0]).to.contain(REDHAT_ACCOUNT_EXTENSION_ID);
    });

    test('Learn More falls back to the repository page when the extension page cannot be opened', async () => {
        const account = freshAccount();
        sandbox.stub(vscode.extensions, 'getExtension').returns(undefined);
        const notify = sandbox.stub<any, any>(vscode.window, 'showErrorMessage');
        notify.resolves(undefined);
        notify.onFirstCall().resolves('Learn More');
        const command = sandbox.stub(vscode.commands, 'executeCommand');
        command.withArgs('extension.open', REDHAT_ACCOUNT_EXTENSION_ID).rejects(new Error('Extension not found'));
        command.resolves();

        await account.ensureRedHatAccount();
        await new Promise((resolve) => { setTimeout(resolve, 0); }); // let the fallback settle

        expect(command).to.have.been.calledWith('vscode.open', sinon.match.instanceOf(vscode.Uri));
        expect(notify).to.have.been.calledTwice;
    });

    test('session helper returns null without calling getSession when the extension is missing', async () => {
        const account = freshAccount();
        sandbox.stub(vscode.extensions, 'getExtension').returns(undefined);
        const notify = sandbox.stub(vscode.window, 'showErrorMessage').resolves(undefined);
        const getSession = sandbox.stub(vscode.authentication, 'getSession');

        expect(await account.getRedHatAccountSession({ createIfNone: true })).to.be.null;

        expect(getSession).to.not.have.been.called;
        expect(notify).to.have.been.calledOnce;
    });

    test('session helper returns null and notifies once when the auth provider is unavailable', async () => {
        const account = freshAccount();
        sandbox.stub(vscode.extensions, 'getExtension').returns({} as vscode.Extension<unknown>);
        const notify = sandbox.stub(vscode.window, 'showErrorMessage').resolves(undefined);
        sandbox.stub(vscode.authentication, 'getSession')
            .rejects(new Error('No authentication provider is available with the id \'redhat-account-auth\''));

        expect(await account.getRedHatAccountSession({ createIfNone: true })).to.be.null;
        expect(await account.getRedHatAccountSession({ createIfNone: true })).to.be.null;

        expect(notify).to.have.been.calledOnce;
    });

    test('session helper rethrows unexpected authentication errors', async () => {
        const account = freshAccount();
        sandbox.stub(vscode.extensions, 'getExtension').returns({} as vscode.Extension<unknown>);
        const notify = sandbox.stub(vscode.window, 'showErrorMessage');
        const unexpected = new Error('Something unexpected happened');
        sandbox.stub(vscode.authentication, 'getSession').rejects(unexpected);

        let caught: unknown;
        try {
            await account.getRedHatAccountSession({ createIfNone: false });
        } catch (err) {
            caught = err;
        }

        expect(caught).to.equal(unexpected);
        expect(notify).to.not.have.been.called;
    });

    test('delegates to authentication.getSession when the provider is available', async () => {
        const account = freshAccount();
        sandbox.stub(vscode.extensions, 'getExtension').returns({} as vscode.Extension<unknown>);
        const notify = sandbox.stub(vscode.window, 'showErrorMessage');
        const session = {
            id: 'session-id',
            accessToken: 'token',
            account: { id: 'user', label: 'User' },
            scopes: ['openid'],
        } as vscode.AuthenticationSession;
        const getSession = sandbox.stub(vscode.authentication, 'getSession').resolves(session);

        const result = await account.getRedHatAccountSession({ createIfNone: true });

        expect(result).to.equal(session);
        expect(getSession).to.have.been.calledWith('redhat-account-auth', ['openid'], { createIfNone: true });
        expect(notify).to.not.have.been.called;
    });
});
