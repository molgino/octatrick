#!/usr/bin/env bash
# Rebuild web/pkg (the Octatrack file writer) from ot-bridge.
# Needs: rustup target add wasm32-unknown-unknown && cargo install wasm-bindgen-cli --version 0.2.100
set -euo pipefail
cd "$(dirname "$0")/ot-bridge"
cargo test
cargo build --release --target wasm32-unknown-unknown
wasm-bindgen --target web --no-typescript --out-dir ../web/pkg target/wasm32-unknown-unknown/release/ot_bridge.wasm
echo "web/pkg updated"
