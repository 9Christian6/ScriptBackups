#!/usr/bin/env bash
# Shared Nala-style section headings and confirmations for update scripts.
update_section() {
    local title=$1 width=${COLUMNS:-80} line
    [[ $width =~ ^[0-9]+$ ]] || width=80
    (( width < ${#title} + 2 )) && width=$((${#title} + 2))
    printf -v line '%*s' "$width" ''
    line=${line// /─}
    if [[ -t 1 && -z ${NO_COLOR:-} ]]; then
        printf '\n\033[38;2;255;0;255m%s\n%s\n%s\033[0m\n' "$line" "$title" "$line"
    else
        printf '\n%s\n%s\n%s\n' "$line" "$title" "$line"
    fi
}

update_confirm() {
    local answer
    while true; do
        printf '%s [y/N] ' "$1"
        if ! IFS= read -r answer; then
            printf '\nInput ended; stopping updates.\n' >&2
            exit 1
        fi
        case $answer in
            [yY]|[yY][eE][sS]) return 0 ;;
            ''|[nN]|[nN][oO]) return 1 ;;
            *) printf 'Please answer yes or no.\n' ;;
        esac
    done
}
