ARG RUNTIME_IMAGE=gcr.io/distroless/static-debian12:nonroot
FROM golang:1.22-bookworm AS build
WORKDIR /work/enterprise/apps/mcp-runner
COPY enterprise/apps/mcp-runner/go.mod ./
COPY enterprise/apps/mcp-runner/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /mcp-runner ./cmd/mcp-runner

FROM docker:27-cli AS enginecli

FROM ${RUNTIME_IMAGE}
COPY --from=build /mcp-runner /mcp-runner
COPY --from=enginecli /usr/local/bin/docker /usr/local/bin/docker
USER nonroot:nonroot
ENTRYPOINT ["/mcp-runner"]
