#!/bin/sh
set -eu

root=$(CDPATH='' cd "$(dirname "$0")/../.." && pwd)
git -C "$root" config core.hooksPath .githooks
printf 'core.hooksPath=%s\n' "$(git -C "$root" config --get core.hooksPath)"
