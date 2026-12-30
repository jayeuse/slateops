#!/usr/bin/env bash
# Prepare a new Ubuntu server (24.04 or 26.04) for Slate Operations: swap space, Docker, Restic,
# automatic security updates and the slateops-cloud command. It is safe to run again. It installs no part
# of Slate Operations itself; `sudo slateops-cloud install` does that.
set -euo pipefail

stop() {
    echo "setup-host: $*" >&2
    exit 2
}

HERE=$(dirname -- "$(readlink -f -- "$0")")
ROOT=$(cd -- "$HERE/../.." && pwd)
SWAP=/swapfile
DOCKER_URL=https://download.docker.com/linux/ubuntu
# "Docker Release (CE deb)", https://docs.docker.com/engine/install/ubuntu/
DOCKER_KEY=9DC858229FC7DD38854AE2D88D81803C0EBFCD88

[ "$(id -u)" = 0 ] || stop "run this command with sudo"
# shellcheck source=/dev/null
. /etc/os-release
case "$ID $VERSION_ID" in
    "ubuntu 24.04" | "ubuntu 26.04") ;;
    *) stop "this server is $ID $VERSION_ID; use Ubuntu 24.04 or 26.04" ;;
esac
# systemd runs this checkout as root, so no other account may change it.
[ -z "$(find "$ROOT" \( ! -user root -o -perm /022 ! -type l \) -print -quit)" ] ||
    stop "$ROOT must belong to root; clone it again with sudo"
# The owner of a parent folder could replace the whole checkout.
parent=$ROOT
while [ "$parent" != / ]; do
    parent=$(dirname -- "$parent")
    [ -z "$(find "$parent" -maxdepth 0 \( ! -user root -o -perm /022 \) -print)" ] ||
        stop "only root may change $parent; clone the release into /opt/slateops"
done

echo "1/4 swap space (4 GB)"
if ! swapon --show=NAME --noheadings | grep -qx "$SWAP"; then
    rm -f "$SWAP"
    fallocate --length 4GiB "$SWAP"
    chmod 0600 "$SWAP"
    mkswap "$SWAP" >/dev/null
    swapon "$SWAP"
fi
grep -q "^$SWAP " /etc/fstab || echo "$SWAP none swap sw 0 0" >>/etc/fstab
echo "vm.swappiness = 10" >/etc/sysctl.d/60-slateops.conf
sysctl --quiet --load /etc/sysctl.d/60-slateops.conf

echo "2/4 packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -qq --yes --no-install-recommends \
    ca-certificates curl git gpg python3 restic unattended-upgrades >/dev/null
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'APT'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT

echo "3/4 Docker"
# The settings must be there before the first start, because they choose the image store.
settings=/etc/docker/daemon.json
wanted=$ROOT/packaging/linux-image/rootfs/etc/docker/daemon.json
if [ -e "$settings" ]; then
    cmp -s "$wanted" "$settings" || stop "$settings has other settings; this server is not new"
else
    install -D -m 0644 "$wanted" "$settings"
fi
key=$(mktemp)
trap 'rm -f "$key"' EXIT
curl --fail --silent --show-error --location --proto '=https' --output "$key" "$DOCKER_URL/gpg"
gpg --batch --quiet --with-colons --show-keys "$key" 2>/dev/null |
    awk -F: '$1 == "pub" { count++; next } $1 == "fpr" && !seen { seen = $10 }
        END { exit !(count == 1 && seen == want) }' want="$DOCKER_KEY" ||
    stop "the Docker signing key is not the expected one"
install -D -m 0644 "$key" /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc]" \
    "$DOCKER_URL $VERSION_CODENAME stable" >/etc/apt/sources.list.d/docker.list
apt-get update -qq
apt-get install -qq --yes --no-install-recommends \
    docker-ce docker-ce-cli containerd.io docker-compose-plugin >/dev/null
systemctl enable --now --quiet docker

echo "4/4 the slateops-cloud command"
ln -sfn "$HERE/slateops-cloud" /usr/local/bin/slateops-cloud
echo "The server is ready. Next: sudo docker login ghcr.io, then sudo slateops-cloud install"
