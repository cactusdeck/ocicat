[Español](../es/install/platforms.md)

# Install on Coolify, Easypanel or Railway

These platforms already put their own https in front of your applications, so **you need neither Caddy nor the assistant**. Ocicat is deployed on its own, with the file `deploy/docker-compose.platform.yml` or directly from the image.

> There are no one-click templates for these platforms yet: follow this guide by hand, with the published image `ghcr.io/cactusdeck/ocicat:1.0`.

## What all three need

A note on vocabulary: a **volume** is a folder the platform keeps apart from the container, so the data survives when the container is recreated.

1. **The image**: `ghcr.io/cactusdeck/ocicat:1.0` or one you build ([build the image](README.md#build-the-image-from-the-source)) and push to a registry your platform can reach.
2. **A volume mounted at `/data`**. Ocicat keeps the database, the encryption key, the attachments and the backups there. **Without a volume you lose everything when the container is recreated.** A single volume for all of `/data`; do not mount `files/` or `backups/` separately.
3. **`OCICAT_PUBLIC_URL`**: the https address people open Ocicat with, for example `https://board.example.com`. No path and no trailing slash, and always with `https://`.
4. **The domain pointing at port 3000** of the container (Ocicat listens on 3000).
5. The other variables you use (mail, Google, S3…) are in [Configuration](configuration.md).

The health check is `GET /api/v1/health` on port 3000 (it answers `{"ok":true}`).

## With `docker-compose.platform.yml`

The menu names of each platform change over time; if you cannot find one, look for its equivalent.

The file brings Ocicat alone, with the volume at `/data` and the variables already wired. The `OCICAT_PUBLIC_URL` variable is required: the platform will refuse to start without it. Also set `OCICAT_TRUST_PROXY=1`: the platform's proxy is the only way to reach the container, because this file opens no port to the outside. Left empty, Ocicat behaves the same behind a platform, since its proxy connects from a private network. Either way Ocicat believes the `X-Forwarded-For` header of whatever reaches port 3000, so do not open that port to anything but the platform's proxy (see [Configuration](configuration.md#ocicat_trust_proxy)).

### Coolify

1. Create a new resource of type **Docker Compose** and paste the contents of `docker-compose.platform.yml` (or point it at the repository where you keep it).
2. In the resource's environment variables, set `OCICAT_PUBLIC_URL`. If you use an image you built, also set `OCICAT_IMAGE` with the name of your image already pushed to a registry Coolify can reach.
3. Assign the domain to the `ocicat` service with port `3000`.
4. Deploy. Coolify requests the certificate for you.

### Easypanel

1. Create a **Compose** service and paste `docker-compose.platform.yml`.
2. Set `OCICAT_PUBLIC_URL` in the service's environment. If you use an image you built, also set `OCICAT_IMAGE` with the name of your image already pushed to a registry Easypanel can reach.
3. In **Domains**, add your domain pointing at the `ocicat` service, port `3000`.
4. Deploy.

### Railway

1. Create a service from the image `ghcr.io/cactusdeck/ocicat:1.0` (or from your own image pushed to a registry, or from a repository with the `Dockerfile`).
2. Add a **volume** mounted at `/data`.
3. Set `OCICAT_PUBLIC_URL` to your https domain (the custom domain you add in Railway, not the temporary one, if you want the links to stay stable).
4. In **Networking**, leave the port at `3000`.
5. Deploy.

## With the image alone

If you would rather not use the Compose file, create the application from the image and set the same things: a volume at `/data`, `OCICAT_PUBLIC_URL`, port `3000`. Do not change `OCICAT_DATA_DIR` or `OCICAT_IN_DOCKER`: the image already sets them correctly.

## After deploying

- Look at the service log: on a new installation the line `To set up Ocicat, open: https://…/setup?token=…` appears. Open it to create the first account ([First sign-in](README.md#first-sign-in)).
- Backups depend on how the platform lets you run commands inside the container: the command is `ocicat backup` (see [Backups and upgrades](backups-and-upgrades.md)). Also turn on the platform's volume backups if it offers them.
