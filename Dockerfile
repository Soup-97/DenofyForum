# No build step and no dependencies: the image is Node.js plus the source code.
FROM node:22-alpine
WORKDIR /app
COPY package.json LICENSE ./
COPY src ./src
COPY public ./public
COPY extensions ./extensions
COPY languages ./languages
COPY themes ./themes
# compose.yaml puts your own extensions, themes and languages into own/. Extensions import from ../../src.
RUN mkdir -p /data own/extensions own/themes own/languages && ln -s ../src own/src && chown node:node /data
USER node
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8000 FORUM_DB=/data/forum.db
VOLUME /data
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--disable-warning=ExperimentalWarning", "src/main.ts"]
