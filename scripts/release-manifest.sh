#!/usr/bin/env bash
# Print a sha256 manifest of every file a release publishes from <dist-dir>.
#
#   bash scripts/release-manifest.sh dist > release-files.sha256
#
# build-release.yml runs it in the build job and again in the publish job, after
# downloading the build artifact. The two outputs must hash the same, or the
# publish job stops. Paths are relative to <dist-dir>, one `<sha256>  <path>`
# line per file, sorted bytewise so the output is stable across runners.
#
# The set is the GitHub release assets (the bundle, every skill zip,
# skill-menu.json and the reference markdown) plus skills/manifest.json, which
# the S3 mirror reads to rebuild the bundle.
set -euo pipefail

DIST="${1:?usage: release-manifest.sh <dist-dir>}"
cd "$DIST"

for required in skills-mcp-resources.zip skills/skill-menu.json skills/manifest.json; do
  if [ ! -f "$required" ]; then
    echo "release-manifest: missing $DIST/$required" >&2
    exit 1
  fi
done

find . -maxdepth 2 -type f \( \
    -path './skills-mcp-resources.zip' \
    -o -path './skills/*.zip' \
    -o -path './skills/*.md' \
    -o -path './skills/skill-menu.json' \
    -o -path './skills/manifest.json' \
  \) -print \
  | sed 's#^\./##' \
  | LC_ALL=C sort \
  | while IFS= read -r file; do
      sha256sum -- "$file"
    done
