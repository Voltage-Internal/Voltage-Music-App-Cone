#!/usr/bin/env bash
# Builds target/aws-user-data.sh: a first-boot script for an Ubuntu 24.04 EC2 machine that
# compiles the account server from source, runs it as a service, and puts Caddy in front of it
# with an HTTPS certificate for <public-ip>.sslip.io.
#
# EC2 caps user data at 16 KB, so the script carries the server and shared crates as an xz
# archive with comment lines stripped. Run from the repository root:
#
#   bash scripts/aws/make-user-data.sh
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
out="$root/target/aws-user-data.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/src" "$root/target"
cp -r "$root/server" "$root/shared" "$work/src/"
rm -rf "$work/src/server/tests"
# A workspace with only the two crates the server needs.
sed 's/^members = .*/members = ["shared", "server"]/' "$root/Cargo.toml" > "$work/src/Cargo.toml"
# Shrink the shipped copy; the full source stays in the repository. Test modules sit at the end
# of each file, so everything from `#[cfg(test)]` on goes, then comment lines, indentation and
# blank lines.
find "$work/src" -name '*.rs' -exec sed -i -E \
  -e '/^#\[cfg\(test\)\]/,$d' -e '/^[[:space:]]*\/\//d' -e 's/^[[:space:]]+//' -e '/^$/d' {} +

payload=$(tar -C "$work/src" -cf - . | xz -9e | base64 -w 76)

cat > "$out" <<'HEAD'
#!/bin/bash
# Voltage account server: first-boot setup. Log: /var/log/voltage-setup.log
set -euxo pipefail
exec > >(tee -a /var/log/voltage-setup.log) 2>&1
export DEBIAN_FRONTEND=noninteractive

# 2 GB of swap, so the Rust build fits on a 1 GB machine.
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

apt-get update
apt-get install -y build-essential pkg-config curl xz-utils caddy

mkdir -p /opt/voltage/src
base64 -d <<'B64' | xz -d | tar -x -C /opt/voltage/src
HEAD
printf '%s\n' "$payload" >> "$out"
cat >> "$out" <<'TAIL'
B64

export RUSTUP_HOME=/opt/voltage/rustup CARGO_HOME=/opt/voltage/cargo
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable --no-modify-path
cd /opt/voltage/src
# Thin settings keep the build inside the machine's memory.
CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4 CARGO_BUILD_JOBS=2 \
  /opt/voltage/cargo/bin/cargo build --release -p voltage-server
install -m 755 target/release/voltage-server /usr/local/bin/voltage-server
rm -rf target

id voltage >/dev/null 2>&1 || useradd --system --home-dir /var/lib/voltage --shell /usr/sbin/nologin voltage
install -d -o voltage -g voltage -m 750 /var/lib/voltage

cat > /etc/systemd/system/voltage.service <<'UNIT'
[Unit]
Description=Voltage account server
After=network-online.target
Wants=network-online.target

[Service]
User=voltage
Group=voltage
Environment=VOLTAGE_BIND=127.0.0.1:8787
Environment=VOLTAGE_DATA=/var/lib/voltage
Environment=RUST_LOG=info
ExecStart=/usr/local/bin/voltage-server
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/var/lib/voltage

[Install]
WantedBy=multi-user.target
UNIT

# Caddy serves https://<public-ip-with-dashes>.sslip.io. The address is read from the instance
# metadata each time Caddy starts, so attaching an Elastic IP only needs a Caddy restart.
cat > /usr/local/bin/voltage-caddyfile <<'GEN'
#!/bin/sh
set -e
t=$(curl -sf -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60')
ip=$(curl -sf -H "X-aws-ec2-metadata-token: $t" http://169.254.169.254/latest/meta-data/public-ipv4)
host="$(echo "$ip" | tr . -).sslip.io"
printf '%s {\n\tencode gzip\n\theader -Server\n\trequest_header -CF-Connecting-IP\n\treverse_proxy 127.0.0.1:8787\n}\n' "$host" > /etc/caddy/Caddyfile
echo "https://$host" > /etc/voltage-url
GEN
chmod 755 /usr/local/bin/voltage-caddyfile
mkdir -p /etc/systemd/system/caddy.service.d
printf '[Service]\nExecStartPre=+/usr/local/bin/voltage-caddyfile\n' > /etc/systemd/system/caddy.service.d/voltage.conf

systemctl daemon-reload
systemctl enable --now voltage
systemctl restart caddy
sleep 2
curl -sf http://127.0.0.1:8787/api/health
echo "VOLTAGE READY: $(cat /etc/voltage-url)"
TAIL

size=$(wc -c < "$out")
echo "wrote $out ($size bytes, EC2 allows 16384)"
[ "$size" -le 16384 ] || { echo "too big for EC2 user data" >&2; exit 1; }
