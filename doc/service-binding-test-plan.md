# Service Binding Test Plan — PR #6293 (CRW-12591)

Manual test / demo checklist for [#6293 — Migrate the Bind Service feature to the servicebinding.io API](https://github.com/redhat-developer/vscode-openshift-tools/pull/6293)
(closes [#4682](https://github.com/redhat-developer/vscode-openshift-tools/issues/4682)).

- **Branch:** `feature/CRW-12591-migrage-service-binding-operator` (this plan tracks the PR head; it is amended in place, so no commit hash is embedded here)
- **Binding mode:** **projection** — the local kind cluster does not serve the
  `servicebinding.io` ServiceBinding CRD (same as CI: no Service Binding Operator is
  installed), so `BindableService.addBinding()` takes the client-side projection branch
  (Secret volume + mount at `/bindings/<name>` + `SERVICE_BINDING_ROOT` env).
- **Cluster:** local [kind](https://kind.sigs.k8s.io/) cluster `kind`
- **Scope:** happy path only — bind → prove it works → list → remove → re-apply —
  walked through the extension's own UI so it doubles as a demo/screencast.
  **Nothing in this plan needs an operator** — that is this PR's message. Creating
  a service is deliberately out of scope: the *Create Operator-Backed Service*
  flow is exercised by the automated UI test in CI
  (`test/ui/suite/bindableService.ts`), and no public chart provides a bindable
  service without an operator (§1.2).

> **How to use:** every step says what to open or run and what to **Confirm** before
> moving on; captured screenshots are embedded inline (files in `doc/images/`),
> and §6 lists the remaining screencast beats. Run commands from the repo root of
> the PR branch. Record outcomes in the results log (§7).

> **Why kind and not the OpenShift Sandbox:** on the Sandbox the user cannot
> `list`/`get` `customresourcedefinitions` cluster-wide (HTTP 403). The extension
> tolerates that and gets an empty CRD list, but `collectBindableKinds()` iterates
> **only** over the CRD list — the `servicebinding.io/controller=true` ClusterRole
> signal is just a filter inside that loop — so discovery always yields
> *"No bindable services are available"*, even though the cluster has a bindable
> service (external-secrets). On kind we are cluster-admin and everything is readable.

---

## 1. Prerequisites — cluster setup

### 1.1 Prepare the Kind cluster

The scenario runs against a local Kind cluster named `kind`. The steps below work on
any OS and from any starting state — skip whatever you already have:

```bash
# 0) prerequisites: Kind + a container runtime it can drive (Docker or Podman),
#    and kubectl —
#    https://kind.sigs.k8s.io/docs/user/quick-start/#installation
#    https://kubernetes.io/docs/tasks/tools/
kind get clusters                      # lists existing clusters

# 1) create the cluster only if "kind" is not listed above
kind create cluster --name kind

# 2) export/refresh the kubeconfig — Kind writes a random API port on every
#    cluster start, so always re-run this after creating or restarting a cluster
kind export kubeconfig --name kind

# 3) point kubectl (and the extension) at it
kubectl config use-context kind-kind
kubectl --context kind-kind get nodes  # expect: node Ready
```

> If your cluster has a different name, either rename it or replace `--name kind` /
> `kind-kind` everywhere below. On Windows run the commands in WSL or as their
> PowerShell equivalents.

### 1.2 Install the bindable-service fixture

The demo needs one **bindable** service. No mainstream chart implements the
Provisioned Service pattern, so the plan uses the same fixture the PR's tests use —
a CRD whose schema declares `.status.binding.name`, plus a CR pointing at an existing
Secret. No operator involved
(`test/fixtures/servicebinding/uibindingservice-crd.yaml`):

```bash
# 1) the CRD — discovered via the CRD-schema signal
kubectl apply -f test/fixtures/servicebinding/uibindingservice-crd.yaml
kubectl wait --for=condition=Established crd/uibindingservices.tools.openshift-toolkit.dev --timeout=60s
#    → condition Established

# 2) the Secret the fixture CR will reference
kubectl create secret generic ui-binding-secret --from-literal=type=ui-fixture
#    → secret/ui-binding-secret created

# 3) the Provisioned Service instance
kubectl apply -f - <<'EOF'
apiVersion: tools.openshift-toolkit.dev/v1
kind: UiBindingService
metadata:
  name: ui-binding-service
spec: {}
status:
  binding:
    name: ui-binding-secret
EOF
#    → uibindingservice.tools.openshift-toolkit.dev/ui-binding-service created
```

### 1.3 Verify prerequisites

Run every check — all must confirm before continuing:

```bash
kubectl get crd uibindingservices.tools.openshift-toolkit.dev   # Established
kubectl get uibindingservice ui-binding-service -o jsonpath='{.status.binding.name}{"\n"}'   # → ui-binding-secret
kubectl get secret ui-binding-secret                            # exists
kubectl get crd servicebindings.servicebinding.io               # NotFound → confirms projection mode
```

> No OLM, no Service Binding Operator, no other operator is installed anywhere in
> this plan — that is the message of this PR.

---

## 2. Prerequisites — extension

**Do not use F5 (Extension Development Host)** — the webviews (Create Component,
Add Service Binding) do not render there for technical reasons.
Build a VSIX and install it as a regular extension:

```bash
# on the PR branch, from the repo root
npx @vscode/vsce package -o openshift-toolkit-crw12591.vsix

code --install-extension openshift-toolkit-crw12591.vsix
# or in VS Code: Extensions view → ⋯ → Install from VSIX...
```

- `vsce package` runs `vscode:prepublish` (lint + production build + tool
  bundling) — expect it to take a few minutes.
- If a marketplace build of the extension is installed, uninstall it first so the
  VSIX version wins (same extension id).
- Reload the window after installing.
- Sanity check: the Extensions view shows the locally built version, and the command
  palette contains **`OpenShift: Bind Service`** and **`OpenShift: Remove Service
  Binding`** (the latter new in this PR).

---

## 3. Component setup

1. Command palette → **`OpenShift: Create Component`** → the *Create Component*
   webview opens (devfile registry, `https://registry.devfile.io`).
2. Pick a starter project (the UI test uses **`nodejs-starter`**), a local
   folder and a project on the kind cluster → finish the wizard.
   - **Do not** clone from git — the component must come from the devfile
     registry flow above.
   **Confirm:** the component appears in the **Components** view.
3. Make sure the extension's active project/namespace points at the kind cluster
   (kind contexts default to `default`), e.g. **`OpenShift: Change Active Project`**.
4. Right-click the component → **Start Dev** and wait for the label
   **`(dev running)`**.
   **Confirm:**
   ```bash
   kubectl get pods -l component=nodejs-starter    # expect: Running
   ```

   Two preconditions are checked by the code and by the PR's UI test:

   - **Menu gating** — *Bind Service* / *Remove Service Binding* appear only when
     the component's context value matches `dep-nrn`/`dep-run` (any component
     whose devfile supports `deploy` carries `dep-nrn` before it is deployed).
   - **Running pod** — `addBinding()` resolves the workload through a pod labelled
     `component=<name>` (`getWorkloadByComponent`), so the component must be in
     dev running (or deployed) state, otherwise binding fails with
     *"No pod found for component '<name>'"*.

---

## 4. Scenario steps (happy path)

Do each step, **Confirm** its outcome, then move on; record results in §7.

### 4.1 Bind Service (webview)

1. **Right-click** the component (`nodejs-starter (dev running)`) → **Bind Service**.

   ![Context menu on `nodejs-starter (dev running)` with `Bind Service` highlighted; terminal shows the component pod Running](images/01-component-dev-running.png)

   **Confirm:** progress notification `Getting bindable services`.
2. **Confirm:** the **Add Service Binding** webview opens —
   *Bind Service to `nodejs-starter`* — no "No bindable services are available" error.
3. **Open** the **Service to Bind** dropdown.
   **Confirm:** exactly one entry, formatted with the kind prefix added by this PR:
   `UiBindingService: default/ui-binding-service`.

   ![Add Service Binding webview with the dropdown open showing `UiBindingService: default/ui-binding-service` and the binding-name validation banner](images/02-bind-dropdown.png)
4. In **Binding Name**, first type `Bad_Name!`.
   **Confirm:** inline validation `You must set a valid binding name`; the submit
   button stays disabled. Then set `test-binding`.

   ![Add Service Binding form filled in: binding name `test-binding`, service selected, `nodejs-starter` workload highlighted](images/03-bind-form-workload-selected.png)
5. **Submit**.
   **Confirm:** progress `Adding binding service test-binding`, then notification
   `Service binding 'test-binding' was created successfully.`

   ![Success notification `Service binding 'test-binding' was created successfully.` with the new node under Service Bindings](images/04-bind-success.png)

**Verify (projection mode):**

```bash
# a) recorded in the component state file
cat nodejs-starter/.openshift-toolkit/bindstate.json
#    → name: test-binding, mode: "projection", secretName: ui-binding-secret,
#      service: {apiVersion: tools.openshift-toolkit.dev/v1, kind: UiBindingService, ...},
#      workload: {kind: Deployment, name: <workload>}    ← pins the re-apply target

# a2) the pinned name must be the component's actual workload
kubectl get deploy -l component=nodejs-starter -o jsonpath='{.items[0].metadata.name}{"\n"}'
#    → must equal workload.name from (a)

# b) projected onto the workload
kubectl get deploy -l component=nodejs-starter -o yaml | grep -E 'servicebinding-test-binding|SERVICE_BINDING_ROOT|/bindings'
#    → volume "servicebinding-test-binding" (secret ui-binding-secret),
#      mountPath /bindings/test-binding (readOnly), env SERVICE_BINDING_ROOT=/bindings

# c) visible inside the running pod
kubectl exec deploy/nodejs-starter -- ls /bindings/test-binding
#    → type (and any other keys of ui-binding-secret)
```

### 4.2 Prove the binding actually works

A binding is only useful if the workload can discover and read the service's
data. Run these inside the component's own container (replace
`deploy/nodejs-starter` with the name from §4.1 (a2) if it differs):

1. **The value is present** — real content, not just a mount:
   ```bash
   kubectl exec deploy/nodejs-starter -- cat /bindings/test-binding/type
   #    → ui-fixture
   ```
2. **The app can discover it** — the spec's convention:
   ```bash
   kubectl exec deploy/nodejs-starter -- sh -c 'echo $SERVICE_BINDING_ROOT'
   #    → /bindings — injected into every container of the workload;
   #      without the binding this variable does not exist
   ```
3. **Read it as application code would** — Node in the app container, using the
   app's own environment:
   ```bash
   kubectl exec deploy/nodejs-starter -- node -e \
     'const fs=require("fs");console.log(fs.readFileSync(process.env.SERVICE_BINDING_ROOT+"/test-binding/type","utf8"))'
   #    → ui-fixture
   ```

**Optional — the projection is live, not a one-shot copy** (credential
rotation, per the spec): update the Secret and watch the file change in the
running pod **without re-binding or restarting**:

```bash
kubectl create secret generic ui-binding-secret --from-literal=type=rotated --dry-run=client -o yaml | kubectl apply -f -
sleep 60    # kubelet refreshes projected secret volumes on its sync loop
kubectl exec deploy/nodejs-starter -- cat /bindings/test-binding/type
#    → rotated
```

> If you ran the rotation beat, restore the original value afterwards
> (`type=ui-fixture`) so the later steps show the documented content.

### 4.3 List service bindings

1. **Expand** the component in the **OpenShift Components** view.
   **Confirm:** a **Service Bindings** child node exists and contains
   `test-binding`.

   ![Service Bindings node with `test-binding`; tooltip shows Name, Service, Secret and `Mode: workload projection`](images/05-binding-listed-tooltip.png)

### 4.4 Remove the service binding (from the binding node)

1. **Right-click** `test-binding` under *Service Bindings* → **Remove Service
   Binding** (the binding is preselected — no quick-pick dialog).

   ![Context menu on the `test-binding` node offering `Remove Service Binding`](images/06-remove-binding-menu.png)

   **Confirm:** progress `Removing service binding test-binding`, then
   `Service binding 'test-binding' was removed successfully.`
2. **Confirm:** the entry disappears from the Components view.

   ![Removal success notification with the Service Bindings node gone from the Components view](images/07-binding-removed.png)
3. **Verify:**
   ```bash
   cat nodejs-starter/.openshift-toolkit/bindstate.json      # record gone (empty list)
   kubectl get deploy -o yaml | grep -E 'servicebinding-test-binding|SERVICE_BINDING_ROOT|/bindings'   # no matches
   kubectl exec deploy/nodejs-starter -- ls /bindings 2>/dev/null || echo "no /bindings"              # gone
   kubectl exec deploy/nodejs-starter -- cat /bindings/test-binding/type 2>/dev/null || echo "no binding data"   # data gone too
   ```

### 4.5 Remove via the component menu (quick-pick path)

1. Re-run §4.1 to recreate the binding (also proves idempotent re-add).
2. **Right-click** the **component** → **Remove Service Binding**.
   **Confirm:** quick-pick `Select the service binding to remove` lists
   `test-binding` → select it → same success notification and cleanup as §4.4.
3. If no bindings are recorded, the command reports
   `No service bindings are recorded for this component.` (instead of throwing).

### 4.6 Re-deploy re-applies projection bindings (regression check)

1. Run §4.1 once more (`test-binding` present), capture the **before** state, then
   restart the workload:
   ```bash
   kubectl get deploy -o yaml | grep -E 'servicebinding-test-binding|SERVICE_BINDING_ROOT'   # before
   ```
   **Stop Dev** → **Start Dev** (or *Undeploy* → *Deploy*).
2. **Confirm:** after the workload is (re)applied, the binding is projected again
   automatically from `bindstate.json` — no manual re-bind needed — and **no**
   warning `Service binding 'test-binding' could not be matched to a workload in
   the deploy manifest…` appears: this component has a single workload, so the
   recorded `workload` either matches it or falls back to it silently.
   **after** — the same grep shows the volume again.
3. **Verify:** the three commands from §4.1 (a–c) pass again.
4. **Confirm:** the projection lands on the component's workload only. With a
   single-workload manifest, "pinned" and "applied to all" are equivalent — the
   strict multi-workload targeting and the warning branch are covered by unit
   tests (§5), not by this happy-path scenario. When using the *Deploy* path
   instead of a dev restart, a workload rename between bind and deploy is
   expected to hit that silent single-workload fallback — still no warning.

---

## 5. Automated test commands

```bash
# unit tests — includes bindingProjection, bindingStateFile, bindableService and
# the patchServiceBindings workload-pinning suites
# (unset ELECTRON_RUN_AS_NODE when running from an Electron-integrated terminal)
unset ELECTRON_RUN_AS_NODE && npm test

# integration tests — run against the current kubectl context (kind with the
# fixture from §1.2); they install/remove their own fixture
npm run test-integration

# full UI suite incl. bindableServiceTest: drives the Create Operator-Backed
# Service flow (CNPG), the bind/list/remove flow and Start/Stop Dev against kind
xvfb-run --server-args="-screen 0 1920x1080x24" npm run public-ui-kind-test
```

---

## 6. Screencast capture points

Ordered beat list for the recording (the stills above are already embedded):

1. **§4.1 steps 1–4** — bind webview with the `UiBindingService: …` dropdown entry
   and the binding-name validation message.
2. **§4.1 step 5** — success notification + resulting `bindstate.json` (a),
   including the `workload` field.
3. **§4.2** — proving it works: `cat` of the bound value inside the pod (and the
   optional rotation beat — the value flips with no re-bind).
4. **§4.6** — `kubectl get deploy -o yaml` before/after redeploy showing the
   re-applied `servicebinding-test-binding` volume — the headline behavior of
   this PR.
5. **§4.4** — removal: entry vanishes from the Components view, volume/record/
   data gone.

> The repo contains `images/walkthrough/addServiceBinding.gif` (added by PR #2803)
> showing the older SBO-based flow — it is not referenced by any walkthrough and
> is outdated; record fresh media per this section instead.

---

## 7. Results log

| # | Step | Date | Result (✅/❌) | Notes |
|---|------|------|---------------|-------|
| 1 | §1 cluster prerequisites | | | |
| 2 | §2 VSIX build + install | | | |
| 3 | §3 component create + dev running | | | |
| 4 | 4.1 Bind Service (webview + projection) | | | |
| 5 | 4.2 Prove the binding works (value in pod) | | | |
| 6 | 4.3 List bindings | | | |
| 7 | 4.4 Remove from binding node | | | |
| 8 | 4.5 Remove via component menu (quick-pick) | | | |
| 9 | 4.6 Re-deploy re-applies bindings (pinned, no warning) | | | |
| 10 | §5 automated suites | | | |
