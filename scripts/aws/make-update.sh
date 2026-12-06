#!/usr/bin/env bash
# Builds target/aws-update.sh: paste it into a Session Manager terminal on the server to rebuild
# the account server from this checkout. The old server keeps running during the build and is
# swapped for the new one at the end; accounts and images in /var/lib/voltage are untouched.
#
#   bash scripts/aws/make-update.sh
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
out="$root/target/aws-update.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/src" "$root/target"
cp -r "$root/server" "$root/shared" "$work/src/"
rm -rf "$work/src/server/tests"
sed 's/^members = .*/members = ["shared", "server"]/' "$root/Cargo.toml" > "$work/src/Cargo.toml"
payload=$(tar -C "$work/src" -cf - . | xz -9e | base64 -w 76)

{
  echo "sudo bash <<'VOLTAGE_UPDATE'"
  echo 'set -euo pipefail'
  echo 'rm -rf /opt/voltage/src && mkdir -p /opt/voltage/src'
  echo "base64 -d <<'B64' | xz -d | tar -x -C /opt/voltage/src"
  printf '%s\n' "$payload"
  echo 'B64'
  cat <<'TAIL'
export RUSTUP_HOME=/opt/voltage/rustup CARGO_HOME=/opt/voltage/cargo
cd /opt/voltage/src
echo "Building, this takes about 10 minutes..."
CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4 CARGO_BUILD_JOBS=2 \
  /opt/voltage/cargo/bin/cargo build --release -p voltage-server -q
install -m 755 target/release/voltage-server /usr/local/bin/voltage-server
rm -rf target
systemctl restart voltage
# Hide Caddy's Server header (regenerates the Caddyfile on every Caddy start).
sed -i 's/\\tencode gzip\\n\\treverse_proxy/\\tencode gzip\\n\\theader -Server\\n\\treverse_proxy/' /usr/local/bin/voltage-caddyfile
# Drop any CF-Connecting-IP a visitor sends: the server trusts it for rate limits, and this
# server isn't behind Cloudflare.
grep -q 'request_header -CF-Connecting-IP' /usr/local/bin/voltage-caddyfile || \
  sed -i 's/[\]treverse_proxy/\\trequest_header -CF-Connecting-IP\\n\\treverse_proxy/' /usr/local/bin/voltage-caddyfile
systemctl restart caddy
sleep 2
curl -sf http://127.0.0.1:8787/api/health && echo " VOLTAGE UPDATED"
TAIL
  echo 'VOLTAGE_UPDATE'
} > "$out"
echo "wrote $out ($(wc -c < "$out") bytes)"
