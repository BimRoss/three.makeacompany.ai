# three.makeacompany.ai

Open-world walk-around-a-sphere city, three.js, monochrome. Lives at
https://three.makeacompany.ai.

## Run locally

```sh
npm install
npm run dev
```

Then open the printed URL. Click the canvas to lock the pointer, WASD walks,
shift runs, mouse looks, esc releases.

## Deploy

Tag `vX.Y.Z` on `main`. The build workflow ships `geeemoney/three-makeacompany-ai:X.Y.Z`
to Docker Hub and the reusable gitops-release workflow opens a PR against
`rancher-admin` bumping `admin/apps/three-makeacompany-ai/deployment.yaml`. Merge that
PR and Fleet rolls the new image to the cluster.
