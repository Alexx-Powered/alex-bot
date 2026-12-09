FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS node_deps
WORKDIR /opt/alexbot
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64 AS python_deps
WORKDIR /opt/alexbot
COPY python/requirements*.txt ./python/
RUN python -m venv /opt/venv && /opt/venv/bin/pip install --no-cache-dir -r python/requirements.lock.txt -r python/requirements.txt

FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::Retries=3 update \
 && apt-get -o Acquire::Retries=3 install -y --no-install-recommends fonts-noto-cjk libstdc++6 \
 && rm -rf /var/lib/apt/lists/*
ENV TZ=Asia/Shanghai QQ_BRIDGE_HOME=/var/lib/alexbot QQ_MASTER_KEY_FILE=/run/alexbot-key/master.key QQ_PYTHON=/opt/venv/bin/python
WORKDIR /opt/alexbot
COPY --from=node_deps /usr/local/bin/node /usr/local/bin/node
COPY --from=node_deps /opt/alexbot/ ./
COPY --from=python_deps /opt/venv /opt/venv
COPY src/ ./src/
COPY python/ ./python/
COPY config/ ./config/
COPY data/ ./data/
COPY public/ ./public/
COPY THIRD_PARTY_NOTICES.md ./
COPY nas/*.mjs ./nas/
RUN groupadd --gid 10001 alexbot && useradd --no-log-init --uid 10001 --gid alexbot -d /var/lib/alexbot alexbot \
 && install -d -m 0700 -o alexbot -g alexbot /var/lib/alexbot /run/alexbot-key
USER alexbot
CMD ["node","nas/start.mjs"]
