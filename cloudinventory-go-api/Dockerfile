# Build stage: Go 1.23 static compilation (~15MB binary, zero CGO dependencies)
FROM golang:1.23-alpine AS builder
RUN apk add --no-cache ca-certificates tzdata
WORKDIR /app

COPY go.mod ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build \
    -trimpath \
    -ldflags="-s -w" \
    -o /server ./cmd/server

# Run stage: Google Distroless static image for ultra-fast Cloud Run asia-east1 cold start (200-400ms)
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=builder /usr/share/zoneinfo /usr/share/zoneinfo
ENV TZ=Asia/Taipei
COPY --from=builder /server /server

EXPOSE 8080
USER nonroot:nonroot
ENTRYPOINT ["/server"]
