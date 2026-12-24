#!/usr/bin/env bash
# Downloads the mimalloc source the kit builds (MIT licence, Microsoft)
# into third_party/, after checking it is the exact archive the port was
# tested with.
set -euo pipefail
HERE="$(dirname "$(realpath "${BASH_SOURCE[0]}")")"
VERSION=2.5.6
SHA256=89694ebd01aaf7a19e10877e28ebb6d9e68463e7661b083c8adad927e3e6a5fe
DEST="${HERE}/third_party"
ARCHIVE="${DEST}/mimalloc-${VERSION}.tar.gz"

mkdir -p "$DEST"
if [[ ! -f "$ARCHIVE" ]]; then
  curl --fail --location --max-time 120 -o "$ARCHIVE" \
    "https://github.com/microsoft/mimalloc/archive/refs/tags/v${VERSION}.tar.gz"
fi
echo "${SHA256}  ${ARCHIVE}" | sha256sum --check --quiet
tar -xzf "$ARCHIVE" -C "$DEST"
echo "mimalloc ${VERSION} is in ${DEST}/mimalloc-${VERSION}"
