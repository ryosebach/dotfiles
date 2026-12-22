#!/bin/bash
#
# Enable Paseo plugins and install the ones in paseo/plugins/ (run by `make paseo`).
# Plugins already installed from the same path are skipped, so it is safe to run again.
# When PASEO_HOME is set, the daemon of that home is used.

DOTPATH=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd -P)

if ! command -v paseo >/dev/null 2>&1; then
	echo '==> paseo command not found. Install Paseo, then run this again.'
	exit 0
fi
if ! command -v jq >/dev/null 2>&1; then
	echo '==> jq is required to read the output of paseo.' >&2
	exit 1
fi

# Pass PASEO_HOME as --home too, so every paseo command targets the same daemon
run_paseo() {
	if [ -n "${PASEO_HOME:-}" ]; then
		paseo "$@" --home "$PASEO_HOME"
	else
		paseo "$@"
	fi
}

echo "==> Paseo home: ${PASEO_HOME:-$HOME/.paseo}"

if ! installed=$(run_paseo plugin ls --json); then
	echo '==> Could not list plugins. Is the Paseo daemon running?' >&2
	exit 1
fi

if run_paseo daemon config get pluginsEnabled | jq -e '.value == true' >/dev/null; then
	echo '==> Plugins are already enabled'
else
	echo '==> Enabling plugins'
	run_paseo daemon config set pluginsEnabled true >/dev/null || exit 1
fi

failed=0
for manifest in "$DOTPATH"/paseo/plugins/*/paseo-plugin.json; do
	[ -f "$manifest" ] || continue
	dir=$(dirname "$manifest")
	# A plugin that loads npm packages at run time (dependencies in package.json, such as chibi-voice) needs them in
	# its folder. Lifecycle scripts stay off, as Paseo does for the plugins it installs.
	if jq -e '(.dependencies // {}) | length > 0' "$dir/package.json" >/dev/null 2>&1 && [ ! -d "$dir/node_modules" ]; then
		echo "==> Installing npm dependencies of $dir"
		if ! (cd "$dir" && npm install --ignore-scripts --omit=dev >/dev/null); then
			echo "==> Could not install the npm dependencies of $dir" >&2
			failed=1
			continue
		fi
	fi
	if printf '%s' "$installed" | jq -e --arg dir "$dir" 'any(.[]; .path == $dir)' >/dev/null; then
		echo "==> Skipping $dir (already installed)"
	else
		echo "==> Installing $dir"
		run_paseo plugin install "$dir" >/dev/null || failed=1
	fi
done

run_paseo plugin ls
exit "$failed"
