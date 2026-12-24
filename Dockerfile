# Runs the site in a container. docs/install.md explains how to use it.
# Debian 13, because the sqlite3 package needs a newer glibc than Debian 12 has.
FROM node:22-trixie-slim
LABEL org.opencontainers.image.source=https://github.com/lanmarshal/lanmarshal org.opencontainers.image.licenses=AGPL-3.0-or-later
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js LICENSE ./
COPY scripts ./scripts
COPY webapp ./webapp

# Everything that must outlive the container goes in /data: .env, database.sqlite, sessions, gallery, waivers and uploaded images.
RUN rm -rf webapp/static/images/sponsors \
    && ln -s /data/sponsors webapp/static/images/sponsors \
    && rm -rf webapp/static/images/news \
    && ln -s /data/news webapp/static/images/news \
    && mkdir /data && chown 99:100 /data
WORKDIR /data
VOLUME /data

# 99:100 is Unraid's nobody:users, which owns appdata.
USER 99:100
EXPOSE 8085
# An image, because opening a page would save a new visitor each time.
HEALTHCHECK --start-period=20s CMD ["node", "-e", "fetch(`http://localhost:${process.env.WEBSERVER_PORT || 8085}/images/logo.png`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENV WEBSERVER_PORT=8085 WEBSERVER_HOST=localhost
CMD ["sh", "-c", "mkdir -p sponsors news && exec node /app/server.js"]
