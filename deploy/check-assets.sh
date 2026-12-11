#!/usr/bin/env bash
set -euo pipefail
cd /tmp
curl -s http://127.0.0.1:3000/login -o login.html
asset=$(grep -o '/_next/static/[^" ]*\.js' login.html | head -1)
echo "asset: $asset"
if [ -z "$asset" ]; then
  echo "no asset found in HTML"
  exit 1
fi
code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:3000$asset")
echo "asset status: $code"
css=$(grep -o '/_next/static/[^" ]*\.css' login.html | head -1)
if [ -n "$css" ]; then
  echo "css: $css"
  echo "css status: $(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:3000$css")"
fi
