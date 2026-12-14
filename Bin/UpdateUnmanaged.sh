#!/usr/bin/env bash
set -uo pipefail

venv="$HOME/Opt/PythonEnvs/myVirtualEnv"
npm_prefix="$HOME/.npm-global"
state="${XDG_STATE_HOME:-$HOME/.local/state}/update-unmanaged"
failures=()
step_lengths=()
step_arguments=()
privileged=(sudo)
deb_options=()
prompt_steps=false

inventory() {
    cat <<'LIST'
Standalone releases: kitty, Ollama, llmfit, Bitwarden CLI, Zoom, TeamViewer.
User package installs: npm and Codex CLI, uv and its tools, pipx and its apps,
  tldr in myVirtualEnv, Conda in Miniconda base, Rust and Lean toolchains.
Source builds: picom-animations, Polybar, workstyle, weathr, polybar-nvidiatop,
  gridcraft, Photocraft, Effectcraft, Filmcraft, Helix, Eepers, and diff-so-fancy.
  Source updates follow the checkout's existing upstream branch and retain edits.
App-managed: Zed and Claude Code have native auto-updaters. Use the update UI
  in Android Studio, IntelliJ IDEA, and TeamSpeak; Steam/Heroic manage their games.
Manual: Godot Mono is tied to project versions; the customized lock scripts,
  Pwndbg, the locally built vimpager package, session helpers, and development
  environments follow their own build or install workflows.
LIST
}

case ${1:-} in
    --list) inventory; exit ;;
    --help|-h) printf 'Usage: %s [--list|--noninteractive|--prompt]\n' "${0##*/}"; exit ;;
    --noninteractive|--prompt)
        if [[ $1 == --prompt ]]; then
            prompt_steps=true
            source "$HOME/Bin/update-ui.sh"
        fi
        privileged+=(--non-interactive)
        deb_options=(--assume-yes -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)
        export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l PIP_NO_INPUT=1
        export GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh} -o BatchMode=yes"
        if ! $prompt_steps; then exec </dev/null; fi
        ;;
    '') ;;
    *) printf 'Unknown option: %s\n' "$1" >&2; exit 2 ;;
esac

queue_step() {
    step_lengths+=("$#")
    step_arguments+=("$@")
}

run_step() {
    local step=$1 total=$2 label=$3 started=$SECONDS
    shift 3
    printf '\n[%d/%d] %s\n' "$step" "$total" "$label"
    if "$@"; then
        printf '[%d/%d] Finished %s (%ds)\n' "$step" "$total" "$label" "$((SECONDS - started))"
    else
        printf '[%d/%d] Needs attention: %s (%ds)\n' "$step" "$total" "$label" "$((SECONDS - started))" >&2
        failures+=("$label")
    fi
}

download() {
    local destination=$1 url=$2 timeout=$3 label=$4
    printf 'Downloading %s\n' "$label"
    if [[ -t 2 ]]; then
        fetch --no-silent --progress-bar --max-time "$timeout" -o "$destination" "$url"
    else
        fetch --max-time "$timeout" -o "$destination" "$url"
    fi
}

if (( EUID == 0 )); then
    printf 'Run this script from your user account. System installs request sudo when needed.\n' >&2
    exit 2
fi

umask 077
mkdir -p -- "$state" || exit 1
exec 9>"$state/lock" || exit 1
if ! flock -n 9; then
    printf 'An unmanaged update is already running.\n' >&2
    exit 1
fi
workdir=$(mktemp -d) || exit 1
trap 'rm -rf -- "$workdir"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

fetch() {
    curl --fail --silent --show-error --location --proto '=https' \
        --connect-timeout 10 --retry 2 "$@"
}

newer() {
    [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $2 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
        printf 'Unexpected versions: latest=%s installed=%s\n' "$1" "$2" >&2
        return 2
    }
    if ! dpkg --compare-versions "$1" gt "$2"; then
        printf 'Already current (%s).\n' "$2"
        return 1
    fi
    printf 'Update available (%s to %s).\n' "$2" "$1"
}

