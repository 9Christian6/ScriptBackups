#!/usr/bin/env zsh
# Browse saved zsh history; Enter copies the selected command to the clipboard.
emulate -L zsh
setopt pipefail

for program in fzf xclip; do
  if (( ! $+commands[$program] )); then
    print -u2 -- "history.zsh: $program is required"
    exit 1
  fi
done

history_file=${HISTFILE:-$HOME/.zsh_history}
if [[ ! -r $history_file ]]; then
  print -u2 -- "history.zsh: cannot read history file: $history_file"
  exit 1
fi

# Use zsh to decode extended history and escaped multiline entries.
HISTSIZE=1000000
zmodload zsh/parameter
fc -R "$history_file" || exit 1
unset HISTFILE
# The history parameter omits the current event; add a sentinel to expose the last entry.
print -s -- history-browser-sentinel

# Search mode accepts text. Escape switches to navigation; / returns to search.
local selected
IFS= read -r -d $'\0' selected < <(
  for event in ${(Onk)history}; do
    print -rn -- "${history[$event]}"$'\0'
  done | FZF_DEFAULT_OPTS='' FZF_DEFAULT_OPTS_FILE='' fzf --read0 --print0 --no-sort --layout=reverse \
    --prompt='Search> ' \
    --header='Type to search | Esc: navigate (j/k) | /: search | Enter: copy | Ctrl-C: cancel' \
    --bind='start:unbind(j,k,/)' \
    --bind='esc:unbind(esc)+rebind(j,k,/)+change-prompt(Navigate> )' \
    --bind='j:down,k:up' \
    --bind='/:unbind(j,k,/)+rebind(esc)+change-prompt(Search> )'
) || exit 0

print -rn -- "$selected" | xclip -selection clipboard || exit 1
print -- 'Copied command to clipboard.'
