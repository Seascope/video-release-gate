# syntax=docker/dockerfile:1
# video-release-gate with FFmpeg included. No npm dependencies, so nothing is installed but ffmpeg.
FROM node:26-alpine

RUN apk add --no-cache ffmpeg \
 && ffmpeg -hide_banner -filters | grep -q ebur128

LABEL org.opencontainers.image.title="video-release-gate" \
      org.opencontainers.image.description="Check video files against a release policy before you publish them" \
      org.opencontainers.image.source="https://github.com/Seascope/video-release-gate" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /opt/video-release-gate
COPY package.json LICENSE README.md ./
COPY bin ./bin
COPY src ./src
COPY action ./action
RUN chmod +x bin/video-release-gate action/entrypoint.mjs \
 && ln -s /opt/video-release-gate/bin/video-release-gate /usr/local/bin/video-release-gate

# Mount the files to check here: docker run --rm -v "$PWD:/work" IMAGE -p youtube-shorts out.mp4
WORKDIR /work
ENTRYPOINT ["video-release-gate"]
CMD ["--help"]
