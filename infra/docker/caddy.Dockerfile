# The Caddy release of this base image and the SHA-256 of its LICENSE at that tag. The
# release workflow refuses another version or license text (notices, W4-7, S83-2).
# Change this line together with the FROM line.
# caddy-license: v2.10.2 cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30
FROM caddy@sha256:4851e54a46b206517c574821bb5cc67f170d2156041e9fbc4c9193b45e84a75b

RUN setcap -r /usr/bin/caddy \
    && chown -R 1000:1000 /config /data \
    && mkdir -p /srv/slateops-trust /srv/slateops-trust-page

# The trust page (TASK-0088) is part of the image; the engine's public trust files are
# mounted read-only at /srv/slateops-trust, the template root (TASK-0089 R3, R5).
COPY --chown=0:0 --chmod=0644 infra/caddy/trust/index.html /srv/slateops-trust-page/index.html

USER 1000:1000

ENTRYPOINT ["caddy"]
CMD ["run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
