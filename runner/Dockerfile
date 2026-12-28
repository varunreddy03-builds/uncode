FROM eclipse-temurin:21-jdk
COPY JavaDbg.java /opt/dbg/
RUN javac -d /opt/dbg /opt/dbg/JavaDbg.java
RUN apt-get update && apt-get install -y --no-install-recommends \
      gcc libc6-dev python3 gdb g++ nodejs \
      clang clangd openjdk-25-jdk-headless \
      python3-pylsp python3-jedi python3-pyflakes python3-pycodestyle python3-autopep8 \
      npm ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
RUN npm install -g --no-audit --no-fund typescript@5.9.3 typescript-language-server@5.3.0 \
    && npm cache clean --force
RUN curl -fsSL https://download.eclipse.org/jdtls/milestones/1.64.0/jdt-language-server-1.64.0-202612071418.tar.gz -o /tmp/jdtls.tar.gz \
    && mkdir -p /opt/jdtls \
    && tar -xzf /tmp/jdtls.tar.gz -C /opt/jdtls \
    && rm /tmp/jdtls.tar.gz \
    && test -d /opt/jdtls/config_linux \
    && ls /opt/jdtls/plugins/org.eclipse.equinox.launcher_*.jar >/dev/null
