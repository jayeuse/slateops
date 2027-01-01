# The Caddy release of this base image and the SHA-256 of its LICENSE at that tag. The
# release workflow refuses another version or license text (notices, W4-7, S83-2).
# Change this line together with the FROM line.
# caddy-license: v2.11.9 cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30
FROM caddy@sha256:ba5419d52b77fc3e52d78418342ed27f009d9d36dbae790d12a5dfbbde1b4ab7

# The empty image below repeats the version, so it must be the one of this base image.
RUN [ "$CADDY_VERSION" = "v2.11.9" ]

RUN setcap -r /usr/bin/caddy \
    && chown -R 1000:1000 /config /data \
    && mkdir -p /srv/slateops-trust /srv/slateops-trust-page

# The trust page (TASK-0088) is part of the image; the engine's public trust files are
# mounted read-only at /srv/slateops-trust, the template root (TASK-0089 R3, R5).
COPY --chown=0:0 --chmod=0644 infra/caddy/trust/index.html /srv/slateops-trust-page/index.html

# One layer: setcap writes the Caddy program again, so a layer on top of the base image would
# carry it twice. The empty image needs every setting that the base image gave.
FROM scratch
COPY --from=0 / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENV CADDY_VERSION=v2.11.9
ENV XDG_CONFIG_HOME=/config
ENV XDG_DATA_HOME=/data
WORKDIR /srv

USER 1000:1000

ENTRYPOINT ["caddy"]
CMD ["run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
