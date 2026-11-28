#!/bin/bash
# Skapar en lokal certifikatutfärdare (CA) och ett servercertifikat för korjournal.local.
# CA-certifikatet installeras en gång på telefonen så att Chrome litar på Pi:n (krävs för PWA).
set -euo pipefail
DIR=${1:-/etc/korjournal/tls}
HOST=${2:-korjournal.local}
mkdir -p "$DIR"
cd "$DIR"
if [ ! -f ca.key ]; then
  openssl genrsa -out ca.key 3072
  openssl req -x509 -new -key ca.key -sha256 -days 7300 -out ca.crt \
    -subj "/CN=Korjournal lokal CA/O=Korjournal"
fi
openssl genrsa -out server.key 2048
cat > server.ext <<EXT
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:${HOST},DNS:korjournal,IP:10.42.0.1,IP:127.0.0.1
EXT
openssl req -new -key server.key -out server.csr -subj "/CN=${HOST}"
# Max 825 dagar – längre giltighet accepteras inte av alla webbläsare.
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out server.crt -days 825 -sha256 -extfile server.ext
rm -f server.csr server.ext
chmod 600 ca.key server.key
echo "Certifikat skapade i $DIR (CA: $DIR/ca.crt)"
