ARG BASE_CONTAINER=registry1.dso.mil/ironbank/opensource/nodejs/nodejs24:24.24.0-npm12-yarn4-slim
ARG BUILD_CONTAINER=$BASE_CONTAINER

FROM $BUILD_CONTAINER AS build
USER root
RUN mkdir /src && chown 1000:1000 /src
USER 1000
WORKDIR /src
COPY --chown=1000:1000 . .
RUN --mount=type=secret,id=npmrc,uid=1000 \
    if [ -f /run/secrets/npmrc ]; then export NPM_CONFIG_USERCONFIG=/run/secrets/npmrc; fi \
    && npm ci \
    && node -e "require('sqlite3')" \
    && npm run build \
    && npm prune --omit=dev \
    && npm cache clean --force

FROM $BASE_CONTAINER
USER root
RUN mkdir -p /cert_loc /mounted && chown 1000:1000 /cert_loc /mounted
WORKDIR /src
COPY --from=build --chown=0:0 /src /src
RUN find /src -perm /022 ! -type l -exec chmod go-w {} + && mkdir -p data tmp logs && chown 1000:1000 data tmp logs
USER 1000
RUN node -e "require('sqlite3')"
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
EXPOSE 3000
CMD ["node", "--import", "./db/runtimeEnv.mjs", ".output/server/index.mjs"]
