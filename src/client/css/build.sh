#!/usr/bin/env bash
set -euo pipefail

output=${1:-public}
mkdir -p "$output"
output=$(cd "$output" && pwd)
cd "$(dirname "$0")"

katex=$(sass ../../../KaTeX/src/styles/katex.scss | sed 's#../../fonts/#fonts/KaTeX/#g')

build() {
    local name=$1
    shift
    { printf '%s\n' "$katex"; cat VectorGraphics.css interface_common.css "$@" prism-M2.css; } |
        postcss -o "$output/$name.css"
}

build minimal interface_minimal.css
build index interface_controls.css interface_tutorial.css interface_extra.css
build tutorial interface_controls.css interface_tutorial.css
