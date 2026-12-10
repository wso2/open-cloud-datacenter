# keyvault

The Key Vault operator (keyvault-operator). It backs dc-api's Key Vault
resource with per-tenant OpenBao.

## Description

Two namespaced CRDs in `keyvault.opencloud.wso2.com/v1alpha1`:

- `KeyVaultBackend`: one per tenant, a per-tenant OpenBao HA (Raft) cluster
  that the operator runs as a StatefulSet and initialises and unseals.
- `KeyVaultInstance`: a user-facing vault, a KV-v2 mount plus an AppRole
  scoped to it inside the tenant's Backend.

dc-api never talks to OpenBao to provision: its `internal/providers/kvi`
driver creates and reads these CRs, so its CRD identity must match
`api/v1alpha1` here.

## In this project

- Runs on the Harvester host cluster, deployed by Flux from
  `flux/platform/keyvault-operator/base`. That base carries copies of the two
  CRDs in `config/crd/bases/`; keep them in step after `make manifests`. The
  reference consumer deletes the CRDs from its Flux build and leaves them to
  Terraform, so Flux never prunes CRDs that hold live CRs.
- The published image (`ghcr.io/<owner>/keyvault-operator`) is built and
  released from the `keyvault/` directory on the `operators` branch
  (`keyvault/vX.Y.Z` tags), not from this directory. A change made here ships
  only once it is mirrored there.

## Getting Started

### Prerequisites
- go version v1.25.7+
- docker version 17.03+.
- kubectl version v1.11.3+.
- Access to a Kubernetes v1.11.3+ cluster.

### To Deploy on the cluster
**Build and push your image to the location specified by `IMG`:**

```sh
make docker-build docker-push IMG=<some-registry>/keyvault:tag
```

**NOTE:** This image ought to be published in the personal registry you specified.
And it is required to have access to pull the image from the working environment.
Make sure you have the proper permission to the registry if the above commands don’t work.

**Install the CRDs into the cluster:**

```sh
make install
```

**Deploy the Manager to the cluster with the image specified by `IMG`:**

```sh
make deploy IMG=<some-registry>/keyvault:tag
```

> **NOTE**: If you encounter RBAC errors, you may need to grant yourself cluster-admin
privileges or be logged in as admin.

**Create instances of your solution**
You can apply the samples (examples) from the config/sample:

```sh
kubectl apply -k config/samples/
```

>**NOTE**: Ensure that the samples has default values to test it out.

### To Uninstall
**Delete the instances (CRs) from the cluster:**

```sh
kubectl delete -k config/samples/
```

**Delete the APIs(CRDs) from the cluster:**

```sh
make uninstall
```

**UnDeploy the controller from the cluster:**

```sh
make undeploy
```

## Project Distribution

Following the options to release and provide this solution to the users.

### By providing a bundle with all YAML files

1. Build the installer for the image built and published in the registry:

```sh
make build-installer IMG=<some-registry>/keyvault:tag
```

**NOTE:** The makefile target mentioned above generates an 'install.yaml'
file in the dist directory. This file contains all the resources built
with Kustomize, which are necessary to install this project without its
dependencies.

2. Using the installer

Users can just run 'kubectl apply -f <URL for YAML BUNDLE>' to install
the project, i.e.:

```sh
kubectl apply -f https://raw.githubusercontent.com/<org>/keyvault/<tag or branch>/dist/install.yaml
```

### By providing a Helm Chart

1. Build the chart using the optional helm plugin

```sh
kubebuilder edit --plugins=helm/v2-alpha
```

2. See that a chart was generated under 'dist/chart', and users
can obtain this solution from there.

**NOTE:** If you change the project, you need to update the Helm Chart
using the same command above to sync the latest changes. Furthermore,
if you create webhooks, you need to use the above command with
the '--force' flag and manually ensure that any custom configuration
previously added to 'dist/chart/values.yaml' or 'dist/chart/manager/manager.yaml'
is manually re-applied afterwards.

## Contributing

See [`AGENTS.md`](AGENTS.md) for the kubebuilder layout and the regenerate/test
loop (`make manifests generate`, `make test`, `make test-e2e` on Kind).

**NOTE:** Run `make help` for more information on all potential `make` targets

More information can be found via the [Kubebuilder Documentation](https://book.kubebuilder.io/introduction.html)

## License

