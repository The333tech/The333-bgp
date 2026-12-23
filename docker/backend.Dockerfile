FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine3.24@sha256:73ccbb50bd7aee45389a12248d61e76f144a841429551fd6208201b535b09868 AS gobgp-builder

ARG TARGETOS
ARG TARGETARCH
ARG TARGETVARIANT
ARG GOBGP_VERSION=v4.9.0
ARG GOBGP_TAG_REF=96ef11aedd066031f1bacb2c587baaa769ba07eb
ARG GOBGP_REF=01c5c4c27f9a1ac3b5927f433b5115f9b0eee791
ARG GOBGP_X_NET_VERSION=v0.64.0
ARG GOBGP_X_SYS_VERSION=v0.50.0
ARG GOBGP_X_TEXT_VERSION=v0.44.0
ARG GOBGP_GRPC_VERSION=v1.83.2

RUN apk add --no-cache ca-certificates git

COPY docker/build-gobgp.sh /usr/local/bin/build-gobgp
RUN /bin/sh /usr/local/bin/build-gobgp

FROM --platform=$BUILDPLATFORM node:24.22.1-alpine3.24@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53 AS diagnostics-builder
WORKDIR /ui
COPY portal/package.json portal/package-lock.json ./
RUN npm ci
COPY portal/diagnostics.html portal/vite.config.ts portal/tsconfig.json ./
COPY portal/src ./src
RUN npm run build:diagnostics

FROM python:3.13.18-alpine3.24@sha256:9ef1a599f863231c3d91e941389bfdc4a2d6070557243d54df1a4e57015b960e AS runtime

ARG PRODUCT_VERSION=dev
ARG VCS_REF=unknown
ARG GOBGP_VERSION=v4.9.0
ARG GOBGP_TAG_REF=96ef11aedd066031f1bacb2c587baaa769ba07eb
ARG GOBGP_REF=01c5c4c27f9a1ac3b5927f433b5115f9b0eee791
ARG GOBGP_X_NET_VERSION=v0.64.0
ARG GOBGP_X_SYS_VERSION=v0.50.0
ARG GOBGP_X_TEXT_VERSION=v0.44.0
ARG GOBGP_GRPC_VERSION=v1.83.2

LABEL org.opencontainers.image.title="The333-BGP Backend" \
      org.opencontainers.image.description="Route calculation, source processing and control API for The333-BGP" \
      org.opencontainers.image.source="https://github.com/The333tech/The333-bgp" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${PRODUCT_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.the333.gobgp.version="${GOBGP_VERSION}" \
      org.opencontainers.image.the333.gobgp.tag-revision="${GOBGP_TAG_REF}" \
      org.opencontainers.image.the333.gobgp.revision="${GOBGP_REF}" \
      org.opencontainers.image.the333.gobgp.modules="x-net:${GOBGP_X_NET_VERSION};x-sys:${GOBGP_X_SYS_VERSION};x-text:${GOBGP_X_TEXT_VERSION};grpc:${GOBGP_GRPC_VERSION}"

RUN apk upgrade --no-cache \
    && apk add --no-cache 'busybox>=1.37.0-r35' \
    && apk add --no-cache ca-certificates tzdata \
    && update-ca-certificates

WORKDIR /app

COPY --from=gobgp-builder /out/gobgp /usr/local/bin/gobgp
COPY requirements.txt /app/requirements.txt
RUN pip install --disable-pip-version-check --no-cache-dir --root-user-action=ignore --require-hashes -r /app/requirements.txt

COPY --from=diagnostics-builder /ui/dist-diagnostics /app/portal/dist-diagnostics
COPY app /app/app
COPY VERSION /app/VERSION
COPY docker/backend-entrypoint.sh /entrypoint.sh

RUN chmod 755 /entrypoint.sh \
    && chmod -R a+rX /app

EXPOSE 8088/tcp

ENTRYPOINT ["/entrypoint.sh"]
