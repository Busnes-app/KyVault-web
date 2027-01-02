###############################################
#   X-Wing WASM for the Krotri keyring        #
###############################################
# ky-primitives cmd/pqwasm, pinned in apps/web/pqwasm/go.mod; build output, never committed.
FROM --platform=$BUILDPLATFORM golang:1.27.4-alpine@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS pqwasm
WORKDIR /source/apps/web
COPY apps/web/pqwasm/go.mod apps/web/pqwasm/go.sum apps/web/pqwasm/tools.go ./pqwasm/
COPY apps/web/scripts/build-pqwasm.sh ./scripts/
RUN apk add --no-cache bash && bash scripts/build-pqwasm.sh

###############################################
#           Node.js build stage (alpine)      #
###############################################
FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS node-build

WORKDIR /source
COPY package*.json ./
COPY . .
RUN npm ci
COPY --from=pqwasm /source/apps/web/pqwasm/out /source/apps/web/pqwasm/out

# Override SDK if custom artifacts are present
RUN if [ -d "sdk-internal" ]; then \
      echo "Overriding SDK with custom artifacts from sdk-internal" ; \
      npm link ./sdk-internal ; \
    fi

RUN if [ -d "commercial-sdk-internal" ]; then \
      echo "Overriding Commercial SDK with custom artifacts from commercial-sdk-internal" ; \
      npm link ./commercial-sdk-internal ; \
    fi

# Remove commercial packages if LICENSE_TYPE is not 'commercial'
ARG LICENSE_TYPE=oss
RUN if [ "${LICENSE_TYPE}" != "commercial" ] ; then \
      rm -rf node_modules/@bitwarden/commercial-sdk-internal ; \
    fi

WORKDIR /source/apps/web
ARG NPM_COMMAND=dist:bit:selfhost
# Build flavour: ky (self-hosted, default) or krotri (hosted). See webpack.base.js.
ARG KY_BRAND=ky
# Cache-busting tag for runtime-fetched locales; the publish workflow passes the commit SHA.
ARG CACHE_TAG=
# Full ID of the commit being built, for the "Source code" link; the publish workflow passes it.
ARG KY_SOURCE_COMMIT=
ENV NODE_OPTIONS=--max-old-space-size=6144
RUN CACHE_TAG=${CACHE_TAG} KY_SOURCE_COMMIT=${KY_SOURCE_COMMIT} KY_BRAND=${KY_BRAND} npm run ${NPM_COMMAND} && \
    KY_BRAND=${KY_BRAND} node brand-gallery/check-build.mjs build

###############################################
#   Static web-vault artifact (KyVault)       #
###############################################
FROM scratch AS web-vault
COPY --from=node-build /source/apps/web/build /web-vault

###############################################
#                Build stage 2                #
###############################################
FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0-alpine3.23 AS build

# Docker buildx supplies the value for this arg
ARG TARGETPLATFORM

# Determine proper runtime value for .NET
# We put the value in a file to be read by later layers.
RUN if [ "$TARGETPLATFORM" = "linux/amd64" ]; then \
      RID=linux-musl-x64 ; \
    elif [ "$TARGETPLATFORM" = "linux/arm64" ]; then \
      RID=linux-musl-arm64 ; \
    elif [ "$TARGETPLATFORM" = "linux/arm/v7" ]; then \
      RID=linux-musl-arm ; \
    fi \
    && echo "RID=$RID" > /tmp/rid.txt

# Copy csproj files as distinct layers
WORKDIR /source
COPY server/util/Server/*.csproj ./util/Server/
COPY server/Directory.Build.props .
COPY server/.editorconfig .

# Restore Server project dependencies and tools
WORKDIR /source/util/Server
RUN . /tmp/rid.txt && dotnet restore -r $RID

# Copy required project files
WORKDIR /source
COPY server/util/Server/. ./util/Server/
COPY server/.git/. ./.git/

# Build Server app
WORKDIR /source/util/Server
RUN . /tmp/rid.txt && dotnet publish -c release -o /app/Server --no-restore --no-self-contained -r $RID

WORKDIR /app

###############################################
#                  App stage                  #
###############################################
FROM mcr.microsoft.com/dotnet/aspnet:10.0-alpine3.23

ARG TARGETPLATFORM
LABEL com.bitwarden.product="bitwarden"
ENV ASPNETCORE_ENVIRONMENT=Production
ENV ASPNETCORE_URLS=http://+:5000
ENV DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=false
EXPOSE 5000

RUN apk add --no-cache curl \
    icu-libs \
    shadow \
    && apk add --no-cache --repository=http://dl-cdn.alpinelinux.org/alpine/edge/community gosu

# Copy app from the build stage
WORKDIR /bitwarden_server
COPY --from=build /app/Server ./

WORKDIR /app
COPY --from=node-build /source/apps/web/build .
COPY --from=node-build /source/apps/web/entrypoint.sh /
RUN chmod +x /entrypoint.sh

HEALTHCHECK CMD curl -f http://localhost:5000 || exit 1

ENTRYPOINT ["/entrypoint.sh"]