update_kitty() {
    local version installed download result
    installed=$("$HOME/.local/kitty.app/bin/kitty" --version | awk 'NR == 1 {print $2}') || return
    version=$(fetch --max-time 30 https://sw.kovidgoyal.net/kitty/current-version.txt) || return
    newer "$version" "$installed" || { result=$?; return "$((result == 2))"; }
    download="$workdir/kitty-installer.sh"
    download "$download" https://sw.kovidgoyal.net/kitty/installer.sh 60 'kitty installer' &&
        sh "$download" "dest=$HOME/.local" "installer=version-$version" launch=n
}

github_release() {
    fetch --max-time 45 -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/$1/releases$2"
}

download_asset() {
    local release=$1 name=$2 destination=$3 asset url digest
    asset=$(jq -er --arg name "$name" '.assets[] | select(.name == $name) | [.browser_download_url,.digest] | @tsv' <<< "$release") || return
    IFS=$'\t' read -r url digest <<< "$asset"
    if [[ $url != https://github.com/*/releases/download/* || ! $digest =~ ^sha256:[a-f0-9]{64}$ ]]; then
        printf 'Missing verified release metadata for %s\n' "$name" >&2
        return 1
    fi
    download "$destination" "$url" 900 "$name" &&
        printf '%s  %s\n' "${digest#sha256:}" "$destination" | sha256sum --check --status
}

update_llmfit() {
    local release tag installed result stage binary
    installed=$(/usr/local/bin/llmfit --version | awk 'NR == 1 {print $2}') || return
    release=$(github_release AlexsJones/llmfit /latest) || return
    tag=$(jq -er '.tag_name' <<< "$release") || return
    newer "${tag#v}" "$installed" || { result=$?; return "$((result == 2))"; }
    stage="$workdir/llmfit"
    mkdir -- "$stage" || return
    download_asset "$release" "llmfit-$tag-x86_64-unknown-linux-musl.tar.gz" "$stage/release.tar.gz" &&
        tar -xzf "$stage/release.tar.gz" -C "$stage" || return
    binary=$(find "$stage" -type f -name llmfit -print -quit) || return
    [[ -n $binary ]] && "$binary" --version &&
        "${privileged[@]}" install -m 0755 "$binary" /usr/local/bin/.llmfit-update &&
        "${privileged[@]}" mv -Tf /usr/local/bin/.llmfit-update /usr/local/bin/llmfit
}

update_bw() {
    local release version installed result stage target asset
    [[ -L $HOME/Bin/bw && $(readlink -f "$HOME/Bin/bw") == "$HOME"/Opt/bw-linux-*/bw ]] || return 1
    installed=$("$HOME/Bin/bw" --version) || return
    release=$(github_release bitwarden/clients '?per_page=50' | jq -ec '[.[] | select(.tag_name | startswith("cli-v")) | select(.draft == false and .prerelease == false)][0] // error("No stable CLI release")') || return
    version=$(jq -er '.tag_name | ltrimstr("cli-v")' <<< "$release") || return
    newer "$version" "$installed" || { result=$?; return "$((result == 2))"; }
    asset="bw-bit-linux-$version.zip"
    if ! jq -e --arg name "$asset" 'any(.assets[]; .name == $name)' <<< "$release" >/dev/null; then
        asset="bw-linux-$version.zip"
    fi
    stage="$workdir/bw.zip"
    download_asset "$release" "$asset" "$stage" || return
    target="$HOME/Opt/bw-linux-$version"
    mkdir -p -- "$target" || return
    # Keep versioned binaries so the previous release remains available.
    (
        set -e
        binary=$(mktemp -- "$target/.bw.XXXXXXXX")
        link=$(mktemp -d -- "$HOME/Bin/.bw-update.XXXXXXXX")
        trap 'rm -f -- "$binary" "$link/bw"; rmdir -- "$link"' EXIT
        unzip -p "$stage" bw >"$binary"
        chmod 0755 "$binary"
        [[ $("$binary" --version) == "$version" ]]
        mv -Tf -- "$binary" "$target/bw"
        ln -s -- "../Opt/bw-linux-$version/bw" "$link/bw"
        mv -Tf -- "$link/bw" "$HOME/Bin/bw"
    )
}

update_vendor_deb() {
    local package=$1 url=$2 installed version deb="$workdir/$1.deb"
    local installed_status repository_version
    installed_status=$(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null) || return 0
    [[ $installed_status == installed ]] || return 0
    # A configured APT repository takes precedence if one becomes available.
    repository_version=$(apt-cache madison "$package") || return
    [[ -z $repository_version ]] || return 0
    installed=$(dpkg-query -W -f='${Version}' "$package") || return
    download "$deb" "$url" 240 "$package package" || return
    [[ $(dpkg-deb -f "$deb" Package) == "$package" &&
       $(dpkg-deb -f "$deb" Architecture) == "$(dpkg --print-architecture)" ]] || return 1
    version=$(dpkg-deb -f "$deb" Version) || return
    if dpkg --compare-versions "$version" gt "$installed"; then
        "${privileged[@]}" env DEBIAN_FRONTEND="${DEBIAN_FRONTEND:-dialog}" \
            NEEDRESTART_MODE="${NEEDRESTART_MODE:-}" apt-get "${deb_options[@]}" \
            --no-remove -o APT::Get::AutomaticRemove=false install "$deb"
    else
        printf 'Already current (%s).\n' "$installed"
    fi
}

update_ollama() {
    local release tag installed result stage
    # Force CLI-only output so a running server cannot mask the binary's version.
    installed=$(OLLAMA_HOST=127.0.0.1:1 /usr/local/bin/ollama --version 2>&1 | awk '/client version is/ {print $NF}') || return
    release=$(github_release ollama/ollama /latest) || return
    tag=$(jq -er '.tag_name' <<< "$release") || return
    newer "${tag#v}" "$installed" || {
        result=$?
        ((result == 1)) || return 1
        if [[ -f $state/ollama-restart ]]; then
            "${privileged[@]}" systemctl try-restart ollama.service && rm -f -- "$state/ollama-restart" || return
        fi
        return 0
    }
    stage="$workdir/ollama"
    mkdir -- "$stage" || return
    download_asset "$release" ollama-linux-amd64.tar.zst "$workdir/ollama.tar.zst" &&
        tar --zstd -xf "$workdir/ollama.tar.zst" -C "$stage" &&
        [[ -x $stage/bin/ollama && -d $stage/lib/ollama ]] || return 1
    # Stage both system filesystems before swapping. Preserve the existing unit and models.
    "${privileged[@]}" /bin/bash -s -- "$stage" <<'INSTALL' || return
set -eu
stage=$1
lib=$(mktemp -d /usr/local/lib/.ollama-update.XXXXXXXX)
bin=$(mktemp /usr/local/bin/.ollama-update.XXXXXXXX)
moved=false
installed=false
swapped=false
cleanup() {
    if ! $swapped; then
        if $installed; then mv -T -- /usr/local/lib/ollama "$lib/failed" || return; fi
        if $moved; then mv -T -- "$lib/previous" /usr/local/lib/ollama || return; fi
    fi
    rm -rf -- "$lib"
    rm -f -- "$bin"
}
trap cleanup EXIT
cp -a --no-preserve=ownership -- "$stage/lib/ollama" "$lib/new"
install -m 0755 -- "$stage/bin/ollama" "$bin"
if [[ -e /usr/local/lib/ollama ]]; then
    mv -T -- /usr/local/lib/ollama "$lib/previous"
    moved=true
fi
mv -T -- "$lib/new" /usr/local/lib/ollama
installed=true
mv -Tf -- "$bin" /usr/local/bin/ollama
swapped=true
INSTALL
    touch -- "$state/ollama-restart" &&
        "${privileged[@]}" systemctl try-restart ollama.service && rm -f -- "$state/ollama-restart"
}

update_source() (
    local name=$1 binary=$2 repository="$HOME/Opt/$1" status current upstream pending
    shift 2
    pending="$state/$name.pending"
    cd -- "$repository" || return
    # A fast-forward also refuses to overwrite an untracked file.
    status=$(git status --porcelain --untracked-files=no) || return
    if [[ -n $status ]]; then
        printf 'Skipped %s: checkout has local changes.\n' "$name" >&2
        return 1
    fi
    current=$(git rev-parse HEAD) || return
    printf 'Checking the configured upstream branch.\n'
    git fetch --no-tags || return
    upstream=$(git rev-parse '@{upstream}') || return
    if [[ $current != "$upstream" ]]; then
        if git merge-base --is-ancestor "$upstream" "$current"; then
            printf 'Keeping local commits ahead of upstream.\n'
        elif git merge-base --is-ancestor "$current" "$upstream"; then
            touch -- "$pending" && git merge --ff-only "$upstream" || return
        else
            printf 'Skipped %s: branch and upstream have diverged.\n' "$name" >&2
            return 1
        fi
    fi
    if [[ -f $pending || ! -x $binary ]]; then
        printf 'Building %s.\n' "$name"
        "$@" && rm -f -- "$pending"
    else
        printf 'Already current for the configured branch.\n'
    fi
)

update_python_apps() {
    "$venv/bin/python" -m pip install --upgrade pipx tldr &&
        "$venv/bin/pipx" upgrade-all
}

update_uv() {
    "$HOME/.local/bin/uv" self update && "$HOME/.local/bin/uv" tool upgrade --all
}

update_npm() {
    "$npm_prefix/bin/npm" update --global --prefix "$npm_prefix" --engine-strict @openai/codex npm
}

update_lean() {
    "$HOME/.elan/bin/elan" self update && "$HOME/.elan/bin/elan" update
}

[[ ! -x $HOME/.local/kitty.app/bin/kitty ]] || queue_step kitty update_kitty
[[ ! -x /usr/local/bin/ollama ]] || queue_step Ollama update_ollama
[[ ! -x /usr/local/bin/llmfit ]] || queue_step llmfit update_llmfit
[[ ! -x $HOME/Bin/bw ]] || queue_step 'Bitwarden CLI' update_bw
queue_step Zoom update_vendor_deb zoom https://zoom.us/client/latest/zoom_amd64.deb
queue_step TeamViewer update_vendor_deb teamviewer https://download.teamviewer.com/download/linux/teamviewer_amd64.deb
[[ ! -x $npm_prefix/bin/npm ]] || queue_step 'npm and Codex CLI' update_npm
[[ ! -x $HOME/.local/bin/uv ]] || queue_step 'uv and tools' update_uv
[[ ! -x $venv/bin/pipx ]] || queue_step 'pipx apps and tldr' update_python_apps
[[ ! -x $HOME/Opt/miniconda3/bin/conda ]] || queue_step Conda "$HOME/Opt/miniconda3/bin/conda" update -n base --yes conda
[[ ! -x /usr/bin/rustup ]] || queue_step 'Rust toolchains' /usr/bin/rustup update --no-self-update
[[ ! -x $HOME/.elan/bin/elan ]] || queue_step 'Lean toolchains' update_lean

[[ ! -d $HOME/Opt/picom-animations/.git ]] || queue_step picom update_source picom-animations build/src/picom ninja -C build
[[ ! -d $HOME/Opt/polybar/.git ]] || queue_step Polybar update_source polybar build/bin/polybar cmake --build build
[[ ! -d $HOME/Opt/helix/.git ]] || queue_step Helix update_source helix target/release/hx cargo build --release --locked -p helix-term
[[ ! -d $HOME/Opt/weathr/.git ]] || queue_step weathr update_source weathr "$HOME/.cargo/bin/weathr" cargo install --path . --locked --force
[[ ! -d $HOME/Opt/diff-so-fancy/.git ]] || queue_step diff-so-fancy update_source diff-so-fancy diff-so-fancy true
[[ ! -d $HOME/Opt/eepers/.git ]] || queue_step Eepers update_source eepers eepers-linux \
    gnatmake -f -O3 -Wall -Wextra -gnat2012 -o eepers-linux eepers.adb -bargs \
    -static -largs -L./raylib/raylib-5.0_linux_amd64/lib/ -l:libraylib.a -lm -pthread
for app in workstyle polybar-nvidiatop gridcraft photocraft effectcraft filmcraft; do
    [[ ! -d $HOME/Opt/$app/.git ]] || queue_step "$app" update_source "$app" "target/release/$app" cargo build --release --locked
done

total=${#step_lengths[@]}
printf 'Checking %d unmanaged update steps.\n' "$total"
step=0
offset=0
skipped=0
for length in "${step_lengths[@]}"; do
    step=$((step + 1))
    if $prompt_steps; then
        update_section "${step_arguments[offset]}"
        if update_confirm "Update ${step_arguments[offset]}?"; then
            run_step "$step" "$total" "${step_arguments[@]:offset:length}" </dev/null
        else
            skipped=$((skipped + 1))
        fi
    else
        run_step "$step" "$total" "${step_arguments[@]:offset:length}"
    fi
    offset=$((offset + length))
done

printf '\nFinished %d/%d steps. %d skipped; %d need attention.\n' "$((total - skipped - ${#failures[@]}))" \
    "$total" "$skipped" "${#failures[@]}"
printf '\nZed and Claude Code update themselves. For other manual updates, see %s --list.\n' "${0##*/}"
if ((${#failures[@]})); then
    printf 'Updates requiring attention: %s\n' "${failures[*]}" >&2
    exit 1
fi
