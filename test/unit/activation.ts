/*-----------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See LICENSE file in the project root for license information.
 *-----------------------------------------------------------------------------------------------*/
/* eslint-disable no-console */
import { strict as assert } from 'assert';
import * as vscode from 'vscode';

suite('Extension activation', function() {
    test('Extension is activated', async function() {
        this.timeout(120_000);

        // Log the list of installed extensions only in verbose mode: it is only needed
        // when debugging activation problems and it otherwise clutters the test results
        if (process.env.VERBOSE) {
            console.log('Installed extensions:', vscode.extensions.all.map(e => e.id));
        }

        // "redhat.vscode-redhat-account" extension isn't required anymore
        // This extension, if not installed, will be suggested for installation only
        // when RH SSO Auth is going to be used to authenticate
        const accExt = vscode.extensions.getExtension('redhat.vscode-redhat-account');
        if (accExt) {
            // ...but we still try activating it if it's already installed
            await accExt.activate();
        } else {
            if (process.env.VERBOSE) {
                console.log('Optional RH Account extension is NOT installed');
            }
        }

        const ext = vscode.extensions.getExtension('redhat.vscode-openshift-connector');
        assert.ok(ext, 'Extension "redhat.vscode-openshift-connector" not found');
        await ext.activate();

        await vscode.commands.executeCommand('openshift.output');
    });
});
